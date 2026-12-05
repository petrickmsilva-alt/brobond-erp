// ============================================================================
// SEGURANÇA MULTIEMPRESA — módulo 1. MEU NEGÓCIOS.
// Prova que vendas manuais e recálculos analíticos não atravessam a empresa
// ativa, mesmo quando o usuário tem concessão para outra empresa.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { createRecord, getStore } = await import('../src/services');
const {
  validarVendaManual,
  negociosVendaManual,
  negociosABC,
  negociosABCRecalcular,
  negociosMargensRecalcular,
  repoNegocios,
} = await import('../src/negocios');

function mockReq(user: any, body: any = {}, query: any = {}) {
  return { user, body, query, params: {}, headers: {} } as any;
}

function mockRes() {
  let payload: any;
  let status = 0;
  const res: any = {
    json(value: any) { payload = value; if (!status) status = 200; return res; },
    status(value: number) { status = value; return res; },
  };
  return { res, payload: () => payload, status: () => status };
}

async function chamar(handler: (req: any, res: any) => Promise<unknown>, req: any) {
  const out = mockRes();
  await handler(req, out.res);
  return { payload: out.payload(), status: out.status() };
}

test('venda manual não grava em empresa permitida diferente da ativa nem aceita produto de outro tenant', async () => {
  const adminA = {
    id: 8101,
    name: 'Admin A',
    email: 'admin-a-negocios@test.local',
    perfil: 'admin' as const,
    empresa_id: 1,
    empresa_sessao: 1,
    empresas: [1],
    pode_consolidar: true,
    consolidar: false,
  };
  const empresaB = await createRecord(RESOURCES.empresas, { nome: `NEGÓCIOS TENANT B ${Date.now()}` }, adminA);
  const empresaBId = Number(empresaB.id);
  adminA.empresas = [1, empresaBId];

  const adminB = {
    ...adminA,
    id: 8102,
    name: 'Admin B',
    email: 'admin-b-negocios@test.local',
    empresa_id: empresaBId,
    empresa_sessao: empresaBId,
    empresas: [empresaBId],
    pode_consolidar: false,
    consolidar: false,
  };

  const produtoA = await createRecord(
    RESOURCES.produtos,
    { sku: `NEG-A-${Date.now()}`, nome: 'Produto A', custo: 10, preco_venda: 30 },
    adminA
  );
  const produtoB = await createRecord(
    RESOURCES.produtos,
    { sku: `NEG-B-${Date.now()}`, nome: 'Produto B', custo: 20, preco_venda: 50 },
    adminB
  );

  const bodyBase = {
    canal: 'LOJA_FISICA',
    status: 'PAID',
    itens: [{ product_id: Number(produtoA.id), quantity: 1, unit_price_cents: 3000 }],
  };

  await assert.rejects(
    () => validarVendaManual({ ...bodyBase, empresa_id: empresaBId }, adminA as any),
    (error: any) => error?.status === 403 && /empresa ativa/i.test(error.message)
  );

  await assert.rejects(
    () => validarVendaManual({
      ...bodyBase,
      empresa_id: 1,
      itens: [{ product_id: Number(produtoB.id), quantity: 1, unit_price_cents: 5000 }],
    }, adminA as any),
    (error: any) => error?.status === 400 && /Produto\(s\) inexistente\(s\)/i.test(error.message)
  );

  const vendaA = await chamar(negociosVendaManual, mockReq(adminA, bodyBase));
  assert.equal(vendaA.status, 201);
  assert.equal(Number(vendaA.payload.venda.empresaId), 1);

  const vendaB = await chamar(negociosVendaManual, mockReq(adminB, {
    canal: 'LOJA_FISICA',
    status: 'PAID',
    empresa_id: empresaBId,
    itens: [{ product_id: Number(produtoB.id), quantity: 1, unit_price_cents: 5000 }],
  }));
  assert.equal(vendaB.status, 201);
  assert.equal(Number(vendaB.payload.venda.empresaId), empresaBId);
});

test('recalcular curva ABC de A preserva a classificação já calculada de B', async () => {
  const s = getStore();
  const adminA = {
    id: 8201, name: 'Admin A', email: 'abc-a@test.local', perfil: 'admin' as const,
    empresa_id: 1, empresa_sessao: 1, empresas: [1], pode_consolidar: false, consolidar: false,
  };
  const empresaB = await createRecord(RESOURCES.empresas, { nome: `ABC TENANT B ${Date.now()}` }, adminA);
  const empresaBId = Number(empresaB.id);
  const adminB = {
    ...adminA, id: 8202, email: 'abc-b@test.local',
    empresa_id: empresaBId, empresa_sessao: empresaBId, empresas: [empresaBId],
  };

  const produtoA = await createRecord(
    RESOURCES.produtos,
    { sku: `ABC-A-${Date.now()}`, nome: 'ABC Produto A', custo: 10, preco_venda: 30 },
    adminA
  );
  const produtoB = await createRecord(
    RESOURCES.produtos,
    { sku: `ABC-B-${Date.now()}`, nome: 'ABC Produto B', custo: 20, preco_venda: 50 },
    adminB
  );

  await chamar(negociosVendaManual, mockReq(adminA, {
    canal: 'LOJA_FISICA', status: 'PAID',
    itens: [{ product_id: Number(produtoA.id), quantity: 1, unit_price_cents: 3000 }],
  }));
  await chamar(negociosVendaManual, mockReq(adminB, {
    canal: 'LOJA_FISICA', status: 'PAID', empresa_id: empresaBId,
    itens: [{ product_id: Number(produtoB.id), quantity: 1, unit_price_cents: 5000 }],
  }));

  await chamar(negociosABCRecalcular, mockReq(adminB));
  const antesB = await chamar(negociosABC, mockReq(adminB));
  assert.ok(antesB.payload.linhas.some((linha: any) => Number(linha.produtoId) === Number(produtoB.id)));

  await chamar(negociosABCRecalcular, mockReq(adminA));
  const depoisB = await chamar(negociosABC, mockReq(adminB));
  assert.ok(
    depoisB.payload.linhas.some((linha: any) => Number(linha.produtoId) === Number(produtoB.id)),
    'recalcular A não pode apagar nem substituir a curva ABC de B'
  );
  const depoisA = await chamar(negociosABC, mockReq(adminA));
  assert.ok(depoisA.payload.linhas.some((linha: any) => Number(linha.produtoId) === Number(produtoA.id)));
});

test('recálculo manual de margens recebe exclusivamente a empresa ativa', async () => {
  const actor = {
    id: 8301, name: 'Gerente A', email: 'margem-a@test.local', perfil: 'gerente' as const,
    empresa_id: 1, empresa_sessao: 1, empresas: [1, 2], pode_consolidar: true, consolidar: false,
  };
  const repo = repoNegocios();
  const original = repo.recalcularMargens;
  const chamadas: Array<{ ids?: string[]; empresaId?: number }> = [];
  (repo as any).recalcularMargens = async (ids?: string[], empresaId?: number) => {
    chamadas.push({ ids, empresaId });
    return { atualizadas: 0 };
  };
  try {
    await chamar(negociosMargensRecalcular, mockReq(actor));
    assert.ok(chamadas.length >= 1);
    assert.equal(chamadas[chamadas.length - 1].empresaId, 1);
  } finally {
    (repo as any).recalcularMargens = original;
  }
});
