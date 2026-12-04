// ============================================================================
// GATEWAY — referências financeiras da cobrança não podem cruzar empresas.
// ============================================================================
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const gateway = await import('../src/gateway');

const store = getStore();

test('estorno de cobrança recusa título, conta ou venda pertencentes a outro tenant', async () => {
  const padrao = await store.get(RESOURCES.empresas, 1);
  if (!padrao) await store.insert(RESOURCES.empresas, { id: 1, nome: 'BROBOND PADRÃO' });
  const empresaB = await store.insert(RESOURCES.empresas, { nome: `GATEWAY-B-${Date.now()}` });
  const empresaBId = Number(empresaB.id);
  const contaA = await store.insert(RESOURCES.contas_financeiras, {
    empresa_id: 1,
    nome: 'Conta gateway A',
    tipo: 'banco',
    ativo: true,
    saldo_inicial: 0,
  });
  const lancA = await store.insert(RESOURCES.lancamentos_financeiros, {
    empresa_id: 1,
    data: '2026-12-04',
    tipo: 'receita',
    descricao: 'Título A',
    valor: 100,
    status: 'confirmado',
    conta_id: Number(contaA.id),
  });
  const lancB = await store.insert(RESOURCES.lancamentos_financeiros, {
    empresa_id: empresaBId,
    data: '2026-12-04',
    tipo: 'receita',
    descricao: 'Título B',
    valor: 100,
    status: 'confirmado',
  });
  const vendaA = await store.insert(RESOURCES.vendas, {
    empresa_id: 1,
    data: '2026-12-04',
    status: 'faturada',
    total: 100,
  });

  const base = {
    id: 900001,
    empresa_id: empresaBId,
    provider: 'mock',
    provider_ref: 'cross-tenant-gateway',
    valor: 100,
  } as any;
  const actor = { id: null, name: 'gateway-tenant-test' };

  await assert.rejects(
    () => store.transaction((tx) => gateway.reverterFinanceiroDaCobranca({
      ...base,
      lancamento_id: Number(lancA.id),
      venda_id: null,
      conta_id: null,
    }, 100, actor, tx)),
    (e: any) => e?.status === 409,
  );

  await assert.rejects(
    () => store.transaction((tx) => gateway.reverterFinanceiroDaCobranca({
      ...base,
      lancamento_id: Number(lancB.id),
      venda_id: null,
      conta_id: Number(contaA.id),
    }, 100, actor, tx)),
    (e: any) => e?.status === 409,
  );

  await assert.rejects(
    () => store.transaction((tx) => gateway.reverterFinanceiroDaCobranca({
      ...base,
      lancamento_id: null,
      venda_id: Number(vendaA.id),
      conta_id: null,
    }, 100, actor, tx)),
    (e: any) => e?.status === 409,
  );

  const estornos = await store.list(RESOURCES.lancamentos_financeiros, {
    page: 1,
    pageSize: 100,
    filter: { referencia_tipo: 'estorno', empresa_id: empresaBId },
  });
  assert.equal(estornos.rows.length, 0, 'nenhum estorno parcial foi criado em B');
  assert.equal((await store.get(RESOURCES.lancamentos_financeiros, Number(lancA.id)))?.status, 'confirmado');
  assert.equal((await store.get(RESOURCES.lancamentos_financeiros, Number(lancB.id)))?.status, 'confirmado');
});
