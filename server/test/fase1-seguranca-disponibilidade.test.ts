// ============================================================================
// FASE 1 — REGRESSÃO DE SEGURANÇA E DISPONIBILIDADE
//
// Cobre os quatro pontos da Fase 1 que podem regredir silenciosamente:
//   1. POST /api/admin/webhooks/reconciliacao exige sessão (antes respondia 200
//      para anônimo, porque estava montada acima do requireAuth);
//   2. /api/health/live responde 200 sem banco (liveness usada pela Render) e
//      /api/health continua sendo o readiness estrito;
//   3. o rate limit público usa req.ip (trust proxy), nunca o header cru;
//   4. endpoints de fluxo com efeito financeiro exigem alçada de escrita.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));

async function reservarPorta(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const endereco = srv.address();
      const porta = typeof endereco === 'object' && endereco ? endereco.port : 0;
      srv.close(() => resolve(porta));
    });
  });
}

function subirServidor(porta: number): ChildProcess {
  return spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
    cwd: RAIZ,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: '',
      PORT: String(porta),
      ADMIN_PASSWORD: 'A!fixture-fase1-000000000000000000',
      JWT_SECRET: 'fixture-jwt-secret-fase1-0000000000000000',
      MFA_ENCRYPTION_KEY: 'fixture-mfa-fase1-0000000000000000000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function esperar(url: string, timeoutMs = 60_000): Promise<Response | null> {
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    try {
      const r = await fetch(url);
      if (r.status === 200) return r;
    } catch {
      /* ainda subindo */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

test('HTTP: reconciliação de webhooks exige sessão; liveness responde sem banco', async (t) => {
  const porta = await reservarPorta();
  const filho = subirServidor(porta);
  let log = '';
  filho.stdout?.on('data', (d) => { log += String(d); });
  filho.stderr?.on('data', (d) => { log += String(d); });
  t.after(() => { try { filho.kill('SIGKILL'); } catch { /* ignore */ } });

  const vivo = await esperar(`http://127.0.0.1:${porta}/api/health/live`);
  assert.ok(vivo, `servidor não ficou vivo a tempo. Log:\n${log.slice(-1200)}`);
  const corpoVivo = await vivo!.json() as { ok?: boolean };
  assert.equal(corpoVivo.ok, true, 'liveness deve reportar ok=true');

  // Readiness continua estrito: em modo memória (sem banco) o /api/health
  // informa o estado, mas não é usado como health check da plataforma.
  const health = await fetch(`http://127.0.0.1:${porta}/api/health`);
  assert.ok([200, 503].includes(health.status), `health inesperado: ${health.status}`);

  // O ponto do achado F3-23: antes, esta rota respondia 200 sem token.
  const dryRun = await fetch(`http://127.0.0.1:${porta}/api/admin/webhooks/reconciliacao`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(dryRun.status, 401, 'dry-run anônimo deve ser recusado pela sessão');

  const aplicar = await fetch(`http://127.0.0.1:${porta}/api/admin/webhooks/reconciliacao`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ aplicar: true, confirmar: 'RECONCILIAR_WEBHOOKS' }),
  });
  assert.equal(aplicar.status, 401, 'aplicar anônimo deve ser recusado pela sessão');

  // Estáticos (front) não podem receber 503 por causa do gate de banco.
  const raiz = await fetch(`http://127.0.0.1:${porta}/`);
  assert.notEqual(raiz.status, 503, 'front não pode ficar atrás do gate de prontidão');
});

test('unitário: ipDoRequisitante usa req.ip e ignora X-Forwarded-For cru', async () => {
  const { ipDoRequisitante } = await import('../src/security');
  const req = {
    ip: '203.0.113.10',
    headers: { 'x-forwarded-for': '198.51.100.66' },
    socket: { remoteAddress: '192.0.2.1' },
  } as unknown as Parameters<typeof ipDoRequisitante>[0];
  assert.equal(ipDoRequisitante(req), '203.0.113.10');
  const semIp = { headers: { 'x-forwarded-for': '198.51.100.66' }, socket: { remoteAddress: '192.0.2.1' } } as unknown as Parameters<typeof ipDoRequisitante>[0];
  assert.equal(ipDoRequisitante(semIp), '192.0.2.1', 'sem req.ip, cai no socket — nunca no header');
});

test('unitário: efeito financeiro exige alçada de escrita (operador é recusado)', async () => {
  const { checkFluxoEscrita } = await import('../src/services');
  const { getResource } = await import('../src/resources');
  const { HttpError } = await import('../src/errors');
  const comissao = getResource('affiliate_commissions')!;
  assert.throws(
    () => checkFluxoEscrita(comissao, { id: 7, perfil: 'operador' } as never, 'update'),
    (e: unknown) => e instanceof HttpError && e.status === 403
  );
  // Gerente (minPerfil do recurso) continua podendo executar o fluxo.
  assert.doesNotThrow(() => checkFluxoEscrita(comissao, { id: 8, perfil: 'gerente' } as never, 'update'));
});

test('unitário: reconciliação recusa ator ausente mesmo se a rota for chamada direto', async () => {
  const { reconciliarWebhooksLegados } = await import('../src/webhookReconciliacao');
  const { HttpError } = await import('../src/errors');
  await assert.rejects(
    () => reconciliarWebhooksLegados({ body: {} } as never, {} as never),
    (e: unknown) => e instanceof HttpError && e.status === 403
  );
});

test('unitário: transporte HTTP de e-mail é reconhecido como configuração válida', async () => {
  const anterior = { key: process.env.MAIL_HTTP_KEY, from: process.env.MAIL_HTTP_FROM };
  try {
    delete process.env.MAIL_HTTP_KEY;
    delete process.env.MAIL_HTTP_FROM;
    const mail = await import('../src/mail');
    assert.equal(mail.mailHttpConfigurado(), false);
    process.env.MAIL_HTTP_KEY = 'fixture-chave-http-000';
    process.env.MAIL_HTTP_FROM = 'ERP <nao-responda@example.test>';
    assert.equal(mail.mailHttpConfigurado(), true);
    assert.equal(mail.emailConfigurado(), true);
  } finally {
    if (anterior.key === undefined) delete process.env.MAIL_HTTP_KEY; else process.env.MAIL_HTTP_KEY = anterior.key;
    if (anterior.from === undefined) delete process.env.MAIL_HTTP_FROM; else process.env.MAIL_HTTP_FROM = anterior.from;
  }
});
