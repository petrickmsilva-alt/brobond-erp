import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { createItem } = await import('../src/itens');
const { criarAtor, esperarErro, garantirAdmin, reqDe, resFake } = await import('./_p1util');

await garantirAdmin();

test('pedidos: visão consolidada não permite incluir item em pedido de outra empresa', async () => {
  const store = getStore();
  const empresaB = await store.insert(RESOURCES.empresas, {
    nome: `PEDIDOS-CONSOLIDADO-${Date.now()}`,
    ativo: true,
  });
  const empresaBId = Number(empresaB.id);
  const clienteB = await store.insert(RESOURCES.clientes, {
    empresa_id: empresaBId,
    nome: 'Cliente da Empresa B',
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
  const produtoA = await store.insert(RESOURCES.produtos, {
    empresa_id: 1,
    sku: `ITEM-A-${Date.now()}`,
    nome: 'Produto válido da Empresa A',
    preco_venda: 100,
    custo: 20,
    peso_bruto_g: 500,
    ativo: true,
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
    () => createItem(
      reqDe({
        produto_id: Number(produtoA.id),
        quantidade: 1,
        preco_unitario: 100,
        desconto_pct: 0,
      }, { user: gerenteAConsolidado, params: { id: Number(vendaB.id) } }),
      resFake().res,
    ),
    404,
  );

  const itens = await store.list(RESOURCES.itens_venda, {
    page: 1,
    pageSize: 50,
    filter: { empresa_id: 1, venda_id: Number(vendaB.id) },
  });
  const vendaIntacta = await store.get(RESOURCES.vendas, Number(vendaB.id));
  assert.equal(itens.total, 0, 'nenhum item da Empresa A pode ser anexado ao pedido B');
  assert.equal(Number(vendaIntacta?.total), 0, 'o total do pedido B permanece inalterado');
});
