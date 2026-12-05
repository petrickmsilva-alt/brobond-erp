// ============================================================================
// SALES TENANT ISOLATION — POSTGRESQL REAL
//
// Complementa os testes MemStore de PDV/propostas com provas no banco real:
//   • Empresa A não lê nem altera venda/caixa da Empresa B pelo PDV;
//   • Empresa A não lê, reescreve, aprova, converte ou consulta eventos da
//     proposta da Empresa B;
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
const propostas = await import('../../src/propostas');
const pdv = await import('../../src/pdv');
const { novoCliente, novoProduto, novoLocal, reqDe, resFake, esperarErro, chamar } = await import('../_p1util');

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
    canal_venda: 'pdv',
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

test('propostas PostgreSQL: A não lê, reescreve, aprova, converte ou consulta eventos da proposta de B', async () => {
  const a = await novoTenant();
  const b = await novoTenant();
  const clienteB = await novoCliente({ empresa_id: b.empresaId });
  const produtoB = await novoProduto({ empresa_id: b.empresaId, sku: unico('SKU-PROP-B'), preco_venda: 150 });
  const criada = await chamar(
    propostas.criarProposta,
    reqDe({
      cliente_id: Number(clienteB.id),
      valida_ate: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
      itens: [{ produto_id: Number(produtoB.id), quantidade: 2 }],
    }, { user: b.ator }),
    201
  );
  const propostaId = Number(criada.id);
  assert.ok(propostaId > 0);
  assert.equal(Number(criada.empresa_id), b.empresaId);

  await esperarErro(
    () => propostas.detalharProposta(reqDe({}, { params: { id: String(propostaId) }, user: a.ator }), resFake().res),
    404
  );
  await esperarErro(
    () => propostas.listarItens(reqDe({}, { params: { id: String(propostaId) }, user: a.ator }), resFake().res),
    404
  );
  await esperarErro(
    () => propostas.reescreverItens(reqDe({ itens: [{ produto_id: Number(produtoB.id), quantidade: 99 }] }, { params: { id: String(propostaId) }, user: a.ator }), resFake().res),
    404
  );
  await esperarErro(
    () => propostas.aprovarProposta(reqDe({}, { params: { id: String(propostaId) }, user: a.ator }), resFake().res),
    404
  );
  await esperarErro(
    () => propostas.converterProposta(reqDe({}, { params: { id: String(propostaId) }, user: a.ator }), resFake().res),
    404
  );
  await esperarErro(
    () => propostas.eventosProposta(reqDe({}, { params: { id: String(propostaId) }, user: a.ator }), resFake().res),
    404
  );

  const preservada = await query('SELECT empresa_id, status, total, venda_id FROM propostas WHERE id = $1', [propostaId]);
  assert.equal(preservada.rows.length, 1);
  assert.equal(Number(preservada.rows[0].empresa_id), b.empresaId);
  assert.equal(preservada.rows[0].status, 'rascunho');
  assert.equal(Number(preservada.rows[0].total), 300);
  assert.equal(preservada.rows[0].venda_id, null);

  const itens = await query('SELECT count(*)::int AS n, COALESCE(sum(quantidade), 0)::int AS quantidade FROM proposta_itens WHERE proposta_id = $1 AND empresa_id = $2', [propostaId, b.empresaId]);
  assert.equal(Number(itens.rows[0].n), 1);
  assert.equal(Number(itens.rows[0].quantidade), 2);

  const vendasA = await getStore().list(RESOURCES.vendas, { page: 1, pageSize: 20, filter: { empresa_id: a.empresaId } });
  assert.equal(vendasA.rows.length, 0, 'a tentativa de conversão cross-tenant não pode criar pedido na empresa A');
});
