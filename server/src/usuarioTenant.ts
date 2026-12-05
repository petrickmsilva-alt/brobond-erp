import { HttpError } from './errors';
import { getResource } from './resources';

export function administradorElegivelParaContinuidade(row: Record<string, any>, agora = Date.now()): boolean {
  if (row.perfil !== 'admin' || row.ativo === false || row.bloqueio_manual === true) return false;
  if (row.acesso_expira_em) {
    const expiraEm = new Date(String(row.acesso_expira_em)).getTime();
    if (!Number.isFinite(expiraEm) || expiraEm <= agora) return false;
  }
  if (row.bloqueado_ate) {
    const bloqueadoAte = new Date(String(row.bloqueado_ate)).getTime();
    if (!Number.isFinite(bloqueadoAte) || bloqueadoAte > agora) return false;
  }
  return true;
}

/**
 * Preserva as duas capacidades administrativas globais:
 * - leitura consolidada (pode_consolidar);
 * - escrita de grupo (empresa padrão 1, perfil admin).
 *
 * A decisão e a escrita compartilham a mesma transação e advisory lock para
 * impedir que operações concorrentes removam o último administrador utilizável.
 */
export async function exigirPreservarAdministradoresGlobais(
  store: any,
  before: Record<string, any>,
  patch: Record<string, unknown>,
  tx?: any,
): Promise<void> {
  const recurso = getResource('usuarios');
  if (!recurso) throw new HttpError(503, 'Não foi possível validar a continuidade da administração global.');

  if (store.kind === 'postgres') {
    if (!tx || typeof tx.query !== 'function') {
      throw new HttpError(503, 'A validação da continuidade administrativa exige uma transação PostgreSQL.');
    }
    await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [477223001]);
  }

  const atual = await store.findOneWhere(recurso, { id: Number(before.id) }, tx);
  if (!atual) throw new HttpError(404, 'Usuário não encontrado durante a validação de continuidade.');

  const agora = Date.now();
  const elegivel = (row: Record<string, any>) => administradorElegivelParaContinuidade(row, agora);
  const elegivelConsolidado = (row: Record<string, any>) => elegivel(row) && row.pode_consolidar === true;
  const elegivelRaiz = (row: Record<string, any>) => elegivel(row) && Number(row.empresa_id || 1) === 1;
  const depois = { ...atual, ...patch };
  const perdeConsolidado = elegivelConsolidado(atual) && !elegivelConsolidado(depois);
  const perdeRaiz = elegivelRaiz(atual) && !elegivelRaiz(depois);
  if (!perdeConsolidado && !perdeRaiz) return;

  const usuarios = getResource('usuarios')!;
  let totalEsperado = 0;
  const lidos: Record<string, any>[] = [];
  for (let page = 1; page <= 200; page += 1) {
    const lote = await store.list(
      usuarios,
      { page, pageSize: 1000, filter: { perfil: 'admin', ativo: true } },
      tx,
    );
    if (page === 1) {
      totalEsperado = Number(lote.total);
      if (!Number.isSafeInteger(totalEsperado) || totalEsperado < 0 || totalEsperado < lote.rows.length) {
        throw new HttpError(503, 'Não foi possível confirmar a lista de administradores globais. Tente novamente.');
      }
    } else if (Number(lote.total) !== totalEsperado) {
      throw new HttpError(503, 'A lista de administradores globais mudou durante a validação. Tente novamente.');
    }
    lidos.push(...lote.rows);
    if (lidos.length >= totalEsperado) break;
    if (!lote.rows.length) {
      throw new HttpError(503, 'Não foi possível validar todos os administradores globais. Tente novamente.');
    }
  }
  if (lidos.length < totalEsperado) {
    throw new HttpError(503, 'A validação excedeu o limite seguro de administradores globais. Tente novamente.');
  }

  const outros = lidos.filter((row) => Number(row.id) !== Number(atual.id) && elegivel(row));
  if (perdeConsolidado && !outros.some((row) => row.pode_consolidar === true)) {
    throw new HttpError(409, 'Não é possível remover, desativar ou bloquear o último administrador consolidado utilizável do ERP.');
  }
  if (perdeRaiz && !outros.some((row) => Number(row.empresa_id || 1) === 1)) {
    throw new HttpError(409, 'Não é possível remover, desativar ou bloquear o último administrador da empresa-raiz.');
  }
}

/** Compatibilidade com testes e chamadas que protegem apenas a leitura consolidada. */
export async function exigirPreservarUltimoAdminConsolidado(
  store: any,
  before: Record<string, any>,
  patch: Record<string, unknown>,
  tx?: any,
): Promise<void> {
  const recurso = getResource('usuarios');
  if (!recurso) throw new HttpError(503, 'Não foi possível validar a continuidade da administração global.');
  if (store.kind === 'postgres') {
    if (!tx || typeof tx.query !== 'function') throw new HttpError(503, 'A validação exige uma transação PostgreSQL.');
    await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [477223001]);
  }
  const atual = await store.findOneWhere(recurso, { id: Number(before.id) }, tx);
  if (!atual) throw new HttpError(404, 'Usuário não encontrado durante a validação de continuidade.');
  const agora = Date.now();
  const elegivel = (row: Record<string, any>) =>
    administradorElegivelParaContinuidade(row, agora) && row.pode_consolidar === true;
  const depois = { ...atual, ...patch };
  if (!elegivel(atual) || elegivel(depois)) return;
  const usuarios = getResource('usuarios')!;
  let totalEsperado = 0;
  const lidos: Record<string, any>[] = [];
  for (let page = 1; page <= 200; page += 1) {
    const lote = await store.list(usuarios, { page, pageSize: 1000, filter: { perfil: 'admin', ativo: true, pode_consolidar: true } }, tx);
    if (page === 1) {
      totalEsperado = Number(lote.total);
      if (!Number.isSafeInteger(totalEsperado) || totalEsperado < 0 || totalEsperado < lote.rows.length) {
        throw new HttpError(503, 'Não foi possível confirmar a lista de administradores consolidados. Tente novamente.');
      }
    } else if (Number(lote.total) !== totalEsperado) {
      throw new HttpError(503, 'A lista de administradores consolidados mudou durante a validação. Tente novamente.');
    }
    lidos.push(...lote.rows);
    if (lidos.length >= totalEsperado) break;
    if (!lote.rows.length) throw new HttpError(503, 'Não foi possível validar todos os administradores consolidados. Tente novamente.');
  }
  if (lidos.length < totalEsperado) throw new HttpError(503, 'A validação excedeu o limite seguro de administradores consolidados. Tente novamente.');
  if (!lidos.some((row) => Number(row.id) !== Number(atual.id) && elegivel(row))) {
    throw new HttpError(409, 'Não é possível remover, desativar ou bloquear o último administrador consolidado utilizável do ERP.');
  }
}
