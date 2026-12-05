// ============================================================================
// MULTIEMPRESA — concessões de acesso (tabela `usuario_empresas`).
//
// Separado de empresa.ts de propósito: aquele módulo é PURO (não toca banco),
// o que o torna trivial de testar e impossível de tornar circular. Aqui mora a
// única parte que precisa de I/O — descobrir a quais empresas um usuário tem
// acesso — com um cache curto para não pagar uma consulta por requisição.
// ============================================================================
import { EMPRESA_PADRAO } from './empresa';
import { getResource } from './resources';
import { getStore } from './services';
import type { Tx } from './store';

export { EMPRESA_PADRAO };

/**
 * Confirma se uma identidade pode participar de operações da empresa indicada.
 * Diferente da autorização para administrar a conta, aqui basta que a conta
 * tenha empresa padrão ou concessão explícita para o tenant ativo.
 */
export async function usuarioPertenceEmpresa(usuarioId: number, empresaId: number, tx?: Tx): Promise<boolean> {
  const s = getStore();
  const usuario = await s.findOneWhere(getResource('usuarios')!, { id: usuarioId }, tx);
  if (!usuario) return false;
  const empresaPadrao = Number(usuario.empresa_id) > 0 ? Number(usuario.empresa_id) : EMPRESA_PADRAO;
  if (empresaPadrao === Number(empresaId)) return true;
  const vinculos = getResource('usuario_empresas');
  if (!vinculos) return false;
  return Boolean(await s.findOneWhere(vinculos, { usuario_id: usuarioId, empresa_id: empresaId }, tx));
}

/** Janela do cache. Curta de propósito: revogar acesso tem efeito em ~30 s. */
const CACHE_MS = 30_000;

const cache = new Map<number, { at: number; empresas: number[] }>();

/** Esvazia o cache (ou só o de um usuário) — usado ao conceder/revogar. */
export function invalidarCacheEmpresas(usuarioId?: number): void {
  if (usuarioId === undefined) cache.clear();
  else cache.delete(usuarioId);
}

/**
 * Empresas que o usuário pode acessar. A empresa padrão dele SEMPRE entra na
 * lista, mesmo que a concessão explícita tenha sumido — caso contrário um erro
 * de dados tiraria a pessoa do próprio ERP.
 */
export async function empresasDoUsuario(usuarioId: number, empresaPadrao: number = EMPRESA_PADRAO): Promise<number[]> {
  const padrao = Number(empresaPadrao) > 0 ? Number(empresaPadrao) : EMPRESA_PADRAO;
  if (!Number.isInteger(usuarioId) || usuarioId <= 0) return [padrao];

  const hit = cache.get(usuarioId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.empresas;

  let empresas = [padrao];
  try {
    const r = getResource('usuario_empresas');
    if (r) {
      const { rows } = await getStore().list(r, { page: 1, pageSize: 500, filter: { usuario_id: usuarioId } });
      const ids = rows.map((row) => Number(row.empresa_id)).filter((n) => n > 0);
      empresas = [...new Set([padrao, ...ids])];
    }
  } catch {
    // Banco indisponível: o usuário continua restrito à própria empresa —
    // degradar para "vê tudo" seria exatamente o bug que esta camada evita.
    empresas = [padrao];
  }

  cache.set(usuarioId, { at: Date.now(), empresas });
  return empresas;
}

/**
 * Variante estrita para decisões administrativas sobre a conta de outro
 * usuário. Não usa cache e não degrada para a empresa padrão em caso de erro:
 * vínculos incompletos poderiam autorizar gestão indevida de uma conta
 * compartilhada entre tenants.
 */
export async function empresasDoUsuarioEstrito(
  usuarioId: number,
  empresaPadrao: number = EMPRESA_PADRAO
): Promise<number[]> {
  const padrao = Number(empresaPadrao) > 0 ? Number(empresaPadrao) : EMPRESA_PADRAO;
  if (!Number.isInteger(usuarioId) || usuarioId <= 0) return [padrao];
  const r = getResource('usuario_empresas');
  if (!r) throw new Error('Recurso de concessões de empresa indisponível.');
  const pageSize = 500;
  const ids = new Set<number>([padrao]);
  for (let page = 1; page <= 1000; page++) {
    const result = await getStore().list(r, { page, pageSize, filter: { usuario_id: usuarioId } });
    for (const row of result.rows) {
      const id = Number(row.empresa_id);
      if (Number.isInteger(id) && id > 0) ids.add(id);
    }
    if (page * pageSize >= result.total) return [...ids];
  }
  throw new Error('Não foi possível enumerar todos os vínculos de empresa do usuário.');
}

/**
 * Variante estrita para decisões administrativas sobre a conta de OUTRO
 * usuário. Diferente do resolver usado no login, não pode degradar para
 * [empresa padrão] se a consulta falhar: isso poderia ocultar vínculos
 * adicionais e autorizar um administrador local a gerir uma conta compartilhada.
 * Não usa cache e pagina até o conjunto completo.
 */
export async function empresasDoUsuarioEstrito(
  usuarioId: number,
  empresaPadrao: number = EMPRESA_PADRAO
): Promise<number[]> {
  const padrao = Number(empresaPadrao) > 0 ? Number(empresaPadrao) : EMPRESA_PADRAO;
  if (!Number.isInteger(usuarioId) || usuarioId <= 0) return [padrao];
  const r = getResource('usuario_empresas');
  if (!r) throw new Error('Recurso de concessões de empresa indisponível.');
  const pageSize = 500;
  const ids = new Set<number>([padrao]);
  for (let page = 1; page <= 1000; page++) {
    const result = await getStore().list(r, { page, pageSize, filter: { usuario_id: usuarioId } });
    for (const row of result.rows) {
      const id = Number(row.empresa_id);
      if (Number.isInteger(id) && id > 0) ids.add(id);
    }
    if (page * pageSize >= result.total) return [...ids];
  }
  throw new Error('Não foi possível enumerar todos os vínculos de empresa do usuário.');
}

// ============================================================================
// A06-14 — CARTEIRA DO USUÁRIO (representante)
//
// O vínculo cadastral `representantes.usuario_id` NÃO era um papel de acesso: o
// representante enxergava a empresa inteira. Aqui o vínculo é resolvido para um
// ESCOPO DE CARTEIRA — o representante só lê a própria carteira. Perfis de
// gestão (admin/gerente) nunca são restritos.
//
// Fail-closed: para perfil não-gestão, uma falha de banco NÃO vira "sem
// restrição" (isso seria exatamente o vazamento que o achado descreve) — a
// exceção sobe e a requisição falha em vez de abrir a empresa.
// ============================================================================

const carteiraCache = new Map<string, { at: number; representanteId: number | null }>();

/** Esvazia o cache de carteira (ou todos os escopos de um usuário) ao editar o vínculo. */
export function invalidarCacheCarteira(usuarioId?: number): void {
  if (usuarioId === undefined) {
    carteiraCache.clear();
    return;
  }
  const prefixo = String(usuarioId) + ':';
  for (const chave of carteiraCache.keys()) if (chave.startsWith(prefixo)) carteiraCache.delete(chave);
}

/**
 * Id do representante vinculado ao usuário NA EMPRESA ATIVA da sessão.
 * Devolve `null` para perfis de gestão ou quando não há vínculo — nunca inventa
 * uma carteira. A empresa vem da sessão autenticada, não da query/body.
 */
export async function carteiraDoUsuario(actor: {
  id: number;
  perfil?: string;
  empresas?: number[];
  empresa_id?: number;
  empresa_sessao?: number | null;
}): Promise<number | null> {
  if (actor.perfil === 'admin' || actor.perfil === 'gerente') return null;
  const usuarioId = Number(actor.id);
  if (!Number.isInteger(usuarioId) || usuarioId <= 0) return null;

  const permitidas = new Set((actor.empresas || []).map(Number));
  const empresaId = Number(actor.empresa_sessao) > 0
    ? Number(actor.empresa_sessao)
    : Number(actor.empresa_id) > 0
      ? Number(actor.empresa_id)
      : EMPRESA_PADRAO;
  if (!permitidas.has(empresaId)) return null;

  const chave = String(usuarioId) + ':' + String(empresaId);
  const hit = carteiraCache.get(chave);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.representanteId;

  const r = getResource('representantes');
  let representanteId: number | null = null;
  if (r) {
    const { rows } = await getStore().list(r, {
      page: 1,
      pageSize: 2,
      filter: { usuario_id: usuarioId, empresa_id: empresaId },
    });
    representanteId = rows.length === 1 ? Number(rows[0].id) : null;
  }
  carteiraCache.set(chave, { at: Date.now(), representanteId });
  return representanteId;
}
