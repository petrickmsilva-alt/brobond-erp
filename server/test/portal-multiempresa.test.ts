// ============================================================================
// PORTAL DO CLIENTE — REGRESSÃO DE ISOLAMENTO MULTIEMPRESA.
// Prova que pedidos, itens, produtos e recompras ficam no tenant do cliente
// vinculado ao token público. Os fixtures usam duas empresas e inserções
// deliberadamente inconsistentes para provar o comportamento fail-closed.
// ============================================================================
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const {
  criarAcessoPortal,
  portalPedidos,
  portalPedidoDetalhe,
  decidirCotacao,
  recomprarPedido,
} = await import('../src/portal');

const store = getStore();
let empresaB = 0;
let clienteB = 0;
let produtoB = 0;
let produtoA = 0;
let tamanhoId = 0;
let vendaB = 0;
let vendaBComProdutoA = 0;
let vendaDeOutraEmpresa = 0;
let tokenB = '';

async function criarVenda(empresaId: number, clienteId: number, produtoId: number, tamanho: number, status = 'cotacao') {
  const venda = await store.insert(RESOURCES.vendas, {
    empresa_id: empresaId,
    cliente_id: clienteId,
    data: '2026-12-04',
    status,
    canal_venda: 'site_varejo',
    condicao_pagamento: 'varejo_vista',
    total: 100,
    frete: 0,
    desconto: 0,
    fin_status: 'a_receber',
  });
  await store.insert(RESOURCES.itens_venda, {
    empresa_id: empresaId,
    venda_id: Number(venda.id),
    produto_id: produtoId,
    tamanho_id: tamanho,
    quantidade: 1,
    preco_unitario: 100,
    desconto_pct: 0,
    subtotal: 100,
  });
  return Number(venda.id);
}

function req(token: string, id?: number, body: Record<string, unknown> = {}) {
  return {
    params: { token, ...(id ? { id: String(id) } : {}) },
    body,
    query: {},
    headers: { 'user-agent': 'portal-tenant-test' },
    socket: { remoteAddress: '203.0.113.20' },
    ip: '203.0.113.20',
  } as any;
}

function resFake() {
  const state: { status: number; body: any } = { status: 200, body: undefined };
  const res: any = {
    status(code: number) { state.status = code; return res; },
    json(body: unknown) { state.body = body; return res; },
    setHeader() { return res; },
  };
  return { res, state };
}

async function chamar(handler: (req: any, res: any) => Promise<unknown>, request: any) {
  const { res, state } = resFake();
  await handler(request, res);
  return state;
}

before(async () => {
  const padrao = await store.get(RESOURCES.empresas, 1);
  if (!padrao) await store.insert(RESOURCES.empresas, { id: 1, nome: 'BROBOND PADRÃO' });
  const empresa = await store.insert(RESOURCES.empresas, { nome: `PORTAL TENANT B ${Date.now()}` });
  empresaB = Number(empresa.id);

  const cliente = await store.insert(RESOURCES.clientes, {
    empresa_id: empresaB,
    nome: 'Cliente Portal B',
    email: 'cliente-b@brobond.test',
    pessoa: 'pf',
    ativo: true,
  });
  clienteB = Number(cliente.id);

  const a = await store.insert(RESOURCES.produtos, {
    empresa_id: 1,
    sku: `PORTAL-A-${Date.now()}`,
    nome: 'Produto privado da Empresa A',
    preco_venda: 70,
    ativo: true,
    exibir_site: true,
  });
  produtoA = Number(a.id);
  const tamanho = await store.insert(RESOURCES.tamanhos, { codigo: `M${String(Date.now()).slice(-8)}`, descricao: 'Tamanho de teste', ordem: 1 });
  tamanhoId = Number(tamanho.id);

  const b = await store.insert(RESOURCES.produtos, {
    empresa_id: empresaB,
    sku: `PORTAL-B-${Date.now()}`,
    nome: 'Produto da Empresa B',
    preco_venda: 100,
    ativo: true,
    exibir_site: true,
  });
  produtoB = Number(b.id);

  vendaB = await criarVenda(empresaB, clienteB, produtoB, tamanhoId, 'cotacao');
  vendaBComProdutoA = await criarVenda(empresaB, clienteB, produtoA, tamanhoId, 'cotacao');
  // Registro propositalmente inconsistente: cliente de B ligado a venda da A.
  // O token de B não pode enumerar, detalhar, decidir ou recomprar esta venda.
  vendaDeOutraEmpresa = await criarVenda(1, clienteB, produtoA, tamanhoId, 'cotacao');

  const acesso = await criarAcessoPortal(clienteB, 'https://portal.brobond.test', 30);
  tokenB = acesso.token;
});

test('portalPedidos lista somente vendas do mesmo tenant do cliente do token', async () => {
  const state = await chamar(portalPedidos, req(tokenB));
  assert.equal(state.status, 200);
  const ids = state.body.pedidos.map((p: any) => Number(p.id));
  assert.ok(ids.includes(vendaB));
  assert.ok(ids.includes(vendaBComProdutoA));
  assert.ok(!ids.includes(vendaDeOutraEmpresa));
});

test('portalPedidoDetalhe recusa venda associada ao cliente, mas pertencente a outra empresa', async () => {
  await assert.rejects(
    () => chamar(portalPedidoDetalhe, req(tokenB, vendaDeOutraEmpresa)),
    (e: any) => e?.status === 404,
  );
});

test('portalPedidoDetalhe não revela produto de outra empresa em item inconsistente', async () => {
  const state = await chamar(portalPedidoDetalhe, req(tokenB, vendaBComProdutoA));
  assert.equal(state.status, 200);
  assert.equal(state.body.itens.length, 1);
  assert.equal(state.body.itens[0].produto, `#${produtoA}`);
  assert.notEqual(state.body.itens[0].produto, 'Produto privado da Empresa A');
});

test('decidirCotacao não altera venda que não pertence ao tenant do cliente', async () => {
  await assert.rejects(
    () => chamar(decidirCotacao, req(tokenB, vendaDeOutraEmpresa, {
      decisao: 'aceitar',
      responsavel: 'Cliente B',
    })),
    (e: any) => e?.status === 404,
  );
  const venda = await store.get(RESOURCES.vendas, vendaDeOutraEmpresa);
  assert.equal(String(venda?.status), 'cotacao');
});

test('decidirCotacao recusa proposta com produto de outra empresa', async () => {
  await assert.rejects(
    () => chamar(decidirCotacao, req(tokenB, vendaBComProdutoA, {
      decisao: 'aceitar',
      responsavel: 'Cliente B',
    })),
    (e: any) => e?.status === 409,
  );
  const venda = await store.get(RESOURCES.vendas, vendaBComProdutoA);
  assert.equal(String(venda?.status), 'cotacao', 'a proposta inconsistente não pode ser aceita');
});

test('recomprarPedido cria a nova venda e os itens explicitamente no tenant do cliente', async () => {
  const state = await chamar(recomprarPedido, req(tokenB, vendaB));
  assert.equal(state.status, 201);
  const novaVenda = await store.get(RESOURCES.vendas, Number(state.body.pedido_id));
  assert.equal(Number(novaVenda?.empresa_id), empresaB);
  assert.equal(Number(novaVenda?.cliente_id), clienteB);

  const itens = await store.list(RESOURCES.itens_venda, {
    page: 1,
    pageSize: 20,
    filter: { venda_id: Number(state.body.pedido_id), empresa_id: empresaB },
  });
  assert.equal(itens.rows.length, 1);
  assert.equal(Number(itens.rows[0].empresa_id), empresaB);
  assert.equal(Number(itens.rows[0].produto_id), produtoB);
});

test('recomprarPedido falha fechado quando item aponta para produto de outra empresa', async () => {
  const antes = await store.countWhere(RESOURCES.vendas, { empresa_id: empresaB });
  await assert.rejects(
    () => chamar(recomprarPedido, req(tokenB, vendaBComProdutoA)),
    (e: any) => e?.status === 409,
  );
  const depois = await store.countWhere(RESOURCES.vendas, { empresa_id: empresaB });
  assert.equal(depois, antes, 'nenhuma recompra parcial pode ser criada');
});
