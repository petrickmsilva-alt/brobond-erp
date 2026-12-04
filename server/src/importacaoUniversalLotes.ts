import { randomUUID } from 'node:crypto';
import { pool, query as queryDb } from './db';
import { enqueueAsyncJob, processOneAsyncJob, type AsyncJobHandler, type AsyncJobRow } from './asyncJobs';
import { executarImportacaoUniversalLote } from './importacaoUniversalExecutor';
import type { AuthUser } from './auth';

export type ReferenciaLinhaImportacao = { aba: string; linha: number };
export type PlanoLoteImportacao = {
  numeroLote: number;
  referencias: ReferenciaLinhaImportacao[];
};
export type LoteImportacaoRow = {
  id: string;
  sessao_id: string;
  empresa_id: number;
  usuario_id: number;
  async_job_id: string;
  numero_lote: number;
  referencias: ReferenciaLinhaImportacao[];
  total_linhas: number;
  estado: 'queued' | 'running' | 'succeeded' | 'failed' | 'dead_letter' | 'cancelled';
  resultado: unknown;
  erro: string | null;
  criado_em: Date | string;
  iniciado_em: Date | string | null;
  finalizado_em: Date | string | null;
  atualizado_em: Date | string;
};

function requirePool() {
  if (!pool) throw new Error('PostgreSQL obrigatório para lotes de importação universal.');
  return pool;
}

function normalizarTamanhoLote(value: number | undefined): number {
  return Math.max(1, Math.min(1_000, Math.trunc(value ?? 250)));
}

/** Cria um plano determinístico sem carregar dados de negócio nem alterar o ERP. */
export function planejarLotesImportacaoUniversal(
  abas: Array<{ nome: string; linhas: Array<{ linhaOrigem: number }> }>,
  tamanhoLote = 250,
): PlanoLoteImportacao[] {
  const tamanho = normalizarTamanhoLote(tamanhoLote);
  const referencias = abas.flatMap((aba) => aba.linhas.map((linha) => ({ aba: String(aba.nome), linha: Number(linha.linhaOrigem) })));
  const lotes: PlanoLoteImportacao[] = [];
  for (let inicio = 0; inicio < referencias.length; inicio += tamanho) {
    lotes.push({ numeroLote: lotes.length, referencias: referencias.slice(inicio, inicio + tamanho) });
  }
  return lotes;
}

/** Enfileira cada lote com uma chave estável; repetir a chamada não duplica trabalho. */
export async function criarLotesImportacaoUniversal(input: {
  sessaoId: string;
  empresaId: number;
  usuarioId: number;
  abas: Array<{ nome: string; linhas: Array<{ linhaOrigem: number }> }>;
  tamanhoLote?: number;
  maxAttempts?: number;
}): Promise<LoteImportacaoRow[]> {
  const db = requirePool();
  const planos = planejarLotesImportacaoUniversal(input.abas, input.tamanhoLote);
  const lotes: LoteImportacaoRow[] = [];
  for (const plano of planos) {
    const idempotencyKey = `${input.sessaoId}:lote:${plano.numeroLote}`;
    const job = await enqueueAsyncJob({
      empresaId: input.empresaId,
      usuarioId: input.usuarioId,
      tipo: 'importacao.universal.lote',
      idempotencyKey,
      maxAttempts: input.maxAttempts,
      payload: {
        sessaoId: input.sessaoId,
        numeroLote: plano.numeroLote,
        referencias: plano.referencias,
      },
    });
    const id = randomUUID();
    const result = await db.query<LoteImportacaoRow>(
      `INSERT INTO importacao_universal_lotes
        (id, sessao_id, empresa_id, usuario_id, async_job_id, numero_lote, referencias, total_linhas)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       ON CONFLICT (sessao_id, numero_lote) DO UPDATE SET atualizado_em = clock_timestamp()
       RETURNING *`,
      [id, input.sessaoId, input.empresaId, input.usuarioId, job.id, plano.numeroLote, JSON.stringify(plano.referencias), plano.referencias.length],
    );
    if (result.rows[0]) lotes.push(result.rows[0]);
  }
  return lotes;
}

export async function listarLotesImportacaoUniversal(sessaoId: string, empresaId: number): Promise<LoteImportacaoRow[]> {
  const result = await requirePool().query<LoteImportacaoRow>(
    `SELECT * FROM importacao_universal_lotes WHERE sessao_id = $1 AND empresa_id = $2 ORDER BY numero_lote`,
    [sessaoId, empresaId],
  );
  return result.rows;
}

export type ProcessadorLoteImportacao = (lote: LoteImportacaoRow, job: AsyncJobRow) => Promise<unknown>;

/** Processador oficial: usa o mesmo executor canônico, limitado ao checkpoint do lote. */
export function criarProcessadorCanonicoImportacaoUniversal(): ProcessadorLoteImportacao {
  return async (lote, job) => {
    const usuario = await queryDb<{
      id: number; nome: string; email: string; perfil: AuthUser['perfil']; empresa_id: number;
    }>(
      `SELECT id, nome, email, perfil, empresa_id FROM usuarios
         WHERE id = $1 AND ativo = true LIMIT 1`,
      [lote.usuario_id],
    );
    const row = usuario.rows[0];
    if (!row || Number(row.empresa_id) !== Number(lote.empresa_id)) {
      throw new Error('Usuário do lote não está ativo ou não pertence à empresa persistida.');
    }
    const actor: AuthUser = {
      id: Number(row.id), name: String(row.nome), email: String(row.email), perfil: row.perfil,
      empresa_id: Number(lote.empresa_id), empresas: [Number(lote.empresa_id)],
      empresa_sessao: Number(lote.empresa_id), pode_consolidar: false, consolidar: false,
    };
    const resultado = await executarImportacaoUniversalLote({
      sessaoId: String(lote.sessao_id), actor,
      referencias: Array.isArray(lote.referencias) ? lote.referencias : [],
    });
    const resumo = await resumoLotesImportacaoUniversal(String(lote.sessao_id), Number(lote.empresa_id));
    if (resumo.total > 0 && resumo.pendentes === 0 && resumo.falhos === 0) {
      await queryDb(
        `UPDATE importacao_universal_sessoes
            SET status = 'concluido', resultado = $3::jsonb,
                importacao_finalizada_em = COALESCE(importacao_finalizada_em, clock_timestamp()),
                versao = versao + 1, atualizado_em = clock_timestamp(), erro = NULL
          WHERE id = $1 AND empresa_id = $2 AND status = 'importando'`,
        [lote.sessao_id, lote.empresa_id, JSON.stringify({
          version: 1, sessionId: lote.sessao_id, status: 'concluido', lotes: resumo,
        })],
      );
    }
    return { ...((resultado as Record<string, unknown>) ?? {}), jobId: job.id, lotes: resumo };
  };
}

/**
 * Adapta um processador de domínio ao worker durável. O handler de domínio roda
 * fora da transação do claim; cada conclusão é um checkpoint independente.
 */
export function criarHandlerLoteImportacao(processador: ProcessadorLoteImportacao): AsyncJobHandler {
  return async (job) => {
    const db = requirePool();
    const sessaoId = String(job.payload.sessaoId ?? '');
    const numeroLote = Number(job.payload.numeroLote);
    const claimed = await db.query<LoteImportacaoRow>(
      `UPDATE importacao_universal_lotes
          SET estado = 'running', iniciado_em = COALESCE(iniciado_em, clock_timestamp()),
              atualizado_em = clock_timestamp(), erro = NULL
        WHERE sessao_id = $1 AND numero_lote = $2 AND async_job_id = $3
          AND estado IN ('queued', 'failed')
        RETURNING *`,
      [sessaoId, numeroLote, job.id],
    );
    if (!claimed.rows[0]) {
      const existente = await db.query<LoteImportacaoRow>(
        `SELECT * FROM importacao_universal_lotes WHERE sessao_id = $1 AND numero_lote = $2 AND async_job_id = $3`,
        [sessaoId, numeroLote, job.id],
      );
      if (existente.rows[0]?.estado === 'succeeded') return existente.rows[0].resultado;
      if (!existente.rows[0]) return { orphaned: true, sessionId: sessaoId, numeroLote };
      throw new Error('Lote de importação não está disponível para execução.');
    }
    const lote = claimed.rows[0];
    try {
      const resultado = await processador(lote, job);
      const completed = await db.query(
        `UPDATE importacao_universal_lotes
            SET estado = 'succeeded', resultado = $3::jsonb, erro = NULL,
                finalizado_em = clock_timestamp(), atualizado_em = clock_timestamp()
          WHERE id = $1 AND async_job_id = $2 AND estado = 'running'`,
        [lote.id, job.id, JSON.stringify(resultado === undefined ? null : resultado)],
      );
      if (completed.rowCount !== 1) throw new Error('Checkpoint de lote perdido antes da conclusão.');
      return resultado;
    } catch (error) {
      await db.query(
        `UPDATE importacao_universal_lotes
            SET estado = 'failed', erro = $2, finalizado_em = clock_timestamp(), atualizado_em = clock_timestamp()
          WHERE id = $1 AND async_job_id = $3 AND estado = 'running'`,
        [lote.id, error instanceof Error ? error.message.slice(0, 4000) : String(error).slice(0, 4000), job.id],
      );
      throw error;
    }
  };
}

// O poller do boot roda a cada 5 s. Sem single-flight, um lote demorado
// permitiria que cada tick reivindicasse outro job, criando concorrência sem
// limite por processo e pressionando CPU/memória/pool. A fila continua
// distribuída entre instâncias; cada processo mantém apenas um lote ativo.
let workerImportacaoUniversalAtivo = false;

export async function processarProximoLoteImportacaoUniversal(processador: ProcessadorLoteImportacao, options: { workerId?: string; leaseMs?: number } = {}): Promise<boolean> {
  if (workerImportacaoUniversalAtivo) return false;
  workerImportacaoUniversalAtivo = true;
  try {
    return await processOneAsyncJob(
      { 'importacao.universal.lote': criarHandlerLoteImportacao(processador) },
      { ...options, tipo: 'importacao.universal.lote' }
    );
  } finally {
    workerImportacaoUniversalAtivo = false;
  }
}

export async function resumoLotesImportacaoUniversal(sessaoId: string, empresaId: number) {
  const result = await requirePool().query<{ total: string; concluidos: string; falhos: string; pendentes: string }>(
    `SELECT count(*)::text AS total,
            count(*) FILTER (WHERE estado = 'succeeded')::text AS concluidos,
            count(*) FILTER (WHERE estado IN ('failed','dead_letter'))::text AS falhos,
            count(*) FILTER (WHERE estado IN ('queued','running'))::text AS pendentes
       FROM importacao_universal_lotes WHERE sessao_id = $1 AND empresa_id = $2`,
    [sessaoId, empresaId],
  );
  const row = result.rows[0];
  return { total: Number(row?.total ?? 0), concluidos: Number(row?.concluidos ?? 0), falhos: Number(row?.falhos ?? 0), pendentes: Number(row?.pendentes ?? 0) };
}
