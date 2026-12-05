// ============================================================================
// GOLIVE-03 — MARKETPLACE → VENDA OPERACIONAL, em PostgreSQL REAL.
//
// A ingestão de marketplace grava SOMENTE `sales`/`sale_items` (analítico).
// Aqui se prova, contra o banco de verdade, que a ponte converte a ordem
// ingerida numa venda OPERACIONAL (`vendas`/`itens_venda`) reusando os motores
// canônicos — e só isso:
//
//   • a venda nasce com `canal_venda = 'marketplace'`, o rastro do pedido
//     externo e o TOTAL recalculado pelo ERP (nunca o total do marketplace);
//   • o faturamento dá UMA baixa de estoque, UMA movimentação e UM lançamento
//     financeiro;
//   • IDEMPOTÊNCIA: reconverter (e reconverter EM CONCORRÊNCIA) não duplica
//     venda, baixa nem lançamento — a garantia é o índice único do banco;
//   • MULTIEMPRESA: a empresa vem da ordem; o ator de outra empresa recebe 404
//     e nada é escrito no tenant alheio;
//   • FAIL CLOSED: SKU ambíguo/inexistente NÃO vira venda com o produto errado;
//   • BI: a venda aparece UMA vez (a linha analítica original), sem a projeção
//     `vendas → sales` criar uma segunda.
//
// Roda no job `testes-postgres` do CI (npm run test:pg). Sem DATABASE_URL FALHA.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

if (!process.env.DATABASE_URL) {
  throw new Error('pg-golive03-marketplace-venda.test.ts exige DATABASE_URL e PostgreSQL real; não é permitido pular esta prova.');
}

process.env.NODE_ENV = 'test';

const { migrate, query } = await import('../../src/db');
await migrate();
const { RESOURCES } = await import('../../src/resources');
const { getStore } = await import('../../src/services');
const { escopoDoAtor } = await import('../../src/empresa');
const { converterOrdemMarketplaceEmVenda, marketplaceVendaReference } = await import('../../src/marketplaceOperacional');
const { projetarVendasErp } = await import('../../src/negocios');
const { novoLocal, novoProduto, novoTamanho, saldoInicial, saldoDe } = await import('../_p1util');

type Ator = { id: number; name: string; perfil: 'admin'; empresa_id: number; empresas: number[] };

const RODADA = `g03${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
let contador = 0;
const unico = (p: string) => `${p}-${RODADA}-${++contador}`;

/** Empresa + usuário reais + Local padrão. */
async function novoTenant(): Promise<{ empresaId: number; ator: Ator }> {
  const cnpj = String(Math.floor(10_000_000_000_000 + Math.random() * 89_999_999_999_999));
  const emp = await query(`INSERT INTO empresas (nome, cnpj, ativo) VALUES ($1, $2, true) RETURNING id`, [unico('Empresa G03'), cnpj]);
  const empresaId = Number(emp.rows[0].id);
  const usr = await query(
    `INSERT INTO usuarios (nome, email, perfil, empresa_id, ativo) VALUES ($1, $2, 'admin', $3, true) RETURNING id, nome`,
    [unico('Usuário G03'), `${unico('g03')}@brobond.test`, empresaId]
  );
  await novoLocal('loja', empresaId, true);
  return {
    empresaId,
    ator: { id: Number(usr.rows[0].id), name: String(usr.rows[0].nome), perfil: 'admin', empresa_id: empresaId, empresas: [empresaId] },
  };
}

type Produto = { produtoId: number; tamanhoCodigo: string; sku: string; local: string };

/** Produto com saldo; o SKU composto carrega o tamanho como sufixo. */
async function produtoComSaldo(empresaId: number, preco: number, quantidade = 10, tamanhoCodigo = 'M'): Promise<Produto> {
  const sku = unico('MKT-CAM');
  const p = await novoProduto({ empresa_id: empresaId, sku, nome: unico('Camisa G03'), preco_venda: preco, custo: 40, ativo: true });
  const saldo = await saldoInicial(p, quantidade, { codigoTamanho: tamanhoCodigo });
  return { produtoId: Number(p.id), tamanhoCodigo, sku, local: String(saldo.local) };
}

/** Item de `sale_items` já casado com o catálogo — como a ingestão grava. */
async function itemCasado(produto: Produto, quantidade: number, precoCents: number, variacao = 'M') {
  const tam = await novoTamanho(produto.tamanhoCodigo);
  return { sku: produto.sku, titulo: 'Camisa', quantidade, precoCents, variacao, produtoId: produto.produtoId, tamanhoId: Number(tam.id) };
}

/** Cria a ordem ANALÍTICA em `sales`/`sale_items` (o que a ingestão grava). */
async function ingerirOrdem(opts: {
  empresaId: number;
  usuarioId: number;
  channel: string;
  externalOrderId: string;
  itens: Array<{
    sku: string | null;
    titulo: string;
    quantidade: number;
    precoCents: number;
    variacao?: string | null;
    /** Vínculo com o catálogo — é o que `matchCatalogItem` grava na ingestão. */
    produtoId?: number | null;
    tamanhoId?: number | null;
  }>;
  buyerName?: string | null;
  buyerEmail?: string | null;
  status?: string;
}): Promise<string> {
  const s = getStore();
  const quantidade = opts.itens.reduce((n, i) => n + i.quantidade, 0);
  const amountCents = opts.itens.reduce((n, i) => n + i.quantidade * i.precoCents, 0);
  const sale = await s.insert(RESOURCES.sales, {
    id: unico('sale'),
    reference: `empresa:${opts.empresaId}:usuario:${opts.usuarioId}:${opts.channel.toLowerCase()}:${opts.externalOrderId}`,
    quantity: quantidade,
    amount_cents: amountCents,
    currency: 'BRL',
    status: opts.status ?? 'PAID',
    occurred_at: new Date().toISOString(),
    channel: opts.channel,
    external_order_id: opts.externalOrderId,
    usuario_id: opts.usuarioId,
    empresa_id: opts.empresaId,
    buyer_name: opts.buyerName ?? null,
    buyer_email: opts.buyerEmail ?? null,
  });
  for (const item of opts.itens) {
    await s.insert(RESOURCES.sale_items, {
      id: unico('sitem'),
      sale_id: String(sale.id),
      product_id: item.produtoId ?? null,
      size_id: item.tamanhoId ?? null,
      variacao_externa: item.variacao ?? item.titulo,
      quantity: item.quantidade,
      unit_price_cents: item.precoCents,
      discount_cents: 0,
      subtotal_cents: item.quantidade * item.precoCents,
    });
  }
  return String(sale.id);
}

const converter = (saleId: string, ator: Ator) => converterOrdemMarketplaceEmVenda(saleId, escopoDoAtor(ator));

async function contar(tabela: string, where: string, params: unknown[]): Promise<number> {
  const r = await query(`SELECT COUNT(*)::int AS n FROM ${tabela} WHERE ${where}`, params);
  return Number(r.rows[0].n);
}

// ---------------------------------------------------------------------------
// 1) Conversão feliz — venda operacional real, com estoque e financeiro
// ---------------------------------------------------------------------------
test('GOLIVE-03: converte a ordem do marketplace em venda operacional completa', async () => {
  const t = await novoTenant();
  const produto = await produtoComSaldo(t.empresaId, 100, 10, 'M');
  const pedidoExterno = unico('ML-ORDER');

  const saleId = await ingerirOrdem({
    empresaId: t.empresaId,
    usuarioId: t.ator.id,
    channel: 'MERCADOLIVRE',
    externalOrderId: pedidoExterno,
    itens: [await itemCasado(produto, 2, 9000)],
    buyerName: 'Comprador Teste',
    buyerEmail: `${unico('comprador')}@exemplo.test`,
  });

  const r = await converter(saleId, t.ator);
  assert.equal(r.outcome, 'created');
  assert.equal(r.empresaId, t.empresaId);
  assert.equal(r.canal, 'MERCADOLIVRE');
  assert.equal(r.itemCount, 1);
  // Total recalculado pelo ERP a partir do preço REAL praticado no pedido:
  // 2 × R$90 = R$180.
  assert.equal(r.total, 180);

  const venda = await query(`SELECT * FROM vendas WHERE id = $1`, [r.vendaId]);
  assert.equal(venda.rows.length, 1);
  assert.equal(venda.rows[0].canal_venda, 'marketplace');
  assert.equal(venda.rows[0].pedido_externo_canal, 'MERCADOLIVRE');
  assert.equal(venda.rows[0].pedido_externo_id, pedidoExterno);
  assert.equal(venda.rows[0].empresa_id, t.empresaId);
  assert.equal(Number(venda.rows[0].total), 180);
  assert.equal(venda.rows[0].status, 'faturada');

  // Itens operacionais com o produto/tamanho resolvidos.
  const itens = await query(`SELECT * FROM itens_venda WHERE venda_id = $1`, [r.vendaId]);
  assert.equal(itens.rows.length, 1);
  assert.equal(Number(itens.rows[0].produto_id), produto.produtoId);
  assert.equal(Number(itens.rows[0].quantidade), 2);
  assert.equal(Number(itens.rows[0].preco_unitario), 90);

  // UMA baixa de estoque (2 peças) e UMA movimentação.
  const tamanho = await novoTamanho(produto.tamanhoCodigo);
  assert.equal(await saldoDe(produto.produtoId, Number(tamanho.id), produto.local), 8);
  assert.equal(await contar('movimentacoes', 'venda_id = $1', [r.vendaId]), 1);

  // UM lançamento financeiro de venda.
  assert.equal(await contar('lancamentos_financeiros', "referencia_tipo = 'venda' AND referencia_id = $1", [r.vendaId]), 1);

  // A linha analítica original passa a APONTAR para a venda operacional.
  const sale = await query(`SELECT operational_venda_id, amount_cents, status FROM sales WHERE id = $1`, [saleId]);
  assert.equal(Number(sale.rows[0].operational_venda_id), r.vendaId);
  assert.equal(Number(sale.rows[0].amount_cents), 18000);
  assert.equal(sale.rows[0].status, 'PAID');
});

// ---------------------------------------------------------------------------
// 2) Idempotência — reconverter não duplica nada
// ---------------------------------------------------------------------------
test('GOLIVE-03: reconverter a mesma ordem devolve a venda existente, sem duplicar efeitos', async () => {
  const t = await novoTenant();
  const produto = await produtoComSaldo(t.empresaId, 50, 10, 'M');
  const pedidoExterno = unico('NS-ORDER');
  const saleId = await ingerirOrdem({
    empresaId: t.empresaId,
    usuarioId: t.ator.id,
    channel: 'NUVEMSHOP',
    externalOrderId: pedidoExterno,
    itens: [await itemCasado(produto, 1, 5000)],
  });

  const primeira = await converter(saleId, t.ator);
  const segunda = await converter(saleId, t.ator);
  assert.equal(primeira.outcome, 'created');
  assert.equal(segunda.outcome, 'existing');
  assert.equal(segunda.vendaId, primeira.vendaId);

  assert.equal(await contar('vendas', 'pedido_externo_canal = $1 AND pedido_externo_id = $2', ['NUVEMSHOP', pedidoExterno]), 1);
  assert.equal(await contar('movimentacoes', 'venda_id = $1', [primeira.vendaId]), 1);
  assert.equal(await contar('lancamentos_financeiros', "referencia_tipo = 'venda' AND referencia_id = $1", [primeira.vendaId]), 1);

  const tamanho = await novoTamanho(produto.tamanhoCodigo);
  assert.equal(await saldoDe(produto.produtoId, Number(tamanho.id), produto.local), 9);
});

// ---------------------------------------------------------------------------
// 3) Concorrência — duas conversões simultâneas → UMA venda, UMA baixa
// ---------------------------------------------------------------------------
test('GOLIVE-03: conversões concorrentes da mesma ordem produzem UMA venda e UMA baixa', async () => {
  const t = await novoTenant();
  const produto = await produtoComSaldo(t.empresaId, 30, 10, 'M');
  const pedidoExterno = unico('MP-ORDER');
  const saleId = await ingerirOrdem({
    empresaId: t.empresaId,
    usuarioId: t.ator.id,
    channel: 'MERCADOPAGO',
    externalOrderId: pedidoExterno,
    itens: [await itemCasado(produto, 3, 3000)],
  });

  const resultados = await Promise.allSettled([converter(saleId, t.ator), converter(saleId, t.ator), converter(saleId, t.ator)]);
  const ok = resultados.filter((r) => r.status === 'fulfilled').map((r: any) => r.value);
  const falhas = resultados.filter((r) => r.status === 'rejected').map((r: any) => r.reason);
  // As chamadas perdedoras falham por conflito de serialização (400/409) ou
  // reencontram a venda — o que NUNCA pode acontecer é duplicidade.
  assert.ok(ok.length >= 1, `ao menos uma conversão deve vencer; falhas: ${falhas.map((f) => f?.message).join(' | ')}`);
  const vendaIds = new Set(ok.map((r) => r.vendaId));
  assert.equal(vendaIds.size, 1, 'todas as vencedoras apontam para a MESMA venda');
  const vendaId = [...vendaIds][0];

  assert.equal(await contar('vendas', 'pedido_externo_canal = $1 AND pedido_externo_id = $2', ['MERCADOPAGO', pedidoExterno]), 1);
  assert.equal(await contar('movimentacoes', 'venda_id = $1', [vendaId]), 1);
  assert.equal(await contar('lancamentos_financeiros', "referencia_tipo = 'venda' AND referencia_id = $1", [vendaId]), 1);

  const tamanho = await novoTamanho(produto.tamanhoCodigo);
  assert.equal(await saldoDe(produto.produtoId, Number(tamanho.id), produto.local), 7);
});

// ---------------------------------------------------------------------------
// 4) Multiempresa — a empresa vem da ordem; ator estranho recebe 404
// ---------------------------------------------------------------------------
test('GOLIVE-03: ator de outra empresa não converte a ordem e nada é escrito no tenant alheio', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const produto = await produtoComSaldo(a.empresaId, 70, 5, 'M');
  const pedidoExterno = unico('TENANT-ORDER');
  const saleId = await ingerirOrdem({
    empresaId: a.empresaId,
    usuarioId: a.ator.id,
    channel: 'MERCADOLIVRE',
    externalOrderId: pedidoExterno,
    itens: [await itemCasado(produto, 1, 7000)],
  });

  await assert.rejects(() => converter(saleId, b.ator), (e: any) => (e?.status ?? e?.statusCode) === 404);

  assert.equal(await contar('vendas', 'pedido_externo_canal = $1 AND pedido_externo_id = $2', ['MERCADOLIVRE', pedidoExterno]), 0);
  const tamanho = await novoTamanho(produto.tamanhoCodigo);
  assert.equal(await saldoDe(produto.produtoId, Number(tamanho.id), produto.local), 5);

  // A empresa dona converte normalmente.
  const r = await converter(saleId, a.ator);
  assert.equal(r.empresaId, a.empresaId);
  const venda = await query(`SELECT empresa_id FROM vendas WHERE id = $1`, [r.vendaId]);
  assert.equal(Number(venda.rows[0].empresa_id), a.empresaId);
});

// ---------------------------------------------------------------------------
// 4.1) Consolidação é somente leitura — não pode disparar efeito operacional
// ---------------------------------------------------------------------------
test('GOLIVE-03: ator em visão consolidada não converte ordem de outra empresa', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const produto = await produtoComSaldo(a.empresaId, 80, 6, 'M');
  const pedidoExterno = unico('CONSOLIDATED-READONLY');
  const saleId = await ingerirOrdem({
    empresaId: a.empresaId,
    usuarioId: a.ator.id,
    channel: 'MERCADOLIVRE',
    externalOrderId: pedidoExterno,
    itens: [await itemCasado(produto, 2, 8000)],
  });

  // B tem privilégio de leitura consolidada, mas não pode converter a ordem A.
  const atorConsolidado = {
    ...b.ator,
    empresas: [a.empresaId, b.empresaId],
    pode_consolidar: true,
    consolidar: true,
  } as any;
  await assert.rejects(
    () => converter(saleId, atorConsolidado),
    (e: any) => (e?.status ?? e?.statusCode) === 403
  );

  assert.equal(await contar('vendas', 'pedido_externo_canal = $1 AND pedido_externo_id = $2', ['MERCADOLIVRE', pedidoExterno]), 0);
  assert.equal(await contar('movimentacoes', 'empresa_id = $1 AND produto_id = $2 AND tipo = $3', [a.empresaId, produto.produtoId, 'saida']), 0, 'nenhuma movimentação de saída pode ser criada');
  assert.equal(await contar('lancamentos_financeiros', "referencia_tipo = 'venda' AND referencia_id IN (SELECT id FROM vendas WHERE pedido_externo_canal = $1 AND pedido_externo_id = $2)", ['MERCADOLIVRE', pedidoExterno]), 0);
  const tamanho = await novoTamanho(produto.tamanhoCodigo);
  assert.equal(await saldoDe(produto.produtoId, Number(tamanho.id), produto.local), 6, 'nenhuma baixa de estoque pode ocorrer na visão consolidada');

  // O mesmo pedido continua conversível quando o ator seleciona a empresa dona.
  const convertido = await converter(saleId, a.ator);
  assert.equal(convertido.empresaId, a.empresaId);
  assert.equal(await contar('movimentacoes', 'venda_id = $1', [convertido.vendaId]), 1);
});

// ---------------------------------------------------------------------------
// 5) Fail closed — SKU ambíguo ou inexistente nunca vira venda errada
// ---------------------------------------------------------------------------
test('GOLIVE-03: SKU inexistente rejeita a conversão (fail closed, nada é criado)', async () => {
  const t = await novoTenant();
  const pedidoExterno = unico('UNKNOWN-SKU');
  const saleId = await ingerirOrdem({
    empresaId: t.empresaId,
    usuarioId: t.ator.id,
    channel: 'NUVEMSHOP',
    externalOrderId: pedidoExterno,
    itens: [{ sku: unico('SKU-INEXISTENTE'), titulo: 'Produto Fantasma', quantidade: 1, precoCents: 1000 }],
  });

  // Item que a ingestao nao conseguiu casar (product_id NULL) NAO vira venda.
  await assert.rejects(() => converter(saleId, t.ator), (e: any) => (e?.status ?? e?.statusCode) === 409);
  assert.equal(await contar('vendas', 'pedido_externo_canal = $1 AND pedido_externo_id = $2', ['NUVEMSHOP', pedidoExterno]), 0);
  const sale = await query(`SELECT operational_venda_id FROM sales WHERE id = $1`, [saleId]);
  assert.equal(sale.rows[0].operational_venda_id, null);
});

test('GOLIVE-03: item casado com produto de OUTRA empresa rejeita a conversao (vinculo cruzado)', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const produtoB = await produtoComSaldo(b.empresaId, 10, 10, 'M');
  const pedidoExterno = unico('CROSS-ORDER');
  // Simula um registro legado anterior à migration 0137. O trigger atual
  // impede que novas linhas cruzadas sejam inseridas; desligamos somente esse
  // trigger durante a fixture para provar também que a conversão operacional
  // continua fail-closed diante de histórico inválido já existente.
  let saleId: string;
  await query(`ALTER TABLE sale_items DISABLE TRIGGER trg_sale_items_tenant_guard`);
  try {
    saleId = await ingerirOrdem({
      empresaId: a.empresaId,
      usuarioId: a.ator.id,
      channel: 'MERCADOLIVRE',
      externalOrderId: pedidoExterno,
      itens: [{ sku: produtoB.sku, titulo: 'Camisa', quantidade: 1, precoCents: 1000, produtoId: produtoB.produtoId }],
    });
  } finally {
    await query(`ALTER TABLE sale_items ENABLE TRIGGER trg_sale_items_tenant_guard`);
  }

  try {
    await assert.rejects(() => converter(saleId, a.ator), (e: any) => (e?.status ?? e?.statusCode) === 409);
    assert.equal(await contar('vendas', 'pedido_externo_canal = $1 AND pedido_externo_id = $2', ['MERCADOLIVRE', pedidoExterno]), 0);
  } finally {
    // Não deixar a fixture legada inválida contaminar replay de migrations
    // nem o teste de recuperação de backup que roda depois.
    await query('DELETE FROM sale_items WHERE sale_id = $1', [saleId]).catch(() => undefined);
    await query('DELETE FROM sales WHERE id = $1', [saleId]).catch(() => undefined);
  }
});

// ---------------------------------------------------------------------------
// 5.1) Corrida entre troca de tenant da venda e inclusão de item.
// ---------------------------------------------------------------------------
test('GOLIVE-03: locks do guard impedem corrida entre item e troca de empresa da venda', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const produtoA = await produtoComSaldo(a.empresaId, 25, 5, 'M');
  const skuReassign = unico('RACE-PROD');
  const produtoReassign = await novoProduto({ empresa_id: a.empresaId, sku: skuReassign, nome: unico('Produto corrida'), preco_venda: 15, custo: 4, ativo: true });
  const produtoReassignId = Number(produtoReassign.id);
  const { Client } = await import('pg');
  const itemClient = new Client({ connectionString: process.env.DATABASE_URL });
  const saleClient = new Client({ connectionString: process.env.DATABASE_URL });
  await Promise.all([itemClient.connect(), saleClient.connect()]);

  const criarVendaVazia = async (sufixo: string) => {
    const id = unico(sufixo);
    await query(
      `INSERT INTO sales (id, reference, quantity, amount_cents, currency, status, occurred_at, channel, usuario_id, empresa_id)
       VALUES ($1, $1, 1, 0, 'BRL', 'PENDING', now(), 'BROBOND', $2, $3)`,
      [id, a.ator.id, a.empresaId]
    );
    return id;
  };
  const inserirItem = (saleId: string, suffix: string, productId = produtoA.produtoId) => itemClient.query(
    `INSERT INTO sale_items (id, sale_id, product_id, quantity, unit_price_cents, subtotal_cents)
     VALUES ($1, $2, $3, 1, 2500, 2500)`,
    [unico(suffix), saleId, productId]
  );
  const itemPid = Number((await itemClient.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const salePid = Number((await saleClient.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const esperarLock = async (pid: number, descricao: string) => {
    const limite = Date.now() + 5000;
    while (Date.now() < limite) {
      const estado = await query(
        `SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1`,
        [pid]
      );
      if (estado.rows[0]?.wait_event_type === 'Lock') return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Timeout aguardando lock PostgreSQL: ${descricao}`);
  };

  try {
    // Caso 1: o item trava a venda em FOR SHARE. A troca de empresa espera;
    // depois do COMMIT do item, a troca retoma e é rejeitada pelo guard.
    const saleItemFirst = await criarVendaVazia('RACE-ITEM-FIRST');
    await itemClient.query('BEGIN');
    await inserirItem(saleItemFirst, 'RACE-ITEM');
    let erroTroca: any = null;
    const trocaPendente = saleClient.query(
      'UPDATE sales SET empresa_id = $2 WHERE id = $1',
      [saleItemFirst, b.empresaId]
    ).then(() => null, (error: any) => error);
    await esperarLock(salePid, 'UPDATE sales aguardando item');
    await itemClient.query('COMMIT');
    erroTroca = await trocaPendente;
    assert.equal(erroTroca?.code, '23514', 'a troca não pode passar após um item da Empresa A ser confirmado');
    const empresaAposItem = await query('SELECT empresa_id FROM sales WHERE id = $1', [saleItemFirst]);
    assert.equal(Number(empresaAposItem.rows[0].empresa_id), a.empresaId);

    // Caso 2: a troca trava a venda em FOR UPDATE. O item espera; após o
    // COMMIT da troca, o trigger lê a nova empresa e rejeita o produto de A.
    const saleUpdateFirst = await criarVendaVazia('RACE-SALE-FIRST');
    await saleClient.query('BEGIN');
    await saleClient.query(
      'UPDATE sales SET empresa_id = $2 WHERE id = $1',
      [saleUpdateFirst, b.empresaId]
    );
    await itemClient.query('BEGIN');
    let erroItem: any = null;
    const itemPendente = inserirItem(saleUpdateFirst, 'RACE-SALE-ITEM')
      .then(() => null, (error: any) => error);
    await esperarLock(itemPid, 'INSERT sale_items aguardando troca de empresa');
    await saleClient.query('COMMIT');
    erroItem = await itemPendente;
    assert.equal(erroItem?.code, '23514', 'o item da Empresa A não pode entrar após a venda mudar para B');
    await itemClient.query('ROLLBACK');
    const itemPersistido = await query('SELECT COUNT(*)::int AS n FROM sale_items WHERE sale_id = $1', [saleUpdateFirst]);
    assert.equal(Number(itemPersistido.rows[0].n), 0);
    const empresaAposTroca = await query('SELECT empresa_id FROM sales WHERE id = $1', [saleUpdateFirst]);
    assert.equal(Number(empresaAposTroca.rows[0].empresa_id), b.empresaId);

    // Caso 3: a reatribuição do produto começa primeiro. O INSERT espera pelo
    // FOR SHARE do produto e, após o COMMIT, precisa rejeitar a empresa nova.
    const saleProdutoFirst = await criarVendaVazia('RACE-PRODUCT-FIRST');
    await saleClient.query('BEGIN');
    await saleClient.query(
      'UPDATE produtos SET empresa_id = $2 WHERE id = $1',
      [produtoReassignId, b.empresaId]
    );
    await itemClient.query('BEGIN');
    const itemAposReassign = inserirItem(saleProdutoFirst, 'RACE-PRODUCT-ITEM', produtoReassignId)
      .then(() => null, (error: any) => error);
    await esperarLock(itemPid, 'INSERT sale_items aguardando reatribuição do produto');
    await saleClient.query('COMMIT');
    const erroItemAposReassign = await itemAposReassign;
    assert.equal(erroItemAposReassign?.code, '23514', 'item não pode ser associado depois que o produto muda de empresa');
    await itemClient.query('ROLLBACK');
    const empresaProdutoAposReassign = await query('SELECT empresa_id FROM produtos WHERE id = $1', [produtoReassignId]);
    assert.equal(Number(empresaProdutoAposReassign.rows[0].empresa_id), b.empresaId);

    // Caso 4: o item começa primeiro. A troca do produto espera pelo FOR SHARE
    // e, após o COMMIT do item, é rejeitada pelo trigger de produtos.
    await query('UPDATE produtos SET empresa_id = $2 WHERE id = $1', [produtoReassignId, a.empresaId]);
    const saleItemProductFirst = await criarVendaVazia('RACE-ITEM-PRODUCT-FIRST');
    await itemClient.query('BEGIN');
    await inserirItem(saleItemProductFirst, 'RACE-ITEM-PRODUCT', produtoReassignId);
    await saleClient.query('BEGIN');
    const reassignPendente = saleClient.query(
      'UPDATE produtos SET empresa_id = $2 WHERE id = $1',
      [produtoReassignId, b.empresaId]
    ).then(() => null, (error: any) => error);
    await esperarLock(salePid, 'UPDATE produtos aguardando item');
    await itemClient.query('COMMIT');
    const erroReassign = await reassignPendente;
    assert.equal(erroReassign?.code, '23514', 'produto não pode mudar de empresa depois que um item o referencia');
    await saleClient.query('ROLLBACK');
    const produtoMantidoA = await query('SELECT empresa_id FROM produtos WHERE id = $1', [produtoReassignId]);
    assert.equal(Number(produtoMantidoA.rows[0].empresa_id), a.empresaId);
  } finally {
    await itemClient.query('ROLLBACK').catch(() => undefined);
    await saleClient.query('ROLLBACK').catch(() => undefined);
    await Promise.all([itemClient.end(), saleClient.end()]);
  }
});

// ---------------------------------------------------------------------------
// 6) BI sem duplicidade — a venda aparece UMA vez
// ---------------------------------------------------------------------------
test('GOLIVE-03: o BI conta a venda do marketplace UMA vez (sem linha duplicada na projeção)', async () => {
  const t = await novoTenant();
  const produto = await produtoComSaldo(t.empresaId, 80, 10, 'M');
  const pedidoExterno = unico('BI-ORDER');
  const saleId = await ingerirOrdem({
    empresaId: t.empresaId,
    usuarioId: t.ator.id,
    channel: 'MERCADOLIVRE',
    externalOrderId: pedidoExterno,
    itens: [await itemCasado(produto, 1, 8000)],
  });

  const r = await converter(saleId, t.ator);

  // A projeção canônica `vendas → sales` roda e NÃO pode criar uma segunda
  // linha para esta venda (ela já é representada pela linha analítica).
  await projetarVendasErp();

  const projecao = await query(`SELECT id FROM sales WHERE id = $1`, [`erp:venda:${r.vendaId}`]);
  assert.equal(projecao.rows.length, 0, 'a venda de marketplace não deve ser projetada de novo');

  const linhasDoPedido = await contar('sales', 'channel = $1 AND external_order_id = $2 AND empresa_id = $3', [
    'MERCADOLIVRE',
    pedidoExterno,
    t.empresaId,
  ]);
  assert.equal(linhasDoPedido, 1, 'o pedido do marketplace deve aparecer exatamente UMA vez no BI');

  // E a linha que existe é a analítica original, já com o vínculo operacional.
  const sale = await query(`SELECT operational_venda_id, amount_cents FROM sales WHERE id = $1`, [saleId]);
  assert.equal(Number(sale.rows[0].operational_venda_id), r.vendaId);
  assert.equal(Number(sale.rows[0].amount_cents), 8000);
});

// ---------------------------------------------------------------------------
// 7) Conflito de ID entre tenants é reportado no caminho PostgreSQL
// ---------------------------------------------------------------------------
test('GOLIVE-03: projeção SQL reporta conflito de ID sem reescrever a empresa proprietária', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const venda = await query(
    `INSERT INTO vendas (empresa_id, status, total, data, criado_em, canal_venda)
     VALUES ($1, 'faturada', 125.00, now(), now(), 'site_varejo')
     RETURNING id`,
    [a.empresaId]
  );
  const vendaId = Number(venda.rows[0].id);
  const projectionId = `erp:venda:${vendaId}`;
  const amountOriginal = 77777;
  await query(
    `INSERT INTO sales (id, reference, quantity, amount_cents, currency, status, occurred_at,
                        channel, external_order_id, usuario_id, empresa_id, freight_cents, created_at, updated_at)
     VALUES ($1, $2, 1, $3, 'BRL', 'PAID'::sale_status, now(), 'BROBOND'::sale_channel,
             NULL, $4, $5, 0, now(), now())`,
    [projectionId, unico('TENANT-OWNER-PROJECTION'), amountOriginal, b.ator.id, b.empresaId]
  );
  const itemId = `erp:item:${unico('TENANT-CONFLICT-ITEM')}`;
  await query(
    `INSERT INTO sale_items (id, sale_id, product_id, size_id, variacao_externa, quantity,
                             unit_price_cents, discount_cents, subtotal_cents, created_at)
     VALUES ($1, $2, NULL, NULL, 'B-variant', 1, $3, 0, $3, now())`,
    [itemId, projectionId, amountOriginal]
  );

  const resultado = await projetarVendasErp([vendaId], a.empresaId);
  assert.equal(resultado.vendas, 0, 'a projeção conflitante não pode reescrever a linha existente');
  assert.equal(resultado.conflitosTenant, 1, 'o conflito deve ser reportado também em PostgreSQL');
  const preservada = await query('SELECT empresa_id, amount_cents FROM sales WHERE id = $1', [projectionId]);
  assert.equal(Number(preservada.rows[0].empresa_id), b.empresaId);
  assert.equal(Number(preservada.rows[0].amount_cents), amountOriginal);
  const itemPreservado = await query('SELECT COUNT(*)::int AS n FROM sale_items WHERE id = $1', [itemId]);
  assert.equal(Number(itemPreservado.rows[0].n), 1, 'itens do tenant proprietário não podem ser removidos por uma projeção conflitante');
});

// ---------------------------------------------------------------------------
// 8) Rollback — falha no meio não deixa estado parcial
// ---------------------------------------------------------------------------
test('GOLIVE-03: falha de conversão (ordem sem itens) não deixa venda nem baixa parciais', async () => {
  const t = await novoTenant();
  const pedidoExterno = unico('EMPTY-ORDER');
  const saleId = await ingerirOrdem({
    empresaId: t.empresaId,
    usuarioId: t.ator.id,
    channel: 'NUVEMSHOP',
    externalOrderId: pedidoExterno,
    itens: [],
  });

  await assert.rejects(() => converter(saleId, t.ator), (e: any) => (e?.status ?? e?.statusCode) === 409);
  assert.equal(await contar('vendas', 'pedido_externo_canal = $1 AND pedido_externo_id = $2', ['NUVEMSHOP', pedidoExterno]), 0);
  const sale = await query(`SELECT operational_venda_id FROM sales WHERE id = $1`, [saleId]);
  assert.equal(sale.rows[0].operational_venda_id, null);
});

// ---------------------------------------------------------------------------
// 9) Referência idempotente é determinística
// ---------------------------------------------------------------------------
test('GOLIVE-03: a referência idempotente é determinística por empresa/canal/pedido', () => {
  assert.equal(marketplaceVendaReference(1, 'MERCADOLIVRE', 'A1'), marketplaceVendaReference(1, 'MERCADOLIVRE', 'A1'));
  assert.notEqual(marketplaceVendaReference(1, 'MERCADOLIVRE', 'A1'), marketplaceVendaReference(2, 'MERCADOLIVRE', 'A1'));
  assert.notEqual(marketplaceVendaReference(1, 'MERCADOLIVRE', 'A1'), marketplaceVendaReference(1, 'NUVEMSHOP', 'A1'));
});
