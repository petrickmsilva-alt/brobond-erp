import { HttpError } from './errors';
import { getResource } from './resources';

/**
 * Usuários são identidades globais, mas cada conta possui uma empresa-base e
 * concessões adicionais em usuario_empresas. Alterações de senha, MFA, perfil,
 * bloqueio e sessões afetam a identidade inteira. Um administrador local só
 * pode operar contas exclusivas da empresa ativa; contas compartilhadas exigem
 * administrador com consolidação explicitamente ativada.
 */
async function listarVinculosUsuario(store: any, filtro?: Record<string, unknown>, tx?: any): Promise<any[]> {
  const recurso = getResource('usuario_empresas');
  if (!recurso) return [];
  const linhas: any[] = [];
  let totalEsperado = 0;
  for (let page = 1; page <= 200; page += 1) {
    const lote = await store.list(recurso, { page, pageSize: 1000, ...(filtro ? { filter: filtro } : {}) }, tx);
    if (page === 1) totalEsperado = Number(lote.total) || 0;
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
): Promise<void> {
  if (!escopo || escopo.consolidado) return;
  // O privilégio de consolidação é global, mesmo quando a conta tem apenas
  // uma empresa vinculada. Um administrador local não pode resetar MFA,
  // senha ou sessões de uma identidade capaz de administrar o grupo.
  if (row.pode_consolidar === true) {
    throw new HttpError(403, 'Conta com privilégio de consolidação exige administrador consolidado para gestão.');
  }
  const vinculos = await listarVinculosUsuario(store, { usuario_id: Number(row.id) }, tx);
  const empresas = empresasDaConta(row, vinculos);
  if (!empresas.includes(Number(escopo.empresaId))) {
    throw new HttpError(404, 'Usuário não encontrado nesta empresa.');
  }
  if (empresas.length !== 1) {
    throw new HttpError(403, 'Conta compartilhada entre empresas: a gestão global exige administrador com consolidação explícita.');
  }
}

export async function filtrarUsuariosNoEscopo(
  store: any,
  usuarios: Record<string, any>[],
  escopo: any,
  tx?: any,
): Promise<Record<string, any>[]> {
  if (!escopo || escopo.consolidado) return usuarios;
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
    if (usuario.pode_consolidar === true) return false;
    const empresas = empresasDaConta(usuario, porUsuario.get(Number(usuario.id)) ?? []);
    return empresas.length === 1 && empresas[0] === Number(escopo.empresaId);
  });
}
