import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { baixarLancamento } = await import('../src/financeiro');
const { criarAtor, esperarErro, garantirAdmin, reqDe, resFake } = await import('./_p1util');

await garantirAdmin();

test('financeiro: visão consolidada não permite baixar lançamento de outra empresa', async () => {
  const store = getStore();
  const empresaB = await store.insert(RESOURCES.empresas, {
    nome: `FINANCEIRO-CONSOLIDADO-${Date.now()}`,
    ativo: true,
  });
  const empresaBId = Number(empresaB.id);
  const gerenteA = await criarAtor(1, 'gerente');
  const gerenteAConsolidado: any = {
    ...gerenteA,
    empresas: [1, empresaBId],
    empresa_sessao: 1,
    consolidar: true,
    pode_consolidar: true,
  };
  const lancamentoB = await store.insert(RESOURCES.lancamentos_financeiros, {
    empresa_id: empresaBId,
    data: '2026-12-04',
    tipo: 'receita',
    descricao: 'Título pendente da Empresa B',
    valor: 100,
    valor_liquido: 100,
    taxa_pct: 0,
    status: 'pendente',
    conta_id: null,
  });

  await esperarErro(
    () => baixarLancamento(
      reqDe({ valor: 100, data: '2026-12-04', forma_pagamento: 'pix' }, {
        user: gerenteAConsolidado,
        params: { id: Number(lancamentoB.id) },
      }),
      resFake().res,
    ),
    404,
  );

  const intacto = await store.get(RESOURCES.lancamentos_financeiros, Number(lancamentoB.id));
  assert.equal(intacto?.status, 'pendente');
  assert.equal(Number(intacto?.valor), 100);
});
