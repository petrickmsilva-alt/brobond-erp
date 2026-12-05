import { HttpError } from './errors';
import { getResource } from './resources';

/**
 * Usuários são identidades globais, mas cada conta possui uma empresa-base e
 * concessões adicionais em usuario_empresas. Alterações de senha, MFA, perfil,
 * bloqueio e sessões afetam a identidade inteira. Um administrador local só
 * pode operar contas exclusivas da empresa ativa; contas compartilhadas exigem
 * administrador com consolidação explicitamente ativada apenas para leitura.
 */
async function listarVinculosUsuario(store: any, filtro?: Record<string, unknown>, tx?: any): Promise<any[]> {
  const recurso = getResource('usuario_empresas');
  if (!recurso) return [];
  const linhas: any[] = [];
  let totalEsperado = 0;
  for (let page = 1; page <= 200; page += 1) {
    const lote = await store.list(recurso, { page, pageSize: 1000, ...(filtro ? { filter: filtro } : {}) }, tx);
    if (page === 1) {
      const total = Number(lote.total);
      if (!Number.isSafeInteger(total) || total < 0 || total < lote.rows.length) {
        throw new HttpError(503, 'Não foi possível confirmar a leitura completa dos vínculos entre empresas. Tente novamente.');
      }
      totalEsperado = total;
    }
    linhas.push(...lote.rows);
    if (linhas.length >= totalEsperado) return linhas;
    if (!lote.rows.length) {
      throw new HttpError(503, 'Não foi possível validar todos os vínculos entre empresas. Tente novamente.');
    }
  }
  // Nunca tratar uma leitura truncada como conta exclusiva: isso poderia
  // expor identidades compartilhadas em listas, exportações ou certificações.
  if (linhas.length < totalEsperado) {
    throw new HttpError(503, 'A leitura dos vínculos entre empresas excedeu o limite seguro. Tente novamente.');
  }
  return linhas;
}

function empresasDaConta(row: Record<string, any>, vinculos: any[]): number[] {
  const ids = new Set<number>([Number(row.empresa_id) || 1]);
  for (const vinculo of vinculos) {
    const id = Number(vinculo.empresa_id);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids];
}

export async function exigirUsuarioNoEscopo(
  store: any,
  row: Record<string, any>,
  escopo: any,
  tx?: any,
  modo: 'leitura' | 'escrita' = 'leitura',
): Promise<void> {
  if (!escopo) return;
  const vinculos = await listarVinculosUsuario(store, { usuario_id: Number(row.id) }, tx);
  const empresas = empresasDaConta(row, vinculos);
  if (escopo.consolidado) {
    const permitidas = new Set<number>(Array.isArray(escopo.permitidas) ? escopo.permitidas.map(Number) : []);
    if (permitidas.size && !empresas.every((id) => permitidas.has(id))) {
      throw new HttpError(404, 'Usuário não encontrado no grupo autorizado.');
    }
    if (modo === 'escrita') {
      throw new HttpError(403, 'A visão consolidada é somente leitura. Alterações em identidades exigem uma autorização de escrita específica.');
    }
    return;
  }
  // O privilégio de consolidação é global, mesmo quando a conta tem apenas
  // uma empresa vinculada. Um administrador local não pode resetar MFA,
  // senha ou sessões de uma identidade capaz de administrar o grupo.
  if (row.pode_consolidar === true) {
    throw new HttpError(403, 'Conta com privilégio de consolidação exige autorização específica para gestão.');
  }
  if (!empresas.includes(Number(escopo.empresaId))) {
    throw new HttpError(404, 'Usuário não encontrado nesta empresa.');
  }
  if (empresas.length !== 1) {
    throw new HttpError(403, 'Conta compartilhada entre empresas: a gestão exige autorização de escrita de grupo.');
  }
}

export async function filtrarUsuariosNoEscopo(
  store: any,
  usuarios: Record<string, any>[],
  escopo: any,
  tx?: any,
): Promise<Record<string, any>[]> {
  if (!escopo) return usuarios;
  const vinculos = await listarVinculosUsuario(store, undefined, tx);
  const porUsuario = new Map<number, any[]>();
  for (const vinculo of vinculos) {
    const usuarioId = Number(vinculo.usuario_id);
    if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0) continue;
    const lista = porUsuario.get(usuarioId) ?? [];
    lista.push(vinculo);
    porUsuario.set(usuarioId, lista);
  }
  return usuarios.filter((usuario) => {
    const empresas = empresasDaConta(usuario, porUsuario.get(Number(usuario.id)) ?? []);
    if (escopo.consolidado) {
      const permitidas = new Set<number>(Array.isArray(escopo.permitidas) ? escopo.permitidas.map(Number) : []);
      return !permitidas.size || empresas.every((id) => permitidas.has(id));
    }
    if (usuario.pode_consolidar === true) return false;
    return empresas.length === 1 && empresas[0] === Number(escopo.empresaId);
  });
}

/**
 * Preserva a última identidade que pode administrar operações globais.
 * A decisão e a escrita precisam compartilhar a mesma transação: o advisory
 * lock serializa mudanças concorrentes de perfil, ativação, bloqueio e escopo.
 */
export async function exigirPreservarUltimoAdminConsolidado(
  store: any,
  before: Record<string, any>,
  patch: Record<string, unknown>,
  tx?: any,
): Promise<void> {
  const recurso = getResource('usuarios');
  if (!recurso) throw new HttpError(503, 'Não foi possível validar a continuidade da administração global.');

  // Toda alteração que possa afetar elegibilidade compartilha o mesmo lock.
  // O alvo é relido DEPOIS do lock: o snapshot recebido pode ter ficado obsoleto
  // enquanto outra transação concedia o privilégio de consolidação.
  if (store.kind === 'postgres') {
    if (!tx || typeof tx.query !== 'function') {
      throw new HttpError(503, 'A validação da continuidade administrativa exige uma transação PostgreSQL.');
    }
    await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [477223001]);
  }
  const atual = await store.findOneWhere(recurso, { id: Number(before.id) }, tx);
  if (!atual) throw new HttpError(404, 'Usuário não encontrado durante a validação de continuidade.');

  const elegivel = (row: Record<string, any>) => {
    if (row.perfil !== 'admin' || row.ativo === false || row.pode_consolidar !== true || row.bloqueio_manual === true) return false;
    if (row.acesso_expira_em) {
      const expiraEm = new Date(String(row.acesso_expira_em)).getTime();
      if (!Number.isFinite(expiraEm) || expiraEm <= Date.now()) return false;
    }
    if (!row.bloqueado_ate) return true;
    const bloqueadoAte = new Date(String(row.bloqueado_ate)).getTime();
    return Number.isFinite(bloqueadoAte) && bloqueadoAte <= Date.now();
  };
  const depois = { ...atual, ...patch };
  if (!elegivel(atual) || elegivel(depois)) return;

  let totalEsperado = 0;
  for (let page = 1; page <= 200; page += 1) {
    const lote = await store.list(
      recurso,
      { page, pageSize: 1000, filter: { perfil: 'admin', ativo: true, pode_consolidar: true } },
      tx,
    );
    if (page === 1) {
      totalEsperado = Number(lote.total);
      if (!Number.isSafeInteger(totalEsperado) || totalEsperado < 0 || totalEsperado < lote.rows.length) {
        throw new HttpError(503, 'Não foi possível confirmar a lista de administradores consolidados. Tente novamente.');
      }
    } else if (Number(lote.total) !== totalEsperado) {
      throw new HttpError(503, 'A lista de administradores consolidados mudou durante a validação. Tente novamente.');
    }
    const outroElegivel = lote.rows.some(
      (row: Record<string, any>) => Number(row.id) !== Number(atual.id) && elegivel(row),
    );
    if (outroElegivel) return;
    const lidos = (page - 1) * 1000 + lote.rows.length;
    if (lidos >= totalEsperado) break;
    if (!lote.rows.length) {
      throw new HttpError(503, 'Não foi possível validar todos os administradores consolidados. Tente novamente.');
    }
  }
  const lidos = Math.min(totalEsperado, 200_000);
  if (totalEsperado > lidos) {
    throw new HttpError(503, 'A validação excedeu o limite seguro de administradores consolidados. Tente novamente.');
  }
  throw new HttpError(409, 'Não é possível remover, desativar ou bloquear o último administrador consolidado ativo do ERP.');
}
