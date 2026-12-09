// ============================================================================
// SALES TENANT ISOLATION — POSTGRESQL REAL
//
// Complementa os testes MemStore de PDV/propostas com provas no banco real:
//   • Empresa A não lê nem altera venda/caixa da Empresa B pelo PDV;
//   • nenhuma tentativa cross-tenant altera o registro de B nem cria venda
//     na empresa A.
//
// Este arquivo roda em npm run test:pg e falha se DATABASE_URL não existir.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

if (!process.env.DATABASE_URL) {
  throw new Error('sales-tenant-postgresql.test.ts exige DATABASE_URL e PostgreSQL real; não é permitido pular esta prova.');
}

process.env.NODE_ENV = 'test';

const { migrate, query } = await import('../../src/db');
await migrate();
const { RESOURCES } = await import('../../src/resources');
const { getStore } = await import('../../src/services');
const pdv = await import('../../src/pdv');
const itens = await import('../../src/itens');
const { novoCliente, novoLocal, novoProduto, novoTamanho, reqDe, resFake, esperarErro } = await import('../_p1util');

type Ator = { id: number; name: string; perfil: 'admin'; empresa_id: number; empresas: number[] };
type Tenant = { empresaId: number; ator: Ator };

const RODADA = `salesTenant${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
let seq = 0;
const unico = (prefix: string) => `${prefix}-${RODADA}-${++seq}`;

async function novoTenant(): Promise<Tenant> {
  const cnpj = String(Math.floor(10_000_000_000_000 + Math.random() * 89_999_999_999_999));
  const emp = await query('INSERT INTO empresas (nome, cnpj, ativo) VALUES ($1, $2, true) RETURNING id', [unico('Empresa Sales'), cnpj]);
  const empresaId = Number(emp.rows[0].id);
  const usr = await query(
    "INSERT INTO usuarios (nome, email, perfil, empresa_id, ativo) VALUES ($1, $2, 'admin', $3, true) RETURNING id, nome",
    [unico('Admin Sales'), `${unico('sales')}@brobond.test`, empresaId]
  );
  await novoLocal('loja', empresaId, true);
  return {
    empresaId,
    ator: {
      id: Number(usr.rows[0].id),
      name: String(usr.rows[0].nome),
      perfil: 'admin',
      empresa_id: empresaId,
      empresas: [empresaId],
    },
  };
}

test('vendas/PDV PostgreSQL: A não lê nem cancela venda de B e o estado de B permanece intacto', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const s = getStore();
  const clienteB = await novoCliente({ empresa_id: b.empresaId });
  const vendaB = await s.insert(RESOURCES.vendas, {
    empresa_id: b.empresaId,
    cliente_id: Number(clienteB.id),
    data: new Date().toISOString().slice(0, 10),
    status: 'aberta',
    total: 125,
  });

  await esperarErro(
    () => pdv.pagamentosVenda(reqDe({}, { params: { id: String(vendaB.id) }, user: a.ator }), resFake().res),
    404
  );
  await esperarErro(
    () => pdv.cancelarVendaPdv(reqDe({ motivo: 'Tentativa cross-tenant indevida' }, { params: { id: String(vendaB.id) }, user: a.ator }), resFake().res),
    404
  );

  const preservada = await query('SELECT empresa_id, status, total FROM vendas WHERE id = $1', [Number(vendaB.id)]);
  assert.equal(preservada.rows.length, 1);
  assert.equal(Number(preservada.rows[0].empresa_id), b.empresaId);
  assert.equal(preservada.rows[0].status, 'aberta');
  assert.equal(Number(preservada.rows[0].total), 125);

  const vendasA = await s.list(RESOURCES.vendas, { page: 1, pageSize: 20, filter: { empresa_id: a.empresaId } });
  assert.equal(vendasA.rows.length, 0, 'a tentativa de B não pode criar venda no tenant A');
});



test('vendas/itens PostgreSQL: A não lê, altera ou remove item de B nem inclui produto de B em pedido de A', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const s = getStore();
  const clienteA = await novoCliente({ empresa_id: a.empresaId });
  const clienteB = await novoCliente({ empresa_id: b.empresaId });
  const produtoA = await novoProduto({ empresa_id: a.empresaId, sku: unico('SKU-A'), nome: unico('Produto A'), preco_venda: 100 });
  const produtoB = await novoProduto({ empresa_id: b.empresaId, sku: unico('SKU-B'), nome: unico('Produto B'), preco_venda: 200 });
  const tamanho = await novoTamanho('U');
  const vendaA = await s.insert(RESOURCES.vendas, {
    empresa_id: a.empresaId, cliente_id: Number(clienteA.id),
    data: new Date().toISOString().slice(0, 10), status: 'aberta', total: 0,
  });
  const vendaB = await s.insert(RESOURCES.vendas, {
    empresa_id: b.empresaId, cliente_id: Number(clienteB.id),
    data: new Date().toISOString().slice(0, 10), status: 'aberta', total: 200,
  });
  const vendaA2 = await s.insert(RESOURCES.vendas, {
    empresa_id: a.empresaId, cliente_id: Number(clienteA.id),
    data: new Date().toISOString().slice(0, 10), status: 'aberta', total: 150,
  });
  const itemB = await s.insert(RESOURCES.itens_venda, {
    empresa_id: b.empresaId, venda_id: Number(vendaB.id), produto_id: Number(produtoB.id),
    tamanho_id: Number(tamanho.id), quantidade: 1, preco_unitario: 200,
    desconto_pct: 0, subtotal: 200,
  });
  const itemA = await s.insert(RESOURCES.itens_venda, {
    empresa_id: a.empresaId, venda_id: Number(vendaA.id), produto_id: Number(produtoA.id),
    tamanho_id: Number(tamanho.id), quantidade: 1, preco_unitario: 100,
    desconto_pct: 0, subtotal: 100,
  });

  const listReq = reqDe({}, { params: { id: String(vendaB.id) }, user: a.ator });
  listReq.path = '/api/vendas/' + vendaB.id + '/itens';
  await esperarErro(() => itens.listItens(listReq, resFake().res), 404);

  const updateReq = reqDe({ quantidade: 99 }, {
    params: { id: String(vendaB.id), itemId: String(itemB.id) }, user: a.ator,
  });
  updateReq.path = '/api/vendas/' + vendaB.id + '/itens/' + itemB.id;
  await esperarErro(() => itens.updateItem(updateReq, resFake().res), 404);

  const deleteReq = reqDe({}, {
    params: { id: String(vendaB.id), itemId: String(itemB.id) }, user: a.ator,
  });
  deleteReq.path = '/api/vendas/' + vendaB.id + '/itens/' + itemB.id;
  await esperarErro(() => itens.deleteItem(deleteReq, resFake().res), 404);

  const createReq = reqDe({
    produto_id: Number(produtoB.id), tamanho_id: Number(tamanho.id),
    quantidade: 1, preco_unitario: 200,
  }, { params: { id: String(vendaA.id) }, user: a.ator });
  createReq.path = '/api/vendas/' + vendaA.id + '/itens';
  await esperarErro(() => itens.createItem(createReq, resFake().res), 404);

  const moveItemReq = reqDe({ venda_id: Number(vendaA2.id), quantidade: 2 }, {
    params: { id: String(vendaA.id), itemId: String(itemA.id) }, user: a.ator,
  });
  moveItemReq.path = '/api/vendas/' + vendaA.id + '/itens/' + itemA.id;
  await esperarErro(() => itens.updateItem(moveItemReq, resFake().res), 400);

  const moveCrossTenantReq = reqDe({ venda_id: Number(vendaB.id), quantidade: 2 }, {
    params: { id: String(vendaA.id), itemId: String(itemA.id) }, user: a.ator,
  });
  moveCrossTenantReq.path = '/api/vendas/' + vendaA.id + '/itens/' + itemA.id;
  await esperarErro(() => itens.updateItem(moveCrossTenantReq, resFake().res), 400);

  const produtoEstrangeiroReq = reqDe({ produto_id: Number(produtoB.id), quantidade: 2 }, {
    params: { id: String(vendaA.id), itemId: String(itemA.id) }, user: a.ator,
  });
  produtoEstrangeiroReq.path = '/api/vendas/' + vendaA.id + '/itens/' + itemA.id;
  await esperarErro(() => itens.updateItem(produtoEstrangeiroReq, resFake().res), 404);

  const itemAPreservado = await query(
    'SELECT empresa_id, venda_id, produto_id, quantidade FROM itens_venda WHERE id = $1',
    [Number(itemA.id)]
  );
  assert.equal(Number(itemAPreservado.rows[0].empresa_id), a.empresaId);
  assert.equal(Number(itemAPreservado.rows[0].venda_id), Number(vendaA.id), 'o corpo não pode mover o item para venda B');
  assert.equal(Number(itemAPreservado.rows[0].produto_id), Number(produtoA.id), 'produto de B não pode substituir produto de A');
  assert.equal(Number(itemAPreservado.rows[0].quantidade), 1);

  const itemPreservado = await query(
    'SELECT empresa_id, venda_id, produto_id, quantidade, preco_unitario, subtotal FROM itens_venda WHERE id = $1',
    [Number(itemB.id)]
  );
  assert.equal(itemPreservado.rows.length, 1, 'item de B continua existente');
  assert.equal(Number(itemPreservado.rows[0].empresa_id), b.empresaId);
  assert.equal(Number(itemPreservado.rows[0].venda_id), Number(vendaB.id));
  assert.equal(Number(itemPreservado.rows[0].produto_id), Number(produtoB.id));
  assert.equal(Number(itemPreservado.rows[0].quantidade), 1);
  assert.equal(Number(itemPreservado.rows[0].preco_unitario), 200);
  assert.equal(Number(itemPreservado.rows[0].subtotal), 200);

  const itemCountA = await query('SELECT COUNT(*)::int AS n FROM itens_venda WHERE empresa_id = $1 AND venda_id = $2', [a.empresaId, Number(vendaA.id)]);
  const itemEstrangeiroA = await query(
    'SELECT COUNT(*)::int AS n FROM itens_venda WHERE empresa_id = $1 AND venda_id = $2 AND produto_id = $3',
    [a.empresaId, Number(vendaA.id), Number(produtoB.id)]
  );
  const itemCountB = await query('SELECT COUNT(*)::int AS n FROM itens_venda WHERE empresa_id = $1 AND venda_id = $2', [b.empresaId, Number(vendaB.id)]);
  const totais = await query('SELECT id, empresa_id, total FROM vendas WHERE id = ANY($1::int[]) ORDER BY id', [[Number(vendaA.id), Number(vendaB.id)]]);
  assert.equal(Number(itemCountA.rows[0].n), 1, 'o item legítimo de A permanece no pedido');
  assert.equal(Number(itemEstrangeiroA.rows[0].n), 0, 'nenhum produto de B foi incluído no pedido de A');
  assert.equal(Number(itemCountB.rows[0].n), 1, 'item de B não foi alterado nem removido');
  assert.equal(totais.rows.length, 2);
  assert.equal(Number(totais.rows.find((x: any) => Number(x.id) === Number(vendaA.id)).total), 0);
  assert.equal(Number(totais.rows.find((x: any) => Number(x.id) === Number(vendaB.id)).total), 200);
  assert.notEqual(Number(produtoA.id), Number(produtoB.id));
});

test('compras/itens PostgreSQL: UPDATE não move item nem aceita insumo de outra empresa', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const s = getStore();
  const fornecedorA = await s.insert(RESOURCES.fornecedores, { empresa_id: a.empresaId, nome: unico('Fornecedor A'), ativo: true });
  const fornecedorB = await s.insert(RESOURCES.fornecedores, { empresa_id: b.empresaId, nome: unico('Fornecedor B'), ativo: true });
  const insumoA = await s.insert(RESOURCES.insumos, { empresa_id: a.empresaId, nome: unico('Insumo A'), unidade: 'kg', custo_medio: 10, ativo: true });
  const insumoB = await s.insert(RESOURCES.insumos, { empresa_id: b.empresaId, nome: unico('Insumo B'), unidade: 'kg', custo_medio: 20, ativo: true });
  const data = new Date().toISOString().slice(0, 10);
  const compraA = await s.insert(RESOURCES.compras, { empresa_id: a.empresaId, fornecedor_id: Number(fornecedorA.id), data, status: 'pendente', total: 10 });
  const compraB = await s.insert(RESOURCES.compras, { empresa_id: b.empresaId, fornecedor_id: Number(fornecedorB.id), data, status: 'pendente', total: 20 });
  const compraA2 = await s.insert(RESOURCES.compras, { empresa_id: a.empresaId, fornecedor_id: Number(fornecedorA.id), data, status: 'pendente', total: 15 });
  const itemA = await s.insert(RESOURCES.itens_compra, {
    empresa_id: a.empresaId, compra_id: Number(compraA.id), insumo_id: Number(insumoA.id),
    quantidade: 1, quantidade_recebida: 0, preco_unitario: 10,
  });

  const moveItemReq = reqDe({ compra_id: Number(compraA2.id), quantidade: 2 }, {
    params: { id: String(compraA.id), itemId: String(itemA.id) }, user: a.ator,
  });
  moveItemReq.path = '/api/compras/' + compraA.id + '/itens/' + itemA.id;
  await esperarErro(() => itens.updateItem(moveItemReq, resFake().res), 400);

  const moveCrossTenantReq = reqDe({ compra_id: Number(compraB.id), quantidade: 2 }, {
    params: { id: String(compraA.id), itemId: String(itemA.id) }, user: a.ator,
  });
  moveCrossTenantReq.path = '/api/compras/' + compraA.id + '/itens/' + itemA.id;
  await esperarErro(() => itens.updateItem(moveCrossTenantReq, resFake().res), 400);

  const insumoEstrangeiroReq = reqDe({ insumo_id: Number(insumoB.id), quantidade: 2 }, {
    params: { id: String(compraA.id), itemId: String(itemA.id) }, user: a.ator,
  });
  insumoEstrangeiroReq.path = '/api/compras/' + compraA.id + '/itens/' + itemA.id;
  await esperarErro(() => itens.updateItem(insumoEstrangeiroReq, resFake().res), 404);

  const preservado = await query(
    'SELECT empresa_id, compra_id, insumo_id, quantidade FROM itens_compra WHERE id = $1',
    [Number(itemA.id)]
  );
  assert.equal(Number(preservado.rows[0].empresa_id), a.empresaId);
  assert.equal(Number(preservado.rows[0].compra_id), Number(compraA.id), 'o corpo não pode mover o item para compra B');
  assert.equal(Number(preservado.rows[0].insumo_id), Number(insumoA.id), 'insumo de B não pode substituir insumo de A');
  assert.equal(Number(preservado.rows[0].quantidade), 1);
});

