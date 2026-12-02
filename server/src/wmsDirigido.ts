import { randomUUID } from 'node:crypto';
import type { PoolClient, QueryResultRow } from 'pg';
import { query, withTransaction } from './db';
import { HttpError } from './errors';

export type WmsTipo = 'picking' | 'putaway';
export type WmsOndaStatus = 'planejada' | 'liberada' | 'em_execucao' | 'concluida' | 'cancelada';
export type WmsTarefaStatus = 'pendente' | 'atribuida' | 'em_execucao' | 'concluida' | 'cancelada';

export interface WmsTarefaInput {
  tipo: WmsTipo;
  produtoId: number;
  tamanhoId?: number | null;
  quantidade: number;
  origemLocalId?: number | null;
  destinoLocalId?: number | null;
  vendaId?: number | null;
  envioId?: number | null;
  idempotencyKey: string;
}

interface OndaRow extends QueryResultRow { id: string; empresa_id: number; status: WmsOndaStatus; }
interface TarefaRow extends QueryResultRow { id: string; onda_id: string; status: WmsTarefaStatus; quantidade: number; quantidade_processada: number; }

function inteiro(v: unknown, campo: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${campo} deve ser um inteiro positivo.`);
  return n;
}
function chave(v: unknown): string {
  const s = String(v ?? '').trim();
  if (!s || s.length > 200) throw new HttpError(400, 'idempotencyKey é obrigatório e deve ter até 200 caracteres.');
  return s;
}

async function validarLocais(tx: PoolClient, empresaId: number, tarefas: WmsTarefaInput[]): Promise<void> {
  const ids = [...new Set(tarefas.flatMap((t) => [t.origemLocalId, t.destinoLocalId].filter((v): v is number => Number.isInteger(v))))];
  if (!ids.length) return;
  const r = await tx.query<{ id: number; nivel_wms: string; ativo: boolean }>(
    `SELECT id, nivel_wms, ativo FROM locais WHERE empresa_id=$1 AND id=ANY($2::int[]) FOR KEY SHARE`, [empresaId, ids]);
  if (r.rows.length !== ids.length) throw new HttpError(409, 'Todo local WMS deve pertencer à empresa ativa.');
  const invalidos = r.rows.filter((l) => !l.ativo || l.nivel_wms !== 'endereco');
  if (invalidos.length) throw new HttpError(409, 'A operação exige locais WMS ativos no nível endereço.');
}

async function validarProdutos(tx: PoolClient, empresaId: number, tarefas: WmsTarefaInput[]): Promise<void> {
  const ids = [...new Set(tarefas.map((t) => inteiro(t.produtoId, 'produtoId')))]
  const r = await tx.query<{ id: number }>(
    `SELECT id FROM produtos WHERE empresa_id=$1 AND id=ANY($2::int[])`, [empresaId, ids]);
  if (r.rows.length !== ids.length) throw new HttpError(409, 'Todo produto da tarefa deve pertencer à empresa ativa.');
}

/** Cria uma onda e suas tarefas em uma única transação. Repetições retornam a onda existente. */
export async function criarOndaWms(input: {
  empresaId: number; usuarioId?: number | null; tipo: WmsTipo; nome: string; idempotencyKey: string; tarefas: WmsTarefaInput[];
}): Promise<{ id: string; status: WmsOndaStatus; tarefas: TarefaRow[]; idempotente: boolean }> {
  const empresaId = inteiro(input.empresaId, 'empresaId');
  const tipo = input.tipo;
  if (tipo !== 'picking' && tipo !== 'putaway') throw new HttpError(400, 'Tipo de onda WMS inválido.');
  const idKey = chave(input.idempotencyKey);
  if (!Array.isArray(input.tarefas) || input.tarefas.length === 0) throw new HttpError(400, 'A onda precisa de ao menos uma tarefa.');
  if (input.tarefas.some((t) => t.tipo !== tipo)) throw new HttpError(400, 'Todas as tarefas devem ter o mesmo tipo da onda.');

  return withTransaction(async (tx) => {
    const existente = await tx.query<OndaRow>(`SELECT id, empresa_id, status FROM wms_ondas WHERE empresa_id=$1 AND idempotency_key=$2 FOR UPDATE`, [empresaId, idKey]);
    if (existente.rows[0]) {
      const tarefas = await tx.query<TarefaRow>(`SELECT id, onda_id, status, quantidade, quantidade_processada FROM wms_tarefas WHERE empresa_id=$1 AND onda_id=$2 ORDER BY criado_em, id`, [empresaId, existente.rows[0].id]);
      return { ...existente.rows[0], tarefas: tarefas.rows, idempotente: true };
    }
    await validarProdutos(tx, empresaId, input.tarefas);
    await validarLocais(tx, empresaId, input.tarefas);
    const ondaId = randomUUID();
    await tx.query(`INSERT INTO wms_ondas (id, empresa_id, tipo, nome, idempotency_key, criado_por) VALUES ($1,$2,$3,$4,$5,$6)`, [ondaId, empresaId, tipo, String(input.nome || '').trim().slice(0, 200) || `Onda ${tipo}`, idKey, input.usuarioId ?? null]);
    for (const t of input.tarefas) {
      const quantidade = inteiro(t.quantidade, 'quantidade');
      await tx.query(`INSERT INTO wms_tarefas (id, empresa_id, onda_id, tipo, venda_id, envio_id, produto_id, tamanho_id, origem_local_id, destino_local_id, quantidade, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [randomUUID(), empresaId, ondaId, tipo, t.vendaId ?? null, t.envioId ?? null, inteiro(t.produtoId, 'produtoId'), t.tamanhoId ?? null, t.origemLocalId ?? null, t.destinoLocalId ?? null, quantidade, chave(t.idempotencyKey)]);
    }
    const tarefas = await tx.query<TarefaRow>(`SELECT id, onda_id, status, quantidade, quantidade_processada FROM wms_tarefas WHERE empresa_id=$1 AND onda_id=$2 ORDER BY criado_em, id`, [empresaId, ondaId]);
    return { id: ondaId, status: 'planejada', tarefas: tarefas.rows, idempotente: false };
  });
}

/** Reivindica uma única tarefa. SKIP LOCKED impede dois workers de receberem a mesma tarefa. */
export async function reivindicarTarefaWms(input: { empresaId: number; tipo?: WmsTipo; usuarioId: number }): Promise<TarefaRow | null> {
  const empresaId = inteiro(input.empresaId, 'empresaId');
  const usuarioId = inteiro(input.usuarioId, 'usuarioId');
  return withTransaction(async (tx) => {
    const r = await tx.query<TarefaRow>(`SELECT t.id, t.onda_id, t.status, t.quantidade, t.quantidade_processada FROM wms_tarefas t JOIN wms_ondas o ON o.id=t.onda_id AND o.empresa_id=t.empresa_id WHERE t.empresa_id=$1 AND t.status='pendente' AND o.status IN ('liberada','em_execucao') ${input.tipo ? 'AND t.tipo=$2' : ''} ORDER BY t.criado_em, t.id FOR UPDATE OF t SKIP LOCKED LIMIT 1`, input.tipo ? [empresaId, input.tipo] : [empresaId]);
    const tarefa = r.rows[0];
    if (!tarefa) return null;
    const atualizada = await tx.query<TarefaRow>(`UPDATE wms_tarefas SET status='em_execucao', atribuido_por=$2, iniciado_em=COALESCE(iniciado_em,clock_timestamp()), atualizado_em=clock_timestamp() WHERE id=$1 AND empresa_id=$3 AND status='pendente' RETURNING id, onda_id, status, quantidade, quantidade_processada`, [tarefa.id, usuarioId, empresaId]);
    await tx.query(`UPDATE wms_ondas SET status='em_execucao', atualizado_em=clock_timestamp() WHERE id=$1 AND empresa_id=$2 AND status='liberada'`, [tarefa.onda_id, empresaId]);
    return atualizada.rows[0] ?? null;
  });
}

/** Conclui somente a tarefa ainda atribuída ao worker; retries não podem regredir estado. */
export async function concluirTarefaWms(input: { empresaId: number; tarefaId: string; quantidade?: number }): Promise<TarefaRow> {
  const empresaId = inteiro(input.empresaId, 'empresaId');
  const quantidade = input.quantidade === undefined ? undefined : inteiro(input.quantidade, 'quantidade');
  return withTransaction(async (tx) => {
    const r = await tx.query<TarefaRow>(`UPDATE wms_tarefas SET quantidade_processada=quantidade, status='concluida', concluido_em=clock_timestamp(), atualizado_em=clock_timestamp() WHERE id=$1 AND empresa_id=$2 AND status='em_execucao' ${quantidade === undefined ? '' : 'AND quantidade=$3'} RETURNING id, onda_id, status, quantidade, quantidade_processada`, quantidade === undefined ? [input.tarefaId, empresaId] : [input.tarefaId, empresaId, quantidade]);
    if (!r.rows[0]) throw new HttpError(409, 'Tarefa não está em execução ou perdeu o fencing de concorrência.');
    const t = r.rows[0];
    await tx.query(`UPDATE wms_ondas o SET status='concluida', concluido_em=clock_timestamp(), atualizado_em=clock_timestamp() WHERE o.id=$1 AND o.empresa_id=$2 AND o.status IN ('liberada','em_execucao') AND NOT EXISTS (SELECT 1 FROM wms_tarefas x WHERE x.empresa_id=o.empresa_id AND x.onda_id=o.id AND x.status NOT IN ('concluida','cancelada'))`, [t.onda_id, empresaId]);
    return t;
  });
}

export async function liberarOndaWms(empresaId: number, ondaId: string): Promise<void> {
  const r = await query(`UPDATE wms_ondas SET status='liberada', liberado_em=COALESCE(liberado_em,clock_timestamp()), atualizado_em=clock_timestamp() WHERE id=$1 AND empresa_id=$2 AND status='planejada'`, [ondaId, inteiro(empresaId, 'empresaId')]);
  if (!r.rowCount) throw new HttpError(409, 'Onda inexistente ou não está planejada.');
}
