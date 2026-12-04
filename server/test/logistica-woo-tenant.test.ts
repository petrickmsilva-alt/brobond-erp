// ============================================================================
// LOGÍSTICA / WOOCOMMERCE — vínculo remessa → venda precisa respeitar tenant.
// ============================================================================
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const envAntes = { ...process.env };
const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { enfileirarRastreioLoja, publicarRastreioLoja } = await import('../../modules/logistics/integration/woocommerce');

const store = getStore();
let vendaA = 0;
let vendaB = 0;
let envioA = 0;
let envioComVendaB = 0;

before(async () => {
  process.env.WOOCOMMERCE_RETAIL_ENABLED = 'true';
  process.env.WOOCOMMERCE_RETAIL_URL = 'https://example.com';
  process.env.WOOCOMMERCE_RETAIL_CK = 'ck-test';
  process.env.WOOCOMMERCE_RETAIL_CS = 'cs-test';
  process.env.WOOCOMMERCE_RETAIL_EMPRESA_ID = '1';
  process.env.LOGISTICS_SYNC_DRY_RUN = 'true';

  const padrao = await store.get(RESOURCES.empresas, 1);
  if (!padrao) await store.insert(RESOURCES.empresas, { id: 1, nome: 'BROBOND PADRÃO' });
  const empresaB = await store.insert(RESOURCES.empresas, { nome: `LOGISTICA-B-${Date.now()}` });
  const empresaBId = Number(empresaB.id);

  const a = await store.insert(RESOURCES.vendas, {
    empresa_id: 1,
    status: 'faturada',
    data: '2026-12-04',
    pedido_externo_canal: 'WOOCOMMERCE_RETAIL',
    pedido_externo_id: '10001',
  });
  vendaA = Number(a.id);

  const b = await store.insert(RESOURCES.vendas, {
    empresa_id: empresaBId,
    status: 'faturada',
    data: '2026-12-04',
    pedido_externo_canal: 'WOOCOMMERCE_RETAIL',
    pedido_externo_id: '20002',
  });
  vendaB = Number(b.id);

  const ea = await store.insert(RESOURCES.envios, {
    empresa_id: 1,
    venda_id: vendaA,
    store_key: 'RETAIL',
    codigo_rastreamento: 'TRACK-A-10001',
    status: 'postado',
  });
  envioA = Number(ea.id);

  // Referência deliberadamente inconsistente: remessa de A ligada a venda de B.
  const eb = await store.insert(RESOURCES.envios, {
    empresa_id: 1,
    venda_id: vendaB,
    store_key: 'RETAIL',
    codigo_rastreamento: 'TRACK-B-20002',
    status: 'postado',
  });
  envioComVendaB = Number(eb.id);
});

after(() => {
  for (const [key, value] of Object.entries(envAntes)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const key of Object.keys(process.env)) {
    if (!(key in envAntes)) delete process.env[key];
  }
});

test('remessa de A ligada a venda de B não gera evento de publicação', async () => {
  assert.equal(await enfileirarRastreioLoja(1, envioComVendaB), null);
  assert.equal(await publicarRastreioLoja(1, envioComVendaB), 'ignorado');
});

test('remessa e venda da mesma empresa podem enfileirar e executar dry-run', async () => {
  const evento = await enfileirarRastreioLoja(1, envioA);
  assert.ok(evento);
  assert.equal(Number(evento.empresa_id), 1);
  assert.equal(await publicarRastreioLoja(1, envioA), 'enviado');
});
