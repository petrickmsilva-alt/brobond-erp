import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

test('memória: recálculo ABC de uma empresa preserva a curva das demais', async () => {
  const { RESOURCES } = await import('../src/resources');
  const { createRecord } = await import('../src/services');
  const { negociosVendaManual, repoNegocios } = await import('../src/negocios');

  const sufixo = `tenant-memory-${process.pid}-${Date.now()}`;
  const root = { id: 1, name: 'Admin raiz', perfil: 'admin' as const, empresa_id: 1, empresa_sessao: 1, empresas: [1] };
  const empresaA = Number((await createRecord(RESOURCES.empresas, { nome: `Memória A ${sufixo}` }, root)).id);
  const empresaB = Number((await createRecord(RESOURCES.empresas, { nome: `Memória B ${sufixo}` }, root)).id);
  const atorA = { id: 1, name: 'Admin A', perfil: 'admin' as const, empresa_id: empresaA, empresa_sessao: empresaA, empresas: [empresaA] };
  const atorB = { id: 2, name: 'Admin B', perfil: 'admin' as const, empresa_id: empresaB, empresa_sessao: empresaB, empresas: [empresaB] };

  const produtoA = await createRecord(RESOURCES.produtos, {
    sku: `MEM-A-${sufixo}`, nome: 'Produto Memória A', custo: 5, preco_venda: 20,
  }, atorA);
  const produtoB = await createRecord(RESOURCES.produtos, {
    sku: `MEM-B-${sufixo}`, nome: 'Produto Memória B', custo: 7, preco_venda: 30,
  }, atorB);

  const registrarVenda = async (actor: typeof atorA | typeof atorB, productId: number, amount: number) => {
    let payload: any;
    const res: any = {
      json(value: unknown) { payload = value; return res; },
      status() { return res; },
      setHeader() { return res; },
    };
    await negociosVendaManual({
      user: actor,
      body: {
        canal: 'LOJA_FISICA',
        status: 'PAID',
        occurred_at: '2026-12-05',
        itens: [{ product_id: productId, quantity: 1, unit_price_cents: amount }],
      },
      query: {},
      params: {},
    } as any, res);
    return payload;
  };

  const vendaA = await registrarVenda(atorA, Number(produtoA.id), 2000);
  const vendaB = await registrarVenda(atorB, Number(produtoB.id), 3000);
  assert.equal(vendaA.venda.empresaId, empresaA);
  assert.equal(vendaB.venda.empresaId, empresaB);

  const repo = repoNegocios();
  const antesB = await repo.curvaABC(empresaB, null);
  assert.equal(antesB.length, 1, 'a Empresa B possui sua classificação ABC antes do recálculo A');

  await repo.recalcularCurvaABC(undefined, empresaA);

  const depoisB = await repo.curvaABC(empresaB, null);
  assert.equal(depoisB.length, 1, 'o recálculo da Empresa A não apaga a classificação B');
  assert.equal(depoisB[0].produtoId, Number(produtoB.id));
  assert.equal(depoisB[0].faturamentoCents, antesB[0].faturamentoCents);
  assert.equal(depoisB[0].classe, antesB[0].classe);
});
