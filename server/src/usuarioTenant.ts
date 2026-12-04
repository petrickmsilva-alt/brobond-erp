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
  for (let page = 1; page <= 200; page += 1) {
    const lote = await store.list(recurso, { page, pageSize: 1000, ...(filtro ? { filter: filtro } : {}) }, tx);
    linhas.push(...lote.rows);
    if (lote.rows.length < 1000) break;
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
    const empresas = empresasDaConta(usuario, porUsuario.get(Number(usuario.id)) ?? []);
    return empresas.length === 1 && empresas[0] === Number(escopo.empresaId);
  });
}
