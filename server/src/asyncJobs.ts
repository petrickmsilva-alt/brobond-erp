import { randomUUID } from 'node:crypto';
import { pool } from './db';

export const ASYNC_JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'dead_letter', 'cancelled'] as const;
export type AsyncJobStatus = (typeof ASYNC_JOB_STATUSES)[number];

export type AsyncJobRow = {
  id: string;
  empresa_id: number | null;
  usuario_id: number | null;
  tipo: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  status: AsyncJobStatus;
  attempts: number;
  max_attempts: number;
  prioridade: number;
  disponivel_em: Date | string;
  lease_owner: string | null;
  lease_token: string | null;
  lease_expires_at: Date | string | null;
  heartbeat_at: Date | string | null;
  ultimo_erro: string | null;
  resultado: unknown;
  criado_em: Date | string;
  iniciado_em: Date | string | null;
  finalizado_em: Date | string | null;
  atualizado_em: Date | string;
};

export type AsyncJobHandler = (job: AsyncJobRow) => Promise<unknown>;
export type AsyncJobHandlers = Readonly<Record<string, AsyncJobHandler>>;
export type AsyncJobLease = Pick<AsyncJobRow, 'id' | 'tipo' | 'lease_owner' | 'lease_token' | 'attempts'> & {
  leaseMs: number;
};

export class AsyncJobLeaseLostError extends Error {
  constructor() {
    super('Lease do job assíncrono perdido ou substituído.');
    this.name = 'AsyncJobLeaseLostError';
  }
}

const workerId = `worker:${randomUUID()}`;

function requirePool() {
  if (!pool) throw new Error('PostgreSQL obrigatório para jobs assíncronos duráveis.');
  return pool;
}

function assertPayload(payload: unknown): asserts payload is Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('O payload do job deve ser um objeto JSON.');
  }
}

function safeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`.slice(0, 4000);
  if (typeof error === 'string') return error.slice(0, 4000);
  try { return JSON.stringify(error).slice(0, 4000); } catch { return 'Erro não serializável no job.'; }
}

export function backoffMs(attempt: number, baseMs = 1_000, maxMs = 300_000): number {
  const safeAttempt = Math.max(1, Math.trunc(attempt));
  const base = Math.max(0, Math.trunc(baseMs));
  const max = Math.max(base, Math.trunc(maxMs));
  return Math.min(max, base * (2 ** Math.min(20, safeAttempt - 1)));
}

export async function enqueueAsyncJob(input: {
  tipo: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  empresaId?: number | null;
  usuarioId?: number | null;
  maxAttempts?: number;
  prioridade?: number;
  disponivelEm?: Date;
}): Promise<AsyncJobRow> {
  const db = requirePool();
  assertPayload(input.payload);
  if (!input.tipo.trim() || !input.idempotencyKey.trim()) throw new Error('Tipo e idempotencyKey são obrigatórios.');
  const maxAttempts = Math.max(1, Math.min(20, Math.trunc(input.maxAttempts ?? 8)));
  const prioridade = Math.max(-100, Math.min(100, Math.trunc(input.prioridade ?? 0)));
  const id = randomUUID();
  const inserted = await db.query<AsyncJobRow>(
    `INSERT INTO async_jobs
      (id, empresa_id, usuario_id, tipo, idempotency_key, payload, max_attempts, prioridade, disponivel_em)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, COALESCE($9, now()))
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [id, input.empresaId ?? null, input.usuarioId ?? null, input.tipo.trim(), input.idempotencyKey.trim(), JSON.stringify(input.payload), maxAttempts, prioridade, input.disponivelEm ?? null],
  );
  if (inserted.rows[0]) return inserted.rows[0];
  const existing = await db.query<AsyncJobRow>(
    `SELECT * FROM async_jobs
      WHERE COALESCE(empresa_id, 0) = COALESCE($1::integer, 0)
        AND tipo = $2 AND idempotency_key = $3`,
    [input.empresaId ?? null, input.tipo.trim(), input.idempotencyKey.trim()],
  );
  if (!existing.rows[0]) throw new Error('Job idempotente não pôde ser localizado após conflito.');
  return existing.rows[0];
}

/** Recolhe leases vencidos e reivindica atomicamente um único job disponível. */
export async function claimAsyncJob(options: { workerId?: string; leaseMs?: number; tipo?: string | string[] } = {}): Promise<{ job: AsyncJobRow; lease: AsyncJobLease } | null> {
  const db = requirePool();
  const owner = options.workerId?.trim() || workerId;
  const leaseMs = Math.max(100, Math.min(1_800_000, Math.trunc(options.leaseMs ?? 30_000)));
  const tipos = options.tipo ? (Array.isArray(options.tipo) ? options.tipo : [options.tipo]).map((tipo) => tipo.trim()).filter(Boolean) : null;
  const token = randomUUID();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE async_jobs
          SET status = CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'queued' END,
              lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
              heartbeat_at = NULL, disponivel_em = CASE WHEN attempts >= max_attempts THEN disponivel_em ELSE clock_timestamp() END,
              finalizado_em = CASE WHEN attempts >= max_attempts THEN clock_timestamp() ELSE finalizado_em END,
              atualizado_em = clock_timestamp()
        WHERE status = 'running' AND lease_expires_at <= clock_timestamp()`,
    );
    const result = await client.query<AsyncJobRow>(
      `WITH candidato AS (
         SELECT id FROM async_jobs
          WHERE status = 'queued' AND disponivel_em <= clock_timestamp()
            AND ($4::text[] IS NULL OR tipo = ANY($4::text[]))
          ORDER BY prioridade DESC, criado_em ASC, id ASC
          FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE async_jobs j
          SET status = 'running', attempts = j.attempts + 1,
              lease_owner = $1, lease_token = $2, lease_expires_at = clock_timestamp() + $3 * interval '1 millisecond',
              heartbeat_at = clock_timestamp(), iniciado_em = COALESCE(j.iniciado_em, clock_timestamp()),
              atualizado_em = clock_timestamp(), ultimo_erro = NULL
         FROM candidato c
        WHERE j.id = c.id
        RETURNING j.*`,
      [owner, token, leaseMs, tipos],
    );
    await client.query('COMMIT');
    const job = result.rows[0];
    if (!job) return null;
    return { job, lease: { id: job.id, tipo: job.tipo, lease_owner: owner, lease_token: token, attempts: job.attempts, leaseMs } };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function heartbeatAsyncJob(lease: AsyncJobLease): Promise<boolean> {
  const db = requirePool();
  const result = await db.query(
    `UPDATE async_jobs
        SET heartbeat_at = clock_timestamp(), lease_expires_at = clock_timestamp() + $4 * interval '1 millisecond', atualizado_em = clock_timestamp()
      WHERE id = $1 AND status = 'running' AND lease_owner = $2 AND lease_token = $3
        AND lease_expires_at > clock_timestamp()`,
    [lease.id, lease.lease_owner, lease.lease_token, lease.leaseMs],
  );
  return result.rowCount === 1;
}

export async function completeAsyncJob(lease: AsyncJobLease, resultado: unknown = null): Promise<boolean> {
  const db = requirePool();
  const result = await db.query(
    `UPDATE async_jobs
        SET status = 'succeeded', resultado = $4::jsonb, finalizado_em = clock_timestamp(),
            lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL, heartbeat_at = NULL, atualizado_em = clock_timestamp()
      WHERE id = $1 AND status = 'running' AND lease_owner = $2 AND lease_token = $3
        AND lease_expires_at > clock_timestamp()`,
    [lease.id, lease.lease_owner, lease.lease_token, resultado === undefined ? 'null' : JSON.stringify(resultado)],
  );
  if (result.rowCount !== 1) throw new AsyncJobLeaseLostError();
  return true;
}

export async function failAsyncJob(lease: AsyncJobLease, error: unknown, options: { retryable?: boolean; baseDelayMs?: number; maxDelayMs?: number } = {}): Promise<AsyncJobStatus> {
  const db = requirePool();
  const retryable = options.retryable !== false;
  const delay = backoffMs(lease.attempts, options.baseDelayMs, options.maxDelayMs);
  const result = await db.query<{ status: AsyncJobStatus }>(
    `UPDATE async_jobs
        SET status = CASE WHEN $5::boolean AND attempts < max_attempts THEN 'queued' ELSE CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'failed' END END,
            disponivel_em = CASE WHEN $5::boolean AND attempts < max_attempts THEN clock_timestamp() + $6 * interval '1 millisecond' ELSE disponivel_em END,
            ultimo_erro = $4, finalizado_em = CASE WHEN $5::boolean AND attempts < max_attempts THEN NULL ELSE clock_timestamp() END,
            lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL, heartbeat_at = NULL, atualizado_em = clock_timestamp()
      WHERE id = $1 AND status = 'running' AND lease_owner = $2 AND lease_token = $3
        AND lease_expires_at > clock_timestamp()
      RETURNING status`,
    [lease.id, lease.lease_owner, lease.lease_token, safeError(error), retryable, delay],
  );
  if (!result.rows[0]) throw new AsyncJobLeaseLostError();
  return result.rows[0].status;
}

export async function cancelAsyncJob(id: string): Promise<boolean> {
  const db = requirePool();
  const result = await db.query(
    `UPDATE async_jobs SET status = 'cancelled', finalizado_em = clock_timestamp(), atualizado_em = clock_timestamp()
      WHERE id = $1 AND status IN ('queued', 'failed')`,
    [id],
  );
  return result.rowCount === 1;
}

export async function getAsyncJob(id: string): Promise<AsyncJobRow | null> {
  const db = requirePool();
  const result = await db.query<AsyncJobRow>('SELECT * FROM async_jobs WHERE id = $1', [id]);
  return result.rows[0] ?? null;
}

export async function processOneAsyncJob(handlers: AsyncJobHandlers, options: { workerId?: string; leaseMs?: number; tipo?: string | string[] } = {}): Promise<boolean> {
  const claimed = await claimAsyncJob(options);
  if (!claimed) return false;
  const { job, lease } = claimed;
  let heartbeatLost = false;
  const intervalMs = Math.max(100, Math.floor(lease.leaseMs / 3));
  const timer = setInterval(() => { void heartbeatAsyncJob(lease).then((ok) => { if (!ok) heartbeatLost = true; }).catch(() => { heartbeatLost = true; }); }, intervalMs);
  timer.unref();
  try {
    const handler = handlers[job.tipo];
    if (!handler) {
      await failAsyncJob(lease, new Error(`Nenhum handler registrado para ${job.tipo}.`), { retryable: false });
      return true;
    }
    const result = await handler(job);
    if (heartbeatLost) throw new AsyncJobLeaseLostError();
    await completeAsyncJob(lease, result);
    return true;
  } catch (error) {
    if (!(error instanceof AsyncJobLeaseLostError)) await failAsyncJob(lease, error).catch(() => undefined);
    throw error;
  } finally {
    if (timer) clearInterval(timer);
  }
}

export async function processAsyncJobs(handlers: AsyncJobHandlers, options: { maxJobs?: number; workerId?: string; leaseMs?: number; tipo?: string | string[] } = {}): Promise<{ processados: number; vazios: boolean }> {
  const maxJobs = Math.max(1, Math.min(100, Math.trunc(options.maxJobs ?? 10)));
  let processados = 0;
  for (; processados < maxJobs; processados++) {
    try {
      const executou = await processOneAsyncJob(handlers, options);
      if (!executou) break;
    } catch {
      // O job já foi marcado para retry/dead-letter por processOneAsyncJob;
      // um erro de um item não impede o worker de drenar os próximos.
    }
  }
  return { processados, vazios: processados === 0 };
}
