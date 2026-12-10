// ============================================================
// MFA/TOTP — gerenciamento por usuário.
//
//   • O segredo TOTP é gravado CIFRADO (AES-256-GCM) com a chave de MFA_ENCRYPTION_KEY
//     (legado: derivada do JWT_SECRET, aceita só para leitura) — nunca em texto puro.
//   • Administradores são OBRIGADOS a ativar: o login deles só termina depois
//     do desafio TOTP (mfa_required) ou do cadastro (mfa_setup_required).
//   • Desativar exige reautenticação (senha recente) + código válido.
// ============================================================
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { cifrarComDominio, decifrarComDominio } from './chavesCifra';
import QRCode from 'qrcode';
import { HttpError } from './errors';
import { empresaDoAtorAudit } from './empresa';
import { currentUser, signToken, verifyToken, type AuthUser } from './auth';
import { gerarSegredoTOTP, passoTOTPValido, uriTOTP } from './totp';
import { getStore } from './services';
import { RESOURCES } from './resources';
import { revogarTodas } from './sessoes';
import { gerarLoteCodigos, lerRegistro, restantesRegistro, serializarRegistro } from './mfaBackup';

const TICKET_TTL = '10m';

/** AES-256-GCM; formato versionado v1.iv.tag.ciphertext (base64url). Chave: chavesCifra.ts. */
export function cifrarSegredoMfa(segredo: string): string {
  return cifrarComDominio(segredo, 'mfa');
}

export function decifrarSegredoMfa(payload: string | null | undefined): string | null {
  if (!payload) return null;
  return decifrarComDominio(String(payload), 'mfa');
}

// ------------------------------------------------------------------
// Tickets de MFA: JWT curto (10 min) provando que a SENHA já passou.
// Não dá acesso à API — só permite concluir o desafio TOTP.
// ------------------------------------------------------------------
export function fingerprintMfaSecret(ciphertext: unknown): string {
  return createHash('sha256').update(String(ciphertext ?? '')).digest('hex');
}

export function signMfaTicket(user: AuthUser, lembrar: boolean, tokenVersion: number, credencialDefinidaEm: string | null, mfaSecretCiphertext: string | null): string {
  return signToken(user, { typ: 'mfa', ver: tokenVersion, cred: credencialDefinidaEm, mfa: fingerprintMfaSecret(mfaSecretCiphertext), expiresIn: TICKET_TTL, lembrar });
}

export function lerMfaTicket(token: string): (AuthUser & { lembrar?: boolean; ver?: number; cred?: string | null; mfa?: string }) | null {
  const payload = verifyToken(token) as (AuthUser & { lembrar?: boolean; typ?: string; ver?: number; cred?: string | null; mfa?: string }) | null;
  if (!payload || payload.typ !== 'mfa' || !payload.id || !Number.isSafeInteger(Number(payload.ver)) || payload.cred === undefined || !/^[a-f0-9]{64}$/.test(String(payload.mfa || ''))) return null;
  return payload;
}

/** Gera (se preciso) e devolve o segredo pendente do usuário, mais QR e URI. */
export async function prepararDesafio(row: Record<string, any>, salvar: (segredo: string) => Promise<void>): Promise<{ segredo: string; uri: string; qr: string }> {
  let segredo = decifrarSegredoMfa(row.mfa_secret);
  if (!segredo) {
    segredo = gerarSegredoTOTP();
    await salvar(segredo);
  }
  const uri = uriTOTP(String(row.email), segredo);
  const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
  return { segredo, uri, qr };
}

export async function rowUsuario(id: number): Promise<Record<string, any>> {
  const store = getStore();
  const row = await store.findOneWhere(RESOURCES.usuarios, { id });
  if (!row) throw new HttpError(404, 'Usuário não encontrado.');
  return row;
}

export function sidAtual(req: Request): string | undefined {
  return (req as any).sid as string | undefined;
}

// ------------------------------------------------------------------
// Endpoints autenticados
// ------------------------------------------------------------------

/** GET /api/auth/mfa/status */
export async function mfaStatus(req: Request, res: Response) {
  const u = currentUser(req);
  if (u.id <= 0) return res.json({ ativado: false, obrigatorio: true, backup_restantes: 0 });
  const row = await rowUsuario(u.id);
  res.json({
    ativado: !!row.mfa_ativado_em,
    obrigatorio: u.perfil === 'admin',
    backup_restantes: restantesRegistro(lerRegistro(row.mfa_backup_hashes)),
  });
}

/** POST /api/auth/mfa/setup — gera segredo pendente e devolve QR + URI. */
export async function mfaSetup(req: Request, res: Response) {
  const { exigirReautenticacao } = await import('./auth');
  exigirReautenticacao(req);
  const u = currentUser(req);
  if (u.id <= 0) throw new HttpError(400, 'O acesso de emergência não configura MFA.');
  const row = await rowUsuario(u.id);
  if (row.mfa_ativado_em) throw new HttpError(400, 'MFA já está ativado. Desative-o antes de reconfigurar.');
  const { segredo, uri, qr } = await prepararDesafio(row, async (segredo) => {
    await getStore().update(RESOURCES.usuarios, u.id, { mfa_secret: cifrarSegredoMfa(segredo), mfa_ativado_em: null, mfa_ultimo_passo: null });
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ segredo, uri, qr });
}

/** POST /api/auth/mfa/ativar — { codigo } confirma o segredo pendente. */
export async function mfaAtivar(req: Request, res: Response) {
  const { exigirReautenticacao } = await import('./auth');
  exigirReautenticacao(req);
  const u = currentUser(req);
  if (u.id <= 0) throw new HttpError(400, 'O acesso de emergência não configura MFA.');
  const row = await rowUsuario(u.id);
  if (row.mfa_ativado_em) throw new HttpError(400, 'MFA já está ativado.');
  const segredo = decifrarSegredoMfa(row.mfa_secret);
  if (!segredo) throw new HttpError(400, 'Chame /api/auth/mfa/setup antes de ativar.');
  const passo = passoTOTPValido(segredo, req.body?.codigo);
  if (passo === null || !(await getStore().consumeMfaTotpStep(u.id, passo))) {
    throw new HttpError(400, 'Código inválido ou já utilizado. Aguarde o próximo código e tente novamente.', { codigo: 'Código inválido ou já utilizado' });
  }
  // Na ativação, o usuário recebe os códigos de recuperação (exibição única):
  // sem eles, perder o celular significa perder o acesso.
  const lote = gerarLoteCodigos();
  await getStore().update(RESOURCES.usuarios, u.id, {
    mfa_ativado_em: new Date().toISOString(),
    mfa_backup_hashes: serializarRegistro(lote.registro),
  });
  await getStore().audit({
    usuario_id: u.id,
    usuario: u.name,
    acao: 'mfa',
    recurso: 'usuarios',
    registro_id: u.id,
    descricao: `${u.name} ativou o MFA (TOTP) — ${lote.codigos.length} códigos de recuperação emitidos`,
    empresa_id: empresaDoAtorAudit(u),
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, codigos: lote.codigos, backup_restantes: lote.codigos.length });
}

/**
 * POST /api/auth/mfa/codigos — gera um NOVO lote de códigos de recuperação
 * (exibição única, no-store). Invalida o lote anterior. Exige MFA ativo e
 * reautenticação recente: quem gera os códigos entra sem o celular.
 */
export async function mfaCodigos(req: Request, res: Response) {
  const { exigirReautenticacao } = await import('./auth');
  const u = currentUser(req);
  if (u.id <= 0) throw new HttpError(400, 'O acesso de emergência não gerencia MFA.');
  exigirReautenticacao(req);
  const row = await rowUsuario(u.id);
  if (!row.mfa_ativado_em) throw new HttpError(400, 'Ative o MFA antes de gerar códigos de recuperação.');
  const lote = gerarLoteCodigos();
  await getStore().update(RESOURCES.usuarios, u.id, { mfa_backup_hashes: serializarRegistro(lote.registro) });
  await getStore().audit({
    usuario_id: u.id,
    usuario: u.name,
    acao: 'mfa',
    recurso: 'usuarios',
    registro_id: u.id,
    descricao: `${u.name} gerou novos códigos de recuperação do MFA (lote anterior invalidado)`,
    empresa_id: empresaDoAtorAudit(u),
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, codigos: lote.codigos, backup_restantes: lote.codigos.length });
}

/** POST /api/auth/mfa/desativar — exige reautenticação recente + código válido. */
export async function mfaDesativar(req: Request, res: Response) {
  const { exigirReautenticacao } = await import('./auth');
  const u = currentUser(req);
  if (u.id <= 0) throw new HttpError(400, 'O acesso de emergência não gerencia MFA.');
  exigirReautenticacao(req);
  const row = await rowUsuario(u.id);
  if (!row.mfa_ativado_em) throw new HttpError(400, 'MFA não está ativado.');
  const segredo = decifrarSegredoMfa(row.mfa_secret);
  const passo = segredo ? passoTOTPValido(segredo, req.body?.codigo) : null;
  if (passo === null || !(await getStore().consumeMfaTotpStep(u.id, passo))) {
    throw new HttpError(400, 'Código inválido ou já utilizado. Informe o próximo código do app autenticador.', { codigo: 'Código inválido ou já utilizado' });
  }
  await getStore().update(RESOURCES.usuarios, u.id, { mfa_secret: null, mfa_ativado_em: null, mfa_backup_hashes: null });
  await revogarTodas(u.id, sidAtual(req));
  const { invalidateUserCache } = await import('./auth');
  invalidateUserCache(u.id);
  await getStore().audit({
    usuario_id: u.id,
    usuario: u.name,
    acao: 'mfa',
    recurso: 'usuarios',
    registro_id: u.id,
    descricao: `${u.name} desativou o próprio MFA (com reautenticação) — sessões de outros dispositivos encerradas`,
    empresa_id: empresaDoAtorAudit(u),
  });
  res.json({ ok: true });
}
