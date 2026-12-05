import { test } from 'node:test';
import assert from 'node:assert/strict';

const skip = process.env.DATABASE_URL ? false : 'requer DATABASE_URL (job testes-postgres do CI)';

function mockReq(user: any, query: Record<string, string> = {}, body: any = {}): any {
  return { user, query, body, params: {} };
}

function mockRes() {
  let payload: any;
  let status = 0;
  const res: any = {
    json(value: any) { payload = value; if (!status) status = 200; return res; },
    status(value: number) { status = value; return res; },
    setHeader() { return res; },
  };
  return { res, payload: () => payload, code: () => status };
}

async function chamar(handler: (req: any, res: any) => Promise<unknown>, req: any) {
  const response = mockRes();
  await handler(req, response.res);
  return { status: response.code(), body: response.payload() };
}

test('comandos analíticos de um tenant não apagam nem recalculam dados de outro tenant', { skip }, async () => {
  const { migrate, pool } = await import('../../src/db');
  await migrate();
  const { RESOURCES } = await import('../../src/resources');
  const { createRecord } = await import('../../src/services');
  const { negociosABCRecalcular, negociosMargensRecalcular, negociosVendaManual, projetarVendasErp } = await import('../../src/negocios');

  const sufixo = `tenant-bi-${process.pid}-${Date.now() % 1e9}`;
  const usuarioAResult = await pool!.query(
    `INSERT INTO usuarios (nome, email, perfil) VALUES ($1, $2, 'admin') RETURNING id`,
    [`Admin A ${sufixo}`, `admin-a-${sufixo}@pg.teste`]
  );
  const usuarioBResult = await pool!.query(
    `INSERT INTO usuarios (nome, email, perfil) VALUES ($1, $2, 'admin') RETURNING id`,
    [`Admin B ${sufixo}`, `admin-b-${sufixo}@pg.teste`]
  );
  const usuarioA = Number(usuarioAResult.rows[0].id);
  const usuarioB = Number(usuarioBResult.rows[0].id);
  const root = { id: usuarioA, name: 'Admin A', perfil: 'admin' as const, empresa_id: 1, empresas: [1] };

  let empresaA = 0;
  let empresaB = 0;
  let produtoA = 0;
  let produtoB = 0;
  let vendaOperacionalA = 0;
  let vendaOperacionalA2 = 0;
  let vendaOperacionalA3 = 0;
  let vendaOperacionalA4 = 0;
  const vendaB = `bi-tenant-b-${sufixo}`;
  const itemB = `bi-tenant-item-b-${sufixo}`;
  const itemCrossTenant = `bi-cross-tenant-item-${sufixo}`;
  const calculadoAntigo = '2000-01-01T00:00:00.000Z';

  try {
    empresaA = Number((await createRecord(RESOURCES.empresas, { nome: `Empresa A ${sufixo}` }, root)).id);
    empresaB = Number((await createRecord(RESOURCES.empresas, { nome: `Empresa B ${sufixo}` }, root)).id);

    await pool!.query(`UPDATE usuarios SET empresa_id = $1 WHERE id = $2`, [empresaA, usuarioA]);
    await pool!.query(`UPDATE usuarios SET empresa_id = $1 WHERE id = $2`, [empresaB, usuarioB]);
    await pool!.query(
      `INSERT INTO usuario_empresas (usuario_id, empresa_id) VALUES ($1, $2), ($3, $4) ON CONFLICT DO NOTHING`,
      [usuarioA, empresaA, usuarioB, empresaB]
    );

    const atorA = {
      id: usuarioA, name: 'Admin A', perfil: 'admin' as const,
      empresa_id: empresaA, empresa_sessao: empresaA, empresas: [empresaA, empresaB],
      pode_consolidar: true, consolidar: false,
    };
    const atorAConsolidado = { ...atorA, consolidar: true };
    const atorB = {
      id: usuarioB, name: 'Admin B', perfil: 'admin' as const,
      empresa_id: empresaB, empresa_sessao: empresaB, empresas: [empresaB],
      pode_consolidar: false, consolidar: false,
    };

    produtoA = Number((await createRecord(
      RESOURCES.produtos,
      { sku: `BI-A-${sufixo}`, nome: 'Produto A', ncm: '61091000', custo: 5, preco_venda: 20 },
      atorA
    )).id);
    produtoB = Number((await createRecord(
      RESOURCES.produtos,
      { sku: `BI-B-${sufixo}`, nome: 'Produto B', ncm: '61091000', custo: 7, preco_venda: 30 },
      atorB
    )).id);

    await pool!.query(
      `INSERT INTO sales (
         id, reference, quantity, amount_cents, currency, status, occurred_at,
         channel, usuario_id, empresa_id, freight_cents, net_cents, cmv_cents,
         tax_cents, gross_profit_cents, margin_pct, margem_calculada_em
       ) VALUES ($1, $2, 1, 9000, 'BRL', 'PAID', now(), 'LOJA_FISICA', $3, $4, 0, NULL, NULL, NULL, NULL, NULL, NULL)`,
      [vendaB, `ref-${sufixo}`, usuarioB, empresaB]
    );
    await pool!.query(
      `INSERT INTO sale_items (id, sale_id, product_id, quantity, unit_price_cents, discount_cents, subtotal_cents)
       VALUES ($1, $2, $3, 1, 9000, 0, 9000)`,
      [itemB, vendaB, produtoB]
    );
    await pool!.query(
      `INSERT INTO produto_abc (empresa_id, produto_id, faturamento_cents, pct_total, pct_acumulado, classe, calculado_em)
       VALUES ($1, $2, 777, 100, 100, 'A', $3::timestamptz)`,
      [empresaB, produtoB, calculadoAntigo]
    );

    await assert.rejects(
      () => negociosABCRecalcular(mockReq(atorA, { empresa_id: String(empresaB) }) as any, mockRes().res),
      (erro: any) => erro?.status === 403,
      'um administrador da Empresa A não pode direcionar escrita para a Empresa B'
    );
    await assert.rejects(
      () => negociosABCRecalcular(mockReq(atorAConsolidado) as any, mockRes().res),
      (erro: any) => erro?.status === 403,
      'a visão consolidada permanece somente leitura para recálculos'
    );
    await assert.rejects(
      () => negociosMargensRecalcular(mockReq(atorAConsolidado) as any, mockRes().res),
      (erro: any) => erro?.status === 403,
      'a visão consolidada não pode disparar recálculo de margens'
    );
    await assert.rejects(
      () => negociosVendaManual(mockReq(atorAConsolidado, {}, {
        canal: 'LOJA_FISICA', status: 'PAID',
        itens: [{ product_id: produtoA, quantity: 1, unit_price_cents: 2000 }],
      }) as any, mockRes().res),
      (erro: any) => erro?.status === 403,
      'a visão consolidada não pode registrar venda manual'
    );

    const opA = await pool!.query(
      `INSERT INTO vendas (empresa_id, data, status, total)
       VALUES ($1, CURRENT_DATE, 'faturada', 23.50) RETURNING id`,
      [empresaA]
    );
    vendaOperacionalA = Number(opA.rows[0].id);
    await pool!.query(
      `INSERT INTO itens_venda (venda_id, produto_id, quantidade, preco_unitario, subtotal)
       VALUES ($1, $2, 1, 23.50, 23.50), ($1, $3, 1, 99.00, 99.00)`,
      [vendaOperacionalA, produtoA, produtoB]
    );

    const tentativaOutroTenant = await projetarVendasErp([vendaOperacionalA], empresaB);
    assert.equal(tentativaOutroTenant.vendas, 0, 'a projeção direcionada para B não pode materializar uma venda de A');
    const inexistenteEmB = await pool!.query(
      `SELECT id FROM sales WHERE id = $1`,
      [`erp:venda:${vendaOperacionalA}`]
    );
    assert.equal(inexistenteEmB.rows.length, 0);

    const projecaoA = await projetarVendasErp([vendaOperacionalA], empresaA);
    assert.equal(projecaoA.vendas, 1, 'a mesma venda deve ser projetada quando o tenant correto é informado');
    assert.equal(projecaoA.itens, 1, 'somente o item válido da Empresa A deve ser projetado');
    assert.equal(projecaoA.itensRejeitados, 1, 'a referência ao produto da Empresa B deve ser contabilizada e ignorada');
    const itensProjetadosA = await pool!.query(
      `SELECT product_id FROM sale_items WHERE sale_id = $1`,
      [`erp:venda:${vendaOperacionalA}`]
    );
    assert.deepEqual(itensProjetadosA.rows.map((row: any) => Number(row.product_id)), [produtoA]);

    // Simula uma referência legada alterada diretamente na origem depois da
    // primeira projeção. A próxima execução precisa remover a linha analítica
    // antiga, não apenas deixar de inserir a referência inválida.
    await pool!.query(
      `UPDATE itens_venda SET produto_id = $1 WHERE venda_id = $2`,
      [produtoB, vendaOperacionalA]
    );
    const reprojecaoA = await projetarVendasErp([vendaOperacionalA], empresaA);
    assert.equal(reprojecaoA.itensRejeitados, 2);
    assert.equal(reprojecaoA.itens, 0);
    const itensInvalidosPersistidos = await pool!.query(
      `SELECT COUNT(*)::int AS n FROM sale_items WHERE sale_id = $1`,
      [`erp:venda:${vendaOperacionalA}`]
    );
    assert.equal(Number(itensInvalidosPersistidos.rows[0].n), 0, 'reprojeção remove vínculo antigo que deixou de ser válido');

    // Um item operacional movido entre duas vendas da mesma empresa precisa
    // acompanhar a nova venda no modelo analítico, sem ficar preso à anterior.
    const opA2 = await pool!.query(
      `INSERT INTO vendas (empresa_id, data, status, total)
       VALUES ($1, CURRENT_DATE, 'faturada', 20.00) RETURNING id`,
      [empresaA]
    );
    vendaOperacionalA2 = Number(opA2.rows[0].id);
    const opA3 = await pool!.query(
      `INSERT INTO vendas (empresa_id, data, status, total)
       VALUES ($1, CURRENT_DATE, 'faturada', 20.00) RETURNING id`,
      [empresaA]
    );
    vendaOperacionalA3 = Number(opA3.rows[0].id);
    const itemMovido = await pool!.query(
      `INSERT INTO itens_venda (venda_id, produto_id, quantidade, preco_unitario, subtotal)
       VALUES ($1, $2, 1, 20.00, 20.00) RETURNING id`,
      [vendaOperacionalA2, produtoA]
    );
    const itemMovidoId = Number(itemMovido.rows[0].id);
    const projecaoOrigem = await projetarVendasErp([vendaOperacionalA2], empresaA);
    assert.equal(projecaoOrigem.itens, 1);
    await pool!.query(`UPDATE itens_venda SET venda_id = $1 WHERE id = $2`, [vendaOperacionalA3, itemMovidoId]);
    const projecaoDestino = await projetarVendasErp([vendaOperacionalA3], empresaA);
    assert.equal(projecaoDestino.itens, 1, 'a projeção de destino deve aceitar a transferência dentro do tenant');
    const itemDepoisDaMudanca = await pool!.query(
      `SELECT sale_id FROM sale_items WHERE id = $1`,
      [`erp:item:${itemMovidoId}`]
    );
    assert.equal(itemDepoisDaMudanca.rows[0].sale_id, `erp:venda:${vendaOperacionalA3}`);
    const itemNaVendaAntiga = await pool!.query(
      `SELECT COUNT(*)::int AS n FROM sale_items WHERE id = $1 AND sale_id = $2`,
      [`erp:item:${itemMovidoId}`, `erp:venda:${vendaOperacionalA2}`]
    );
    assert.equal(Number(itemNaVendaAntiga.rows[0].n), 0, 'a venda antiga não pode reter o item movido');

    // Colisão de ID entre empresas: mesmo ID analítico não pode mover um item
    // que pertence à Empresa B para a venda projetada da Empresa A.
    const opA4 = await pool!.query(
      `INSERT INTO vendas (empresa_id, data, status, total)
       VALUES ($1, CURRENT_DATE, 'faturada', 20.00) RETURNING id`,
      [empresaA]
    );
    vendaOperacionalA4 = Number(opA4.rows[0].id);
    const itemColisao = await pool!.query(
      `INSERT INTO itens_venda (venda_id, produto_id, quantidade, preco_unitario, subtotal)
       VALUES ($1, $2, 1, 20.00, 20.00) RETURNING id`,
      [vendaOperacionalA4, produtoA]
    );
    const itemColisaoId = Number(itemColisao.rows[0].id);
    await projetarVendasErp([vendaOperacionalA4], empresaA);
    await pool!.query('ALTER TABLE sale_items DISABLE TRIGGER trg_sale_items_tenant_guard');
    try {
      await pool!.query(
        `UPDATE sale_items SET sale_id = $1, product_id = $2 WHERE id = $3`,
        [vendaB, produtoB, `erp:item:${itemColisaoId}`]
      );
    } finally {
      await pool!.query('ALTER TABLE sale_items ENABLE TRIGGER trg_sale_items_tenant_guard');
    }
    await projetarVendasErp([vendaOperacionalA4], empresaA);
    const itemColidido = await pool!.query(
      `SELECT sale_id, product_id FROM sale_items WHERE id = $1`,
      [`erp:item:${itemColisaoId}`]
    );
    assert.equal(itemColidido.rows[0].sale_id, vendaB, 'ID de item pertencente à Empresa B não pode ser reassociado à Empresa A');
    assert.equal(Number(itemColidido.rows[0].product_id), produtoB);

    // Defesa em profundidade: simula uma linha legada inválida que escapou
    // dos guards de escrita. O agregado ABC não pode associar produto B à empresa A.
    await pool!.query('ALTER TABLE sale_items DISABLE TRIGGER trg_sale_items_tenant_guard');
    try {
      await pool!.query(
        `INSERT INTO sale_items (id, sale_id, product_id, quantity, unit_price_cents, discount_cents, subtotal_cents)
         VALUES ($1, $2, $3, 1, 9999, 0, 9999)`,
        [itemCrossTenant, `erp:venda:${vendaOperacionalA}`, produtoB]
      );
    } finally {
      await pool!.query('ALTER TABLE sale_items ENABLE TRIGGER trg_sale_items_tenant_guard');
    }

    const abc = await chamar(negociosABCRecalcular as any, mockReq(atorA));
    assert.equal(abc.status, 200);
    const abcCrossTenant = await pool!.query(
      `SELECT 1 FROM produto_abc WHERE empresa_id = $1 AND produto_id = $2`,
      [empresaA, produtoB]
    );
    assert.equal(abcCrossTenant.rows.length, 0, 'a curva ABC não pode gravar produto da Empresa B na Empresa A');
    let sentinel = await pool!.query(
      `SELECT faturamento_cents, calculado_em FROM produto_abc WHERE empresa_id = $1 AND produto_id = $2`,
      [empresaB, produtoB]
    );
    assert.equal(sentinel.rows.length, 1, 'recalcular a Empresa A não pode apagar a curva da Empresa B');
    assert.equal(Number(sentinel.rows[0].faturamento_cents), 777);
    assert.equal(new Date(sentinel.rows[0].calculado_em).toISOString(), calculadoAntigo);

    const margens = await chamar(negociosMargensRecalcular as any, mockReq(atorA));
    assert.equal(margens.status, 200);
    const vendaADepoisMargens = await pool!.query(
      `SELECT cmv_cents, tax_cents, gross_profit_cents FROM sales WHERE id = $1`,
      [`erp:venda:${vendaOperacionalA}`]
    );
    assert.equal(Number(vendaADepoisMargens.rows[0].cmv_cents), 0, 'produto de outra empresa não entra no CMV');
    assert.equal(Number(vendaADepoisMargens.rows[0].tax_cents), 0, 'produto de outra empresa não recebe alíquota da venda A');
    assert.equal(Number(vendaADepoisMargens.rows[0].gross_profit_cents), 2350, 'margem não incorpora item de produto alheio');
    const vendaBDepoisMargens = await pool!.query(
      `SELECT gross_profit_cents, margem_calculada_em FROM sales WHERE id = $1`,
      [vendaB]
    );
    assert.equal(vendaBDepoisMargens.rows[0].gross_profit_cents, null, 'recalcular margens da Empresa A não atualiza a Empresa B');
    assert.equal(vendaBDepoisMargens.rows[0].margem_calculada_em, null);

    const manual = await chamar(
      negociosVendaManual as any,
      mockReq(atorA, {}, {
        canal: 'LOJA_FISICA',
        status: 'PAID',
        occurred_at: '2026-12-04',
        itens: [{ product_id: produtoA, quantity: 1, unit_price_cents: 2000 }],
      })
    );
    assert.equal(manual.status, 201);
    sentinel = await pool!.query(
      `SELECT faturamento_cents, calculado_em FROM produto_abc WHERE empresa_id = $1 AND produto_id = $2`,
      [empresaB, produtoB]
    );
    assert.equal(sentinel.rows.length, 1, 'registrar venda A não pode reconstruir nem apagar a curva B');
    assert.equal(Number(sentinel.rows[0].faturamento_cents), 777);
    assert.equal(new Date(sentinel.rows[0].calculado_em).toISOString(), calculadoAntigo);
  } finally {
    if (empresaA || empresaB) {
      await pool!.query(`DELETE FROM sales WHERE empresa_id = ANY($1::int[])`, [[empresaA, empresaB]]).catch(() => undefined);
      const vendasOperacionais = [vendaOperacionalA, vendaOperacionalA2, vendaOperacionalA3, vendaOperacionalA4].filter(Boolean);
      if (vendasOperacionais.length) await pool!.query(`DELETE FROM vendas WHERE id = ANY($1::int[])`, [vendasOperacionais]).catch(() => undefined);
      await pool!.query(`DELETE FROM produto_abc WHERE empresa_id = ANY($1::int[])`, [[empresaA, empresaB]]).catch(() => undefined);
    }
    if (produtoA || produtoB) {
      await pool!.query(`DELETE FROM produtos WHERE id = ANY($1::int[])`, [[produtoA, produtoB].filter(Boolean)]).catch(() => undefined);
    }
    await pool!.query(`DELETE FROM usuario_empresas WHERE usuario_id = ANY($1::int[])`, [[usuarioA, usuarioB]]).catch(() => undefined);
    await pool!.query(`DELETE FROM usuarios WHERE id = ANY($1::int[])`, [[usuarioA, usuarioB]]).catch(() => undefined);
    if (empresaA || empresaB) {
      await pool!.query(`DELETE FROM empresas WHERE id = ANY($1::int[])`, [[empresaA, empresaB].filter(Boolean)]).catch(() => undefined);
    }
  }
});
