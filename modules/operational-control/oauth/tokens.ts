// ============================================================================
// OAUTH 2.1 › TOKENS
//
// Access token = JWT RS256, curto (15 min por padrão), com `iss`, `sub`,
// `aud`, `client_id`, `scope`, `iat`, `exp` e `jti`. O `jti` é gravado em
// `oauth_tokens` para permitir REVOGAÇÃO: a assinatura prova a origem; a
// tabela prova que o token não foi revogado.
//
// Refresh token é OPACO (não é JWT) e só o HASH é guardado — o valor em claro
// existe apenas na resposta ao cliente. Rotação: usar o refresh invalida o
// anterior (o novo aponta para o antigo via `parent_jti`).
//
// NUNCA registramos token em log; a resposta é o único lugar onde ele aparece.
// ============================================================================
import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'node:crypto';
import { getStore } from '../../../server/src/services';
import { withTransaction } from '../../../server/src/db';
import { R_OAUTH_TOKENS } from '../infrastructure/resources';
import { RESOURCES } from '../../../server/src/resources';
import { usuarioPertenceEmpresa } from '../../../server/src/empresasAcesso';
import { obterChaves } from './keys';
import { OperationalError } from '../domain/errors';
import { normalizarEscopos } from '../domain/scopes';
import type { Row, Tx } from '../../../server/src/store';

export const TTL_ACCESS_S = Number(process.env.OAUTH_ACCESS_TTL_SECONDS ?? 900);
export const TTL_REFRESH_S = Number(process.env.OAUTH_REFRESH_TTL_SECONDS ?? 30 * 24 * 3600);

/** Issuer do Authorization Server (referência; a URL efetiva é validada no deploy). */
export function issuer(): string {
  return String(process.env.OAUTH_ISSUER ?? 'https://auth.brobond.com.br').replace(/\/+$/, '');
}

/** Audience do Resource Server (o endpoint MCP). */
export function audience(): string {
  return String(process.env.OAUTH_RESOURCE ?? 'https://mcp.brobond.com.br/mcp').replace(/\/+$/, '');
}

export type ClaimsToken = {
  iss: string;
  sub: string;
  aud: string;
  client_id: string;
  scope: string;
  iat: number;
  exp: number;
  jti: string;
  /** Empresa do consentimento — recorta o acesso do token. */
  emp: number;
  /** Versão de credenciais da conta no momento da emissão. */
  ver: number;
};

function novoJti(): string {
  return randomBytes(16).toString('hex');
}

function hashRefresh(valor: string): string {
  return createHash('sha256').update(valor).digest('hex');
}

/** Emite o access token e registra o `jti` (revogável). */
export async function emitirAccessToken(dados: {
  usuarioId: number;
  empresaId: number;
  clientId: string;
  scopes: readonly string[];
  parentJti?: string;
}, tx?: Tx): Promise<{ token: string; expires_in: number; jti: string; scope: string }> {
  const store = getStore();
  const usuario = await store.findOneWhere(RESOURCES.usuarios, { id: dados.usuarioId }, tx);
  if (!usuarioOAuthElegivel(usuario)) throw new OperationalError('NAO_AUTENTICADO', 'Conta sem autorização para emitir credenciais OAuth.');
  if (!(await usuarioPertenceEmpresa(dados.usuarioId, Number(dados.empresaId), tx))) throw new OperationalError('SEM_PERMISSAO', 'Usuário sem acesso à empresa do consentimento OAuth.');
  const chaves = await obterChaves();
  const scope = normalizarEscopos(dados.scopes).join(' ');
  const agora = Math.floor(Date.now() / 1000);
  const jti = novoJti();
  const claims: ClaimsToken = {
    iss: issuer(),
    sub: `user:${dados.usuarioId}`,
    aud: audience(),
    client_id: dados.clientId,
    scope,
    iat: agora,
    exp: agora + TTL_ACCESS_S,
    jti,
    emp: dados.empresaId,
    ver: Number(usuario.token_versao || 0),
  };
  const token = jwt.sign(claims as unknown as Record<string, unknown>, chaves.privateKey, {
    algorithm: 'RS256',
    keyid: chaves.kid,
  });
  await getStore().insert(R_OAUTH_TOKENS, {
    jti,
    client_id: dados.clientId,
    usuario_id: dados.usuarioId,
    empresa_id: dados.empresaId,
    scope,
    tipo: 'access',
    parent_jti: dados.parentJti ?? null,
    expires_at: new Date((agora + TTL_ACCESS_S) * 1000).toISOString(),
  }, tx);
  return { token, expires_in: TTL_ACCESS_S, jti, scope };
}

/** Emite o refresh token OPACO (guarda só o hash). */
export async function emitirRefreshToken(dados: {
  usuarioId: number;
  empresaId: number;
  clientId: string;
  scopes: readonly string[];
  parentJti?: string;
}, tx?: Tx): Promise<{ token: string; expires_in: number }> {
  const usuario = await getStore().findOneWhere(RESOURCES.usuarios, { id: dados.usuarioId }, tx);
  if (!usuarioOAuthElegivel(usuario)) throw new OperationalError('NAO_AUTENTICADO', 'Conta sem autorização para emitir credenciais OAuth.');
  if (!(await usuarioPertenceEmpresa(dados.usuarioId, Number(dados.empresaId), tx))) throw new OperationalError('SEM_PERMISSAO', 'Usuário sem acesso à empresa do consentimento OAuth.');
  const valor = randomBytes(32).toString('base64url');
  await getStore().insert(R_OAUTH_TOKENS, {
    jti: novoJti(),
    client_id: dados.clientId,
    usuario_id: dados.usuarioId,
    empresa_id: dados.empresaId,
    scope: normalizarEscopos(dados.scopes).join(' '),
    tipo: 'refresh',
    parent_jti: dados.parentJti ?? null,
    refresh_hash: hashRefresh(valor),
    expires_at: new Date(Date.now() + TTL_REFRESH_S * 1000).toISOString(),
  }, tx);
  return { token: valor, expires_in: TTL_REFRESH_S };
}

/** Estado da conta é autoridade para todos os consumidores OAuth (Control Plane e MCP). */
function usuarioOAuthElegivel(usuario: Row | null): usuario is Row {
  if (!usuario || usuario.ativo === false || usuario.trocar_senha === true) return false;
  if (!usuario.senha_hash || usuario.bloqueio_manual === true) return false;
  if (usuario.bloqueado_ate) {
    const bloqueadoAte = new Date(String(usuario.bloqueado_ate)).getTime();
    if (!Number.isFinite(bloqueadoAte) || bloqueadoAte > Date.now()) return false;
  }
  if (usuario.acesso_expira_em) {
    const acessoExpiraEm = new Date(String(usuario.acesso_expira_em)).getTime();
    if (!Number.isFinite(acessoExpiraEm) || acessoExpiraEm <= Date.now()) return false;
  }
  return true;
}

export type ValidacaoToken = {
  ok: boolean;
  claims?: ClaimsToken;
  motivo?: 'assinatura' | 'expirado' | 'issuer' | 'audience' | 'revogado';
};

/** Valida assinatura, issuer, audience, expiração e revogação. */
export async function validarAccessToken(token: string): Promise<ValidacaoToken> {
  const chaves = await obterChaves();
  let claims: ClaimsToken;
  try {
    claims = jwt.verify(token, chaves.publicKey, { algorithms: ['RS256'], issuer: issuer(), audience: audience() }) as unknown as ClaimsToken;
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    if (msg.includes('expired')) return { ok: false, motivo: 'expirado' };
    if (msg.includes('issuer')) return { ok: false, motivo: 'issuer' };
    if (msg.includes('audience')) return { ok: false, motivo: 'audience' };
    return { ok: false, motivo: 'assinatura' };
  }
  const store = getStore();
  const row = await store.findOneWhere(R_OAUTH_TOKENS, { jti: claims.jti });
  if (!row || row.revoked_at || row.tipo !== 'access') return { ok: false, motivo: 'revogado' };
  const expiraNoBanco = new Date(String(row.expires_at)).getTime();
  if (!Number.isFinite(expiraNoBanco) || expiraNoBanco <= Date.now()) return { ok: false, motivo: 'expirado' };
  const usuarioId = Number(String(claims.sub).replace(/^user:/, ''));
  if (!Number.isInteger(usuarioId) || usuarioId <= 0 || Number(row.usuario_id) !== usuarioId || Number(row.empresa_id) !== Number(claims.emp) || String(row.client_id) !== String(claims.client_id)) {
    return { ok: false, motivo: 'revogado' };
  }
  const usuario = await store.findOneWhere(RESOURCES.usuarios, { id: usuarioId });
  if (!usuarioOAuthElegivel(usuario) || !Number.isInteger(Number(claims.ver)) || Number(claims.ver) !== Number(usuario.token_versao || 0)) {
    return { ok: false, motivo: 'revogado' };
  }
  return { ok: true, claims };
}

/** Troca um refresh token válido por um novo par, sob lock transacional. */
export async function trocarRefreshToken(refresh: string, clientId: string): Promise<{ access_token: string; refresh_token: string; expires_in: number; scope: string }> {
  const store = getStore();
  const hash = hashRefresh(String(refresh ?? ''));
  const idCliente = String(clientId ?? '').trim();
  if (!idCliente) throw new OperationalError('NAO_AUTENTICADO', 'Refresh token inválido ou expirado.');

  const rotacionar = async (tokenId: number, tx?: Tx): Promise<
    | { ok: true; value: { access_token: string; refresh_token: string; expires_in: number; scope: string } }
    | { ok: false; motivo: 'invalido' | 'reutilizado' | 'cliente' }
  > => {
    // Releitura obrigatória após o lock: nunca confia no snapshot anterior.
    const row = await store.findOneWhere(R_OAUTH_TOKENS, { id: tokenId }, tx);
    if (!row) return { ok: false, motivo: 'invalido' };
    if (String(row.client_id) !== idCliente) return { ok: false, motivo: 'cliente' };
    if (row.revoked_at) {
      await revogarFamiliaRefresh(row, idCliente, tx);
      return { ok: false, motivo: 'reutilizado' };
    }
    if (new Date(String(row.expires_at)).getTime() <= Date.now()) return { ok: false, motivo: 'invalido' };
    const usuario = await store.findOneWhere(RESOURCES.usuarios, { id: Number(row.usuario_id) }, tx);
    if (!usuarioOAuthElegivel(usuario)) {
      await revogarTudoDoUsuario(Number(row.usuario_id), tx);
      return { ok: false, motivo: 'invalido' };
    }
    if (!(await usuarioPertenceEmpresa(Number(row.usuario_id), Number(row.empresa_id), tx))) {
      await revogarTudoDoUsuario(Number(row.usuario_id), tx);
      return { ok: false, motivo: 'invalido' };
    }

    const consumidoEm = new Date().toISOString();
    const consumido = await store.tryUpdateIf(
      R_OAUTH_TOKENS,
      Number(row.id),
      { revoked_at: null },
      { revoked_at: consumidoEm },
      tx,
    );
    if (!consumido) {
      const atualizado = await store.findOneWhere(R_OAUTH_TOKENS, { id: tokenId }, tx);
      if (atualizado && String(atualizado.client_id) === idCliente) {
        await revogarFamiliaRefresh(atualizado, idCliente, tx);
      }
      return { ok: false, motivo: 'reutilizado' };
    }

    const scopes = String(row.scope ?? '').split(/\s+/).filter(Boolean);
    const access = await emitirAccessToken({
      usuarioId: Number(row.usuario_id),
      empresaId: Number(row.empresa_id),
      clientId: idCliente,
      scopes,
      parentJti: String(row.jti),
    }, tx);
    const novoRefresh = await emitirRefreshToken({
      usuarioId: Number(row.usuario_id),
      empresaId: Number(row.empresa_id),
      clientId: idCliente,
      scopes,
      parentJti: String(row.jti),
    }, tx);
    return {
      ok: true,
      value: { access_token: access.token, refresh_token: novoRefresh.token, expires_in: access.expires_in, scope: access.scope },
    };
  };

  let resultado: Awaited<ReturnType<typeof rotacionar>>;
  if (store.kind === 'postgres') {
    resultado = await withTransaction(async (tx) => {
      const inicial = await store.findOneWhere(R_OAUTH_TOKENS, { refresh_hash: hash, tipo: 'refresh' }, tx);
      if (!inicial) return { ok: false as const, motivo: 'invalido' as const };
      if (String(inicial.client_id) !== idCliente) return { ok: false as const, motivo: 'cliente' as const };
      // O lock na linha serializa todas as trocas/replays deste refresh entre
      // instâncias. A segunda requisição só observa a linha após o COMMIT da
      // primeira, quando os tokens descendentes já estão persistidos.
      await tx.query('SELECT id FROM oauth_tokens WHERE id = $1 FOR UPDATE', [Number(inicial.id)]);
      return rotacionar(Number(inicial.id), tx);
    });
  } else {
    resultado = await withRefreshLock(hash, async () => {
      const inicial = await store.findOneWhere(R_OAUTH_TOKENS, { refresh_hash: hash, tipo: 'refresh' });
      if (!inicial) return { ok: false as const, motivo: 'invalido' as const };
      if (String(inicial.client_id) !== idCliente) return { ok: false as const, motivo: 'cliente' as const };
      return rotacionar(Number(inicial.id));
    });
  }

  if (resultado.ok) return resultado.value;
  if (resultado.motivo === 'cliente') {
    throw new OperationalError('NAO_AUTENTICADO', 'Refresh token de outro cliente.');
  }
  if (resultado.motivo === 'reutilizado') {
    throw new OperationalError('NAO_AUTENTICADO', 'Refresh token reutilizado; família de tokens revogada.');
  }
  throw new OperationalError('NAO_AUTENTICADO', 'Refresh token inválido ou expirado.');
}

const locksRefresh = new Map<string, Promise<void>>();
async function withRefreshLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const anterior = locksRefresh.get(key) ?? Promise.resolve();
  let liberar!: () => void;
  const atual = new Promise<void>((resolve) => { liberar = resolve; });
  locksRefresh.set(key, atual);
  await anterior;
  try {
    return await fn();
  } finally {
    liberar();
    if (locksRefresh.get(key) === atual) locksRefresh.delete(key);
  }
}

/**
 * Revoga o ramo de rotação iniciado no refresh reutilizado. Access tokens
 * emitidos por cada troca guardam parent_jti, permitindo encerrar também as
 * credenciais curtas derivadas da família comprometida.
 */
async function revogarFamiliaRefresh(origem: Row, clientId: string, tx?: Tx): Promise<void> {
  const store = getStore();
  const contexto = {
    usuario_id: Number(origem.usuario_id),
    empresa_id: Number(origem.empresa_id),
    client_id: clientId,
  };
  const pageSize = 1000;
  const linhas: Row[] = [];
  let total = 0;
  for (let page = 1; page <= 200; page += 1) {
    const lote = await store.list(R_OAUTH_TOKENS, {
      page, pageSize, sort: 'id', dir: 'asc', filter: contexto,
    }, tx);
    if (page === 1) {
      total = Number(lote.total);
      if (!Number.isSafeInteger(total) || total < lote.rows.length || total < 0) {
        throw new OperationalError('NAO_AUTENTICADO', 'Não foi possível confirmar a família de tokens para revogação.');
      }
    } else if (Number(lote.total) !== total) {
      throw new OperationalError('NAO_AUTENTICADO', 'A família de tokens mudou durante a revogação; autentique-se novamente.');
    }
    linhas.push(...(lote.rows as Row[]));
    if (linhas.length >= total) break;
    if (!lote.rows.length) {
      throw new OperationalError('NAO_AUTENTICADO', 'A família de tokens está incompleta; autentique-se novamente.');
    }
  }
  if (linhas.length < total) {
    throw new OperationalError('NAO_AUTENTICADO', 'A família de tokens excede o limite seguro de revogação.');
  }

  const refreshPorJti = new Map(
    linhas.filter((token) => token.tipo === 'refresh').map((token) => [String(token.jti), token]),
  );

  // Um refresh emitido durante a rotação e o access correspondente são irmãos:
  // ambos apontam para o refresh anterior. Ao revogar qualquer geração,
  // primeiro encontramos a raiz da concessão para incluir todos os irmãos
  // e descendentes, não apenas os tokens abaixo do refresh recebido.
  let raiz = refreshPorJti.get(String(origem.jti));
  if (!raiz) throw new OperationalError('NAO_AUTENTICADO', 'Família de refresh não encontrada para revogação.');
  const ancestrais = new Set<string>();
  while (raiz.parent_jti != null) {
    const jtiPai = String(raiz.parent_jti);
    if (ancestrais.has(jtiPai)) {
      throw new OperationalError('NAO_AUTENTICADO', 'Ciclo detectado na família de refresh; revogação interrompida.');
    }
    ancestrais.add(jtiPai);
    const pai = refreshPorJti.get(jtiPai);
    if (!pai) break;
    raiz = pai;
  }

  const familia = new Set<string>([String(raiz.jti)]);
  let mudou = true;
  while (mudou) {
    mudou = false;
    for (const token of linhas) {
      if (token.tipo !== 'refresh' || !token.parent_jti) continue;
      if (familia.has(String(token.parent_jti)) && !familia.has(String(token.jti))) {
        familia.add(String(token.jti));
        mudou = true;
      }
    }
  }

  const alvos = linhas.filter((token) =>
    (token.tipo === 'refresh' && familia.has(String(token.jti))) ||
    (token.tipo === 'access' && token.parent_jti != null && familia.has(String(token.parent_jti))),
  );
  const revogadoEm = new Date().toISOString();
  for (const token of alvos) {
    if (token.revoked_at) continue;
    await store.tryUpdateIf(
      R_OAUTH_TOKENS,
      Number(token.id),
      { revoked_at: null },
      { revoked_at: revogadoEm },
      tx,
    );
  }
}

/**
 * Revoga um token. Aceita as TRÊS formas que um cliente pode enviar:
 *   • o access token JWT (RFC 7009 manda o token como ele é) — extrai o `jti`;
 *   • o `jti` cru (uso interno);
 *   • o refresh token opaco (casa pelo hash).
 * Sem decodificar o JWT, revogar o access token — o caso NORMAL — não revogaria
 * nada, e a resposta 200 daria uma falsa sensação de segurança.
 */
export async function revogarToken(valor: string, clientId: string): Promise<boolean> {
  const store = getStore();
  const idCliente = String(clientId ?? '').trim();
  if (!idCliente) return false;

  const revogarRegistro = async (registro: Row): Promise<boolean> => {
    if (String(registro.client_id) !== idCliente) return false;
    if (registro.tipo !== 'refresh') {
      return (await store.tryUpdateIf(
        R_OAUTH_TOKENS,
        Number(registro.id),
        { revoked_at: null },
        { revoked_at: new Date().toISOString() },
      )) !== null;
    }

    const executar = async (tx?: Tx): Promise<boolean> => {
      if (tx) {
        await tx.query('SELECT id FROM oauth_tokens WHERE id = $1 FOR UPDATE', [Number(registro.id)]);
      }
      const atual = await store.findOneWhere(R_OAUTH_TOKENS, { id: Number(registro.id) }, tx);
      if (!atual || String(atual.client_id) !== idCliente || atual.tipo !== 'refresh') return false;
      if (atual.revoked_at) {
        await revogarFamiliaRefresh(atual, idCliente, tx);
        return true;
      }
      await revogarFamiliaRefresh(atual, idCliente, tx);
      return true;
    };

    if (store.kind === 'postgres') return withTransaction((tx) => executar(tx));
    return withRefreshLock(String(registro.refresh_hash ?? registro.jti), () => executar());
  };

  const jtiDoValor = extrairJti(valor);
  if (jtiDoValor) {
    const porJti = await store.findOneWhere(R_OAUTH_TOKENS, { jti: jtiDoValor });
    if (porJti && String(porJti.client_id) === idCliente) return revogarRegistro(porJti);
  }
  const porHash = await store.findOneWhere(R_OAUTH_TOKENS, { refresh_hash: hashRefresh(valor) });
  if (porHash && String(porHash.client_id) === idCliente) return revogarRegistro(porHash);
  return false;
}

/** O `jti` do token: o próprio valor (quando já é o jti) ou o claim de um JWT. */
function extrairJti(valor: string): string {
  const v = String(valor ?? '');
  if (!v.includes('.')) return v;
  const decodificado = jwt.decode(v);
  return decodificado && typeof decodificado === 'object' && 'jti' in decodificado ? String((decodificado as { jti: unknown }).jti) : '';
}

/** Revoga TODOS os tokens de um usuário (logout global / revogação de acesso). */
export async function revogarTudoDoUsuario(usuarioId: number, tx?: Tx): Promise<number> {
  const store = getStore();
  let n = 0;
  // Paginação por OFFSET: a varredura NÃO pode ter janela fixa — um usuário com
  // mais tokens que a página deixava os excedentes VÁLIDOS. Só atualizamos
  // linhas (nunca removemos), então a ordem por `id` é estável e o paging é seguro.
  const pageSize = 500;
  for (let page = 1; ; page++) {
    const res = await store.list(R_OAUTH_TOKENS, { page, pageSize, sort: 'id', dir: 'asc', filter: { usuario_id: usuarioId } }, tx);
    for (const row of res.rows as Row[]) {
      if (row.revoked_at) continue;
      const ok = await store.tryUpdateIf(R_OAUTH_TOKENS, Number(row.id), { revoked_at: null }, { revoked_at: new Date().toISOString() }, tx);
      if (ok) n++;
    }
    if (res.rows.length < pageSize) break;
  }
  return n;
}
