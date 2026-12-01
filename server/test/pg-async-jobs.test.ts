import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const databaseUrl = process.env.DATABASE_URL;
const skip = databaseUrl ? false : 'requer DATABASE_URL (job testes-postgres do CI)';
type AsyncJobsModule = typeof import('../src/asyncJobs');
type Query = typeof import('../src/db')['query'];
type Pool = typeof import('../src/db')['pool'];
let query: Query;
let pool: Pool;
let jobs: AsyncJobsModule;
let empresa = 0;
const prefixo = `wave2-${Date.now()}-`;

if (databaseUrl) {
  process.env.NODE_ENV = 'test';
  const db = await import('../src/db');
  query = db.query;
  pool = db.pool;
  jobs = await import('../src/asyncJobs');
  await db.migrate();
  empresa = Number((await query('SELECT id FROM empresas ORDER BY id LIMIT 1')).rows[0]?.id);
  assert.ok(empresa, 'bootstrap deve criar uma empresa para o teste');
}

function chave(nome: string): string { return `${prefixo}${nome}`; }

test('jobs assíncronos: enqueue é idempotente por empresa, tipo e chave', { skip }, async () => {
  const primeiro = await jobs.enqueueAsyncJob({ empresaId: empresa, tipo: 'teste.idempotencia', idempotencyKey: chave('idem'), payload: { valor: 1 } });
  const segundo = await jobs.enqueueAsyncJob({ empresaId: empresa, tipo: 'teste.idempotencia', idempotencyKey: chave('idem'), payload: { valor: 2 } });
  assert.equal(segundo.id, primeiro.id);
  assert.deepEqual(segundo.payload, { valor: 1 });
  assert.equal(segundo.status, 'queued');
});

test('jobs assíncronos: claim concorrente tem um único vencedor e conclusão é fenced', { skip }, async () => {
  const criado = await jobs.enqueueAsyncJob({ empresaId: empresa, tipo: 'teste.concorrencia', idempotencyKey: chave('claim'), payload: { ok: true } });
  const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => jobs.claimAsyncJob({ workerId: `teste-worker-${i}`, leaseMs: 10_000 })));
  const vencedores = claims.filter((x) => x?.job.id === criado.id);
  assert.equal(vencedores.length, 1);
  const vencedor = vencedores[0]!;
  assert.equal(await jobs.completeAsyncJob(vencedor.lease, { concluido: true }), true);
  assert.equal((await jobs.getAsyncJob(criado.id))?.status, 'succeeded');
});

test('jobs assíncronos: lease expirado é retomado e token anterior não conclui', { skip }, async () => {
  const criado = await jobs.enqueueAsyncJob({ empresaId: empresa, tipo: 'teste.lease', idempotencyKey: chave('expiracao'), payload: {} });
  const antigo = await jobs.claimAsyncJob({ workerId: 'worker-antigo', leaseMs: 100 });
  assert.equal(antigo?.job.id, criado.id);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const novo = await jobs.claimAsyncJob({ workerId: 'worker-novo', leaseMs: 10_000 });
  assert.equal(novo?.job.id, criado.id);
  assert.notEqual(novo?.lease.lease_token, antigo?.lease.lease_token);
  await assert.rejects(jobs.completeAsyncJob(antigo!.lease), jobs.AsyncJobLeaseLostError);
  await jobs.completeAsyncJob(novo!.lease, { retomado: true });
  const final = await jobs.getAsyncJob(criado.id);
  assert.equal(final?.status, 'succeeded');
  assert.equal(final?.attempts, 2);
});

test('jobs assíncronos: retry respeita backoff e dead-letter no limite', { skip }, async () => {
  const criado = await jobs.enqueueAsyncJob({ empresaId: empresa, tipo: 'teste.retry', idempotencyKey: chave('retry'), payload: {}, maxAttempts: 2 });
  const primeiro = await jobs.claimAsyncJob({ workerId: 'worker-retry-a', leaseMs: 10_000 });
  assert.equal(primeiro?.job.id, criado.id);
  assert.equal(await jobs.failAsyncJob(primeiro!.lease, new Error('falha transitória'), { baseDelayMs: 60_000 }), 'queued');
  const bloqueadoPeloBackoff = await jobs.claimAsyncJob({ workerId: 'worker-retry-b', leaseMs: 10_000 });
  assert.equal(bloqueadoPeloBackoff, null);
  await query('UPDATE async_jobs SET disponivel_em = clock_timestamp() WHERE id = $1', [criado.id]);
  const segundo = await jobs.claimAsyncJob({ workerId: 'worker-retry-c', leaseMs: 10_000 });
  assert.equal(segundo?.job.id, criado.id);
  assert.equal(await jobs.failAsyncJob(segundo!.lease, 'falha definitiva após retry'), 'dead_letter');
  const final = await jobs.getAsyncJob(criado.id);
  assert.equal(final?.status, 'dead_letter');
  assert.equal(final?.attempts, 2);
  assert.match(String(final?.ultimo_erro), /falha definitiva/);
});

test('jobs assíncronos: worker executa handler, registra resultado e envia erro não retryable para failed', { skip }, async () => {
  const sucesso = await jobs.enqueueAsyncJob({ empresaId: empresa, tipo: 'teste.handler', idempotencyKey: chave('handler-ok'), payload: { n: 7 } });
  const processados = await jobs.processOneAsyncJob({
    'teste.handler': async (job) => ({ dobro: Number(job.payload.n) * 2 }),
  }, { workerId: 'worker-handler', leaseMs: 10_000 });
  assert.equal(processados, true);
  const concluido = await jobs.getAsyncJob(sucesso.id);
  assert.equal(concluido?.status, 'succeeded');
  assert.deepEqual(concluido?.resultado, { dobro: 14 });

  const desconhecido = await jobs.enqueueAsyncJob({ empresaId: empresa, tipo: 'teste.sem-handler', idempotencyKey: chave('handler-fail'), payload: {} });
  await jobs.processOneAsyncJob({}, { workerId: 'worker-handler-2', leaseMs: 10_000 });
  assert.equal((await jobs.getAsyncJob(desconhecido.id))?.status, 'failed');
});

after({ skip }, async () => {
  await query('DELETE FROM async_jobs WHERE idempotency_key LIKE $1', [`${prefixo}%`]);
  await pool?.end();
});
