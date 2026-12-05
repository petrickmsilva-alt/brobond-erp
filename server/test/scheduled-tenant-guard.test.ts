// ============================================================================
// SEGURANÇA MULTIEMPRESA — superfície global de relatórios agendados.
// Administrador local não pode consultar destinatários globais nem disparar
// relatórios/motor que percorrem dados de várias empresas.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
process.env.SCHEDULE_EMAILS = 'relatorios-grupo@example.test';
process.env.SCHEDULE_POSICAO_ESTOQUE = 'off';
process.env.SCHEDULE_VENDAS = 'off';
process.env.SCHEDULE_ALERTAS = 'off';

const { scheduledStatus, runScheduled } = await import('../src/scheduled');
const { cronWebhooks } = await import('../src/gateway');
const { reconciliarWebhooksLegados } = await import('../src/webhookReconciliacao');
const { verificarAuditoriaHandler } = await import('../src/auth');
const { ADMIN, reqDe, chamar, esperarErro } = await import('./_p1util');

test('relatórios globais exigem admin com consolidação explicitamente ativada', async () => {
  const adminLocal = { ...ADMIN, perfil: 'admin' as const, empresa_id: 1, empresas: [1] };
  const adminComPermissaoSemAtivacao = {
    ...adminLocal,
    pode_consolidar: true,
    consolidar: false,
  };
  const adminGlobal = {
    ...adminLocal,
    pode_consolidar: true,
    consolidar: true,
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

  // O disparo manual percorre todas as empresas; admin local não pode acioná-lo.
  await esperarErro(
    () => chamar(runScheduled, reqDe({}, { user: adminLocal })),
    403,
    /consolidação.*ativação explícita/i
  );

  // Retries de gateway e reconciliação de webhooks também percorrem eventos
  // globais; admin local não pode acioná-los.
  await esperarErro(
    () => chamar(cronWebhooks, reqDe({}, { user: adminLocal })),
    403,
    /processamento global.*consolidação/i
  );
  await esperarErro(
    () => chamar(reconciliarWebhooksLegados, reqDe({}, { user: adminLocal })),
    403,
    /reconciliação global.*consolidação/i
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

  const execucao = await chamar(runScheduled, reqDe({}, { user: adminGlobal }));
  assert.equal(execucao.ok, true);
});
