// ============================================================================
// GATEWAY — referências financeiras da cobrança não podem cruzar empresas.
// ============================================================================
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { criarAtor, esperarErro, garantirAdmin, reqDe, resFake } = await import('./_p1util');
const gateway = await import('../src/gateway');

await garantirAdmin();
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

test('gateway: visão consolidada não autoriza criar, cancelar, estornar ou reprocessar cobrança de outra empresa', async () => {
  const empresaB = await store.insert(RESOURCES.empresas, { nome: `GATEWAY-CONSOLIDADO-1796419460547`, ativo: true });
  const empresaBId = Number(empresaB.id);
  const gerenteA = await criarAtor(1, 'gerente');
  const gerenteAConsolidado: any = {
    ...gerenteA,
    empresas: [1, empresaBId],
    empresa_sessao: 1,
    consolidar: true,
    pode_consolidar: true,
  };

  const contaB = await store.insert(RESOURCES.contas_financeiras, {
    empresa_id: empresaBId, nome: 'Conta B', tipo: 'banco', ativo: true, saldo_inicial: 0,
  });
  const lancamentoB = await store.insert(RESOURCES.lancamentos_financeiros, {
    empresa_id: empresaBId, data: '2026-12-04', tipo: 'receita', descricao: 'Título B',
    valor: 100, status: 'pendente',
  });
  const vendaB = await store.insert(RESOURCES.vendas, {
    empresa_id: empresaBId, data: '2026-12-04', status: 'faturada', total: 100,
  });

  // As referências de criação também são comandos: nenhuma pode atravessar o tenant.
  await esperarErro(
    () => gateway.criarCobranca(reqDe({ provider: 'mock', metodo: 'pix', valor: 100, lancamento_id: Number(lancamentoB.id) }, { user: gerenteAConsolidado }), resFake().res),
    404,
  );
  await esperarErro(
    () => gateway.criarCobranca(reqDe({ provider: 'mock', metodo: 'pix', valor: 100, venda_id: Number(vendaB.id) }, { user: gerenteAConsolidado }), resFake().res),
    404,
  );
  await esperarErro(
    () => gateway.criarCobranca(reqDe({ provider: 'mock', metodo: 'pix', valor: 100, conta_id: Number(contaB.id) }, { user: gerenteAConsolidado }), resFake().res),
    404,
  );

  const pendente = await store.insert(gateway.R_GATEWAY_COBRANCAS, {
    empresa_id: empresaBId, provider: 'mock', metodo: 'pix', valor: 100, valor_liquido: 100,
    taxa_pct: 0, parcelas: 1, status: 'pendente', provider_ref: 'gateway-pendente-B',
    idempotency_key: `gateway-pendente-B-${Date.now()}`, criacao_operacao_estado: 'SUCCEEDED',
  });
  const paga = await store.insert(gateway.R_GATEWAY_COBRANCAS, {
    empresa_id: empresaBId, provider: 'mock', metodo: 'pix', valor: 100, valor_liquido: 100,
    taxa_pct: 0, parcelas: 1, status: 'paga', provider_ref: 'gateway-paga-B',
    idempotency_key: `gateway-paga-B-${Date.now()}`, criacao_operacao_estado: 'SUCCEEDED',
  });
  const evento = await store.insert(gateway.R_GATEWAY_WEBHOOK_EVENTS, {
    empresa_id: empresaBId, provider: 'mock', evento_id: `evento-B-${Date.now()}`,
    evento: 'payment.updated', payload: {}, assinatura_ok: true, status: 'erro', tentativas: 1,
    payload_hash: 'hash-evento-B',
  });

  await esperarErro(
    () => gateway.cancelarCobranca(reqDe({}, { user: gerenteAConsolidado, params: { id: Number(pendente.id) } }), resFake().res),
    404,
  );
  await esperarErro(
    () => gateway.estornarCobranca(reqDe({}, { user: gerenteAConsolidado, params: { id: Number(paga.id) } }), resFake().res),
    404,
  );
  await esperarErro(
    () => gateway.reprocessarEvento(reqDe({}, { user: gerenteAConsolidado, params: { id: Number(evento.id) } }), resFake().res),
    404,
  );

  assert.equal((await store.get(gateway.R_GATEWAY_COBRANCAS, Number(pendente.id)))?.status, 'pendente');
  assert.equal((await store.get(gateway.R_GATEWAY_COBRANCAS, Number(paga.id)))?.status, 'paga');
  assert.equal((await store.get(gateway.R_GATEWAY_WEBHOOK_EVENTS, Number(evento.id)))?.status, 'erro');
});
