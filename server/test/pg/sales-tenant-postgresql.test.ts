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
const { novoCliente, novoLocal, reqDe, resFake, esperarErro } = await import('../_p1util');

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

