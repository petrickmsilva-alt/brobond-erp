// ============================================================================
// SEGURANÇA MULTIEMPRESA — superfície global de relatórios agendados.
// Administrador local não pode consultar destinatários globais nem disparar
// relatórios/motor que percorrem dados de várias empresas.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
delete process.env.CRON_SECRET;
process.env.SCHEDULE_EMAILS = 'relatorios-grupo@example.test';
process.env.SCHEDULE_POSICAO_ESTOQUE = 'off';
process.env.SCHEDULE_VENDAS = 'off';
process.env.SCHEDULE_ALERTAS = 'off';

const { scheduledStatus, runScheduled } = await import('../src/scheduled');
const { cronWebhooks, autenticarCronWebhooksSecret } = await import('../src/gateway');
const { reconciliarWebhooksLegados } = await import('../src/webhookReconciliacao');
const { verificarAuditoriaHandler } = await import('../src/auth');
const { ADMIN, reqDe, chamar, esperarErro } = await import('./_p1util');

test('operações globais separam leitura consolidada de escrita da empresa-raiz', async () => {
  const adminLocal = { ...ADMIN, perfil: 'admin' as const, empresa_id: 2, empresas: [2] };
  const adminComPermissaoSemAtivacao = {
    ...adminLocal,
    pode_consolidar: true,
    consolidar: false,
  };
  const adminGlobal = {
    ...ADMIN,
    perfil: 'admin' as const,
    empresa_id: 1,
    empresas: [1, 2],
    pode_consolidar: true,
    consolidar: true,
  };
  const adminRaizEscrita = {
    ...ADMIN,
    perfil: 'admin' as const,
    empresa_id: 1,
    empresas: [1],
    pode_consolidar: false,
    consolidar: false,
  };

  // A rota de status expunha a lista global de destinatários a qualquer sessão.
  await esperarErro(
    () => chamar(scheduledStatus, reqDe({}, { user: adminLocal })),
    403,
    /consolidação.*ativação explícita/i
  );
  await esperarErro(
    () => chamar(scheduledStatus, reqDe({}, { user: adminComPermissaoSemAtivacao })),
    403,
    /consolidação.*ativação explícita/i
  );

  // A execução produz efeitos globais: consolidação de leitura não a autoriza.
  await esperarErro(
    () => chamar(runScheduled, reqDe({}, { user: adminLocal })),
    403,
    /empresa-raiz/i
  );
  await esperarErro(
    () => chamar(runScheduled, reqDe({}, { user: adminGlobal })),
    403,
    /sem modo de consolidação/i
  );

  // Retries de gateway e aplicação da reconciliação escrevem em vários tenants.
  await esperarErro(
    () => chamar(cronWebhooks, reqDe({}, { user: adminLocal })),
    403,
    /empresa-raiz/i
  );
  const retryRaiz = await chamar(cronWebhooks, reqDe({}, { user: adminRaizEscrita }));
  assert.equal(retryRaiz.ok, true, 'admin raiz autenticado pode processar retries sem reutilizar o Bearer como CRON_SECRET');

  // Bearer de sessão nunca é segredo de cron, mesmo quando CRON_SECRET existe.
  const cronSecretAnterior = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'segredo-cron-apenas-teste';
  try {
    const reqBearer = reqDe({}, { user: adminLocal }) as any;
    reqBearer.headers = { authorization: 'Bearer segredo-cron-apenas-teste' };
    let bearerNext: unknown;
    autenticarCronWebhooksSecret(reqBearer, {} as any, (arg?: any) => { bearerNext = arg; });
    assert.equal(bearerNext, 'route', 'Bearer de sessão não autentica a rota de cron');
    assert.notEqual(reqBearer.cronSecretAuthenticated, true);
    await esperarErro(
      () => chamar(cronWebhooks, reqBearer),
      403,
      /empresa-raiz/i
    );

    const reqCron = reqDe({}, { user: adminLocal }) as any;
    reqCron.headers = { 'x-cron-secret': 'segredo-cron-apenas-teste' };
    let cronNext = false;
    autenticarCronWebhooksSecret(reqCron, {} as any, () => { cronNext = true; });
    assert.equal(cronNext, true);
    assert.equal(reqCron.cronSecretAuthenticated, true, 'apenas o header dedicado autentica o cron');
  } finally {
    if (cronSecretAnterior === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = cronSecretAnterior;
  }
  await esperarErro(
    () => chamar(reconciliarWebhooksLegados, reqDe({ aplicar: true, confirmar: 'RECONCILIAR_WEBHOOKS' }, { user: adminGlobal })),
    403,
    /empresa-raiz/i
  );
  await esperarErro(
    () => chamar(reconciliarWebhooksLegados, reqDe({}, { user: adminLocal })),
    403,
    /consolidação explicitamente ativada/i
  );

  // A verificação da cadeia de auditoria também é global e não pode ser
  // executada por uma sessão administrativa restrita a uma empresa.
  await esperarErro(
    () => chamar(verificarAuditoriaHandler, reqDe({}, { user: adminLocal })),
    403,
    /verificação global.*consolidação/i
  );

  // Administrador de grupo autorizado mantém o acesso operacional.
  const status = await chamar(scheduledStatus, reqDe({}, { user: adminGlobal }));
  assert.ok(status.destinatarios.includes('relatorios-grupo@example.test'));

  await esperarErro(
    () => chamar(runScheduled, reqDe({}, { user: adminGlobal })),
    403,
    /sem modo de consolidação/i
  );
  const execucao = await chamar(runScheduled, reqDe({}, { user: adminRaizEscrita }));
  assert.equal(execucao.ok, true);
});
