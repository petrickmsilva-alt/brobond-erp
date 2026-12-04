import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { packingCheck } = await import('../src/suprimentos');
const { criarAtor, esperarErro, garantirAdmin, reqDe, resFake } = await import('./_p1util');

await garantirAdmin();

test('packing check: visão consolidada não pode faturar pedido de outra empresa', async () => {
  const store = getStore();
  const empresaB = await store.insert(RESOURCES.empresas, {
    nome: `PACKING-CONSOLIDADO-${Date.now()}`,
    ativo: true,
  });
  const empresaBId = Number(empresaB.id);
  const clienteB = await store.insert(RESOURCES.clientes, {
    empresa_id: empresaBId,
    nome: 'Cliente Packing B',
    tipo: 'pf',
    ativo: true,
  });
  const vendaB = await store.insert(RESOURCES.vendas, {
    empresa_id: empresaBId,
    cliente_id: Number(clienteB.id),
    data: '2026-12-04',
    status: 'aberta',
    total: 0,
  });
  const gerenteA = await criarAtor(1, 'gerente');
  const gerenteAConsolidado: any = {
    ...gerenteA,
    empresas: [1, empresaBId],
    empresa_sessao: 1,
    consolidar: true,
    pode_consolidar: true,
  };

  await esperarErro(
    () => packingCheck(
      reqDe({ codigos: [] }, { user: gerenteAConsolidado, params: { id: Number(vendaB.id) } }),
      resFake().res,
    ),
    404,
  );

  const intacta = await store.get(RESOURCES.vendas, Number(vendaB.id));
  assert.equal(intacta?.status, 'aberta');
  assert.equal(Number(intacta?.total), 0);
});
