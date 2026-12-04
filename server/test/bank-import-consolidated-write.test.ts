import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { importarCnab, registrarCnabParser } = await import('../src/cnab');
const { importarExtrato } = await import('../src/extrato');
const { criarAtor, esperarErro, garantirAdmin, reqDe, resFake } = await import('./_p1util');

await garantirAdmin();

test('financeiro: visão consolidada não permite importar arquivo para conta de outra empresa', async () => {
  const store = getStore();
  const empresaB = await store.insert(RESOURCES.empresas, {
    nome: `BANCO-CONSOLIDADO-${Date.now()}`,
    ativo: true,
  });
  const empresaBId = Number(empresaB.id);
  const contaB = await store.insert(RESOURCES.contas_financeiras, {
    empresa_id: empresaBId,
    nome: 'Conta bancária B',
    tipo: 'banco',
    ativo: true,
    saldo_inicial: 0,
  });
  const gerenteA = await criarAtor(1, 'gerente');
  const gerenteAConsolidado: any = {
    ...gerenteA,
    empresas: [1, empresaBId],
    empresa_sessao: 1,
    consolidar: true,
    pode_consolidar: true,
  };

  registrarCnabParser({
    id: 'test-consolidated-tenant',
    nome: 'Parser de regressão de tenant',
    detecta: (conteudo: string) => conteudo.startsWith('CNAB-CONSOLIDADO'),
    parseRetorno: () => [],
  });

  await esperarErro(
    () => importarCnab(
      reqDe({ conta_id: Number(contaB.id), conteudo: 'CNAB-CONSOLIDADO-TESTE' }, { user: gerenteAConsolidado }),
      resFake().res,
    ),
    404,
  );
  await esperarErro(
    () => importarExtrato(
      reqDe({ conta_id: Number(contaB.id), conteudo: 'data;valor;descricao\n2026-12-04;100;Crédito de teste' }, { user: gerenteAConsolidado }),
      resFake().res,
    ),
    404,
  );

  const extratos = await store.list(RESOURCES.fin_extrato_transacoes, {
    page: 1,
    pageSize: 50,
    filter: { empresa_id: 1, conta_id: Number(contaB.id) },
  });
  assert.equal(extratos.total, 0);
});
