// Medidas de segurança da API (sem dependências externas):
//   • cabeçalhos de proteção no navegador
//   • CORS restrito (produção) — o front é servido pelo mesmo domínio
//   • rate limit PERSISTENTE de tentativas de login por IP + e-mail
//     (tabela login_tentativas — sobrevive a reinícios e a mais de uma instância)
//   • exigência de JWT_SECRET em produção
import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './errors';
import { clientIp, emergencyLoginPermitido } from './auth';
import { getStore } from './services';

const isProd = process.env.NODE_ENV === 'production';

// ----------------------------------------------------------------------------
// SEC-02 — confiança EXPLÍCITA de proxy (Express `trust proxy`).
//
// Antes: `app.set('trust proxy', 1)` fixo em TODOS os ambientes. O Express então
// aceitava `X-Forwarded-For` do cliente (salta o último hop) e o rate limit do
// login — que derivava a identidade do IP direto do cabeçalho — podia ser
// contornado trocando o X-Forwarded-For a cada tentativa.
//
// Agora a confiança é uma decisão explícita por ambiente (`TRUST_PROXY`), com
// PADRÃO SEGURO: sem configuração, nenhum cabeçalho de encaminhamento é aceito e
// o IP usado é o da conexão TCP real. O formato é o mesmo que o Express entende
// em `app.set('trust proxy', ...)`:
//
//   (vazio/ausente)              → false: não confia em proxy (padrão)
//   "false" / "0"                → false
//   "true"                       → true  (TODO hop confiável — só quando a
//                                    aplicação é INALCANÇÁVEL por fora)
//   "1", "2", …                  → nº de hops confiáveis (ex.: 1 proxy)
//   "loopback" | "linklocal" ... → nome/lista de sub-redes confiáveis
//   "10.0.0.0/8, 192.168.0.0/16" → IP/CIDR (lista separada por vírgula)
//
// Ver render.yaml: produção na Render define `TRUST_PROXY=1` (um proxy).
// ----------------------------------------------------------------------------
export function trustProxySetting(): boolean | number | string {
  const raw = String(process.env.TRUST_PROXY ?? '').trim();
  if (!raw) return false;
  const low = raw.toLowerCase();
  if (low === 'false' || low === '0' || low === 'no' || low === 'off') return false;
  if (low === 'true' || low === 'yes' || low === 'on') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  // Lista de nomes/IPs/CIDRs — o Express aceita string com itens separados por
  // vírgula e resolve cada um (sub-rede nomeada, IP ou faixa CIDR).
  return raw;
}

/** Aborta a inicialização em produção sem segredo forte do JWT e sem ADMIN_PASSWORD. */
/**
 * R-3 (Fase 4.2): em produção o PostgreSQL é obrigatório. Sem DATABASE_URL o
 * sistema não pode subir nem ficar pronto — o fallback em memória perderia dados
 * e mascararia falhas. Fora de produção (testes, desenvolvimento) a memória segue
 * permitida. Função pura: recebe o ambiente e se há banco configurado.
 */
export function bancoAusenteEmProducao(env: NodeJS.ProcessEnv = process.env, temBanco: boolean = !!(env.DATABASE_URL || '').trim()): boolean {
  return env.NODE_ENV === 'production' && !temBanco;
}

export function assertProductionSecrets() {
  if (!isProd) return;
  if (bancoAusenteEmProducao(process.env)) {
    console.error('❌ DATABASE_URL ausente em produção. O sistema não sobe sem PostgreSQL (fallback em memória é proibido em produção).');
    process.exit(1);
  }
  const secret = process.env.JWT_SECRET || '';
  if (secret.length < 24 || secret === 'brobond-dev-secret') {
    console.error('❌ JWT_SECRET ausente ou fraco em produção. Defina um valor longo e aleatório (render.yaml já gera um).');
    process.exit(1);
  }
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  if (!adminPassword || adminPassword.length < 8 || adminPassword === 'brobond123') {
    console.error('❌ ADMIN_PASSWORD ausente ou fraca em produção. Defina uma senha com pelo menos 8 caracteres.');
    process.exit(1);
  }
  if (!process.env.MFA_ENCRYPTION_KEY) {
    console.warn('⚠️  MFA_ENCRYPTION_KEY não definida — os segredos TOTP serão cifrados com chave derivada de JWT_SECRET. Defina uma chave dedicada (e não troque o JWT_SECRET depois, ou será preciso resetar o MFA dos administradores).');
  }
}

/** Origens permitidas para CORS (produção). Ex.: CORS_ORIGINS=https://brobond.com.br,https://erp.brobond.com.br */
export function corsOrigin(): boolean | string[] {
  const list = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length) return list;
  // Em produção o front é servido pela própria API (mesma origem) → nenhuma origem externa.
  // Em desenvolvimento o Vite faz proxy, mas liberamos para facilitar testes.
  return isProd ? [] : true;
}

/** Rotas que uma conta com senha provisória PODE usar (além de qualquer GET). */
const SENHA_PROVISORIA_LIBERADA = /^\/auth\/(me|change-password|logout|logout-all|reautenticar|sessoes|mfa)(\/|$)/;

/** true quando o caminho é seguro para quem ainda não trocou a senha recebida. */
export function senhaProvisoriaLiberada(path: string): boolean {
  return SENHA_PROVISORIA_LIBERADA.test(path);
}

/**
 * Senha provisória (convite aceito, reset de senha ou admin padrão) só lê e só
 * escreve no próprio fluxo de troca de senha/MFA. Sem isso, a senha inicial —
 * que num deploy novo é pública (está no README) — já bastaria para movimentar
 * estoque, fechar inventário e mexer no financeiro antes de qualquer troca.
 */
export function bloquearSenhaProvisoria(req: Request, res: Response, next: NextFunction): void {
  const u = (req as { user?: { trocar_senha?: boolean } }).user;
  if (u?.trocar_senha === true && req.method !== 'GET' && !senhaProvisoriaLiberada(req.path)) {
    res.status(403).json({
      error: 'Defina sua senha definitiva em Configurações → Senha antes de incluir ou alterar dados.',
      code: 'SENHA_PROVISORIA',
    });
    return;
  }
  next();
}

/**
 * Porto do agente local de impressão (P1). O agente escuta SOMENTE em
 * 127.0.0.1 nessa porta; o navegador só o consulta para status/pareamento
 * assistido — o caminho principal de impressão é o agente fazendo polling
 * no ERP, que não passa pelo navegador nem pela CSP.
 */
export const PRINT_AGENT_LOOPBACK = 'http://127.0.0.1:17831';

/**
 * Content-Security-Policy do app. O SPA é 100% same-origin (bundle, API,
 * manifest) e o CSS do editor é autocontido; de fora entram só as fontes do
 * Google e o Cloudinary (imagens/uploads). `style-src 'unsafe-inline'` é
 * obrigatório porque o React escreve style="" nos elementos.
 *
 * `connect-src` e o agente local (P1): a ÚNICA origem não-HTTPS liberada é o
 * loopback literal `http://127.0.0.1:17831` (sem wildcard, sem localhost
 * genérico, sem rede local). Isso não enfraquece a CSP global: 127.0.0.1 é
 * a própria máquina do operador, e o agente ainda exige Origin do ERP +
 * responde ao preflight de Private Network Access. Em produção,
 * `upgrade-insecure-requests` CONTINUA ativo para todo o resto; a exceção
 * de loopback é tratada explicitamente: navegadores consideram 127.0.0.1
 * potencialmente confiável e não o promovem a HTTPS (o agente não tem
 * certificado público possível) — e, se algum navegador bloquear a consulta
 * de status, a impressão NÃO é afetada (polling do agente é o caminho).
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://res.cloudinary.com https://*.cloudinary.com",
  `connect-src 'self' https://res.cloudinary.com https://*.cloudinary.com ${PRINT_AGENT_LOOPBACK}`,
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

/** Cabeçalhos de proteção (equivalente enxuto do helmet). */
export function securityHeaders(req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), payment=()');
  // /api/docs é HTML estático que carrega o Swagger UI de um CDN com um script de
  // bootstrap inline; não é superfície autenticada, então fica fora da CSP do
  // app (os demais cabeçalhos continuam valendo para ele).
  if (req.path !== '/api/docs') {
    res.setHeader('Content-Security-Policy', isProd ? `${CSP}; upgrade-insecure-requests` : CSP);
  }
  // X-Frame-Options em qualquer ambiente (a CSP cobre os navegadores modernos,
  // este é o cinto para os antigos): sem isso, em dev a tela de login podia ser
  // embutida em um iframe de outro site.
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (isProd) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
}

// ----------------------------------------------------------------------------
// Rate limit PERSISTENTE (tabela login_tentativas no Postgres; Map em memória
// no modo demonstração). Buckets por finalidade: login, reset, mfa, convite.
// ----------------------------------------------------------------------------
export type RateBucket = 'login' | 'reset' | 'mfa' | 'mfa-account' | 'convite' | 'reauth' | 'pairing';
export type RateLimitBackend = Pick<ReturnType<typeof getStore>, 'rateLimitEstado' | 'rateLimitHit' | 'rateLimitReset'>;

const ERRO_RATE_LIMIT = 'Proteção contra tentativas indisponível. Tente novamente em instantes.';

function erroRateLimitIndisponivel(): HttpError {
  return new HttpError(503, ERRO_RATE_LIMIT, undefined, 'rate_limit_unavailable');
}

const WINDOW_MS = Number(process.env.LOGIN_WINDOW_MS) || 15 * 60_000; // 15 min
const MAX_ATTEMPTS = Number(process.env.LOGIN_MAX_ATTEMPTS) || 5;
const MFA_USER_MAX_ATTEMPTS_CONFIG = Number(process.env.MFA_USER_MAX_ATTEMPTS);
/** Teto adicional account-wide; configuração inválida usa 20 e nunca excede 1.000. */
export const MFA_USER_MAX_ATTEMPTS = Number.isInteger(MFA_USER_MAX_ATTEMPTS_CONFIG) && MFA_USER_MAX_ATTEMPTS_CONFIG >= 1
  ? Math.min(MFA_USER_MAX_ATTEMPTS_CONFIG, 1_000)
  : 20;

/**
 * IP do cliente para rate limit e registro de decisão.
 *
 * Usa `req.ip` (Express), que respeita a configuração explícita de
 * `trust proxy` (TRUST_PROXY em render.yaml). O header `X-Forwarded-For` cru
 * NUNCA é lido aqui: sem proxy confiável, o cliente escolheria a própria chave
 * do rate limit enviando o header, anulando o limite.
 */
export function ipDoRequisitante(req: Request): string {
  return String(req.ip || req.socket?.remoteAddress || '?');
}
export function rateWindowMs(): number {
  return WINDOW_MS;
}
export function rateMaxAttempts(): number {
  return MAX_ATTEMPTS;
}

export function rateKey(bucket: RateBucket, chave: string): string {
  return `${bucket}|${chave}`;
}

/** Chave de login: IP + e-mail (igual ao comportamento anterior). */
export function loginBucketKey(req: Request): string {
  return rateKey('login', `${clientIp(req)}|${String(req.body?.email || '').trim().toLowerCase()}`);
}

/** Verifica se o bucket está bloqueado (lança 429). Uso em handlers wrap()-ados. */
export async function exigirRateLimit(
  bucket: RateBucket,
  chave: string,
  backend: RateLimitBackend = getStore()
): Promise<void> {
  try {
    const estado = await backend.rateLimitEstado(rateKey(bucket, chave), WINDOW_MS);
    if (estado?.bloqueado_ate && new Date(estado.bloqueado_ate).getTime() > Date.now()) {
      const seg = Math.ceil((new Date(estado.bloqueado_ate).getTime() - Date.now()) / 1000);
      throw new HttpError(429, `Muitas tentativas. Tente novamente em ${seg} segundo${seg === 1 ? '' : 's'}.`);
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error('⚠️  Rate limit indisponível; requisição bloqueada:', e instanceof Error ? e.name : 'erro desconhecido');
    throw erroRateLimitIndisponivel();
  }
}

/** Registra uma falha. Retorna quantas tentativas restam (0 = bloqueado agora). */
export async function registrarFalha(
  bucket: RateBucket,
  chave: string,
  backend: RateLimitBackend = getStore(),
  maxAttempts: number = MAX_ATTEMPTS
): Promise<number> {
  try {
    const limite = Number.isFinite(maxAttempts) ? Math.max(1, Math.floor(maxAttempts)) : MAX_ATTEMPTS;
    const { restantes } = await backend.rateLimitHit(rateKey(bucket, chave), WINDOW_MS, limite);
    return restantes;
  } catch (e) {
    console.error('⚠️  Não foi possível persistir falha de autenticação; operação bloqueada:', e instanceof Error ? e.name : 'erro desconhecido');
    throw erroRateLimitIndisponivel();
  }
}

/** Limpa o contador após sucesso. */
export async function registrarSucesso(
  bucket: RateBucket,
  chave: string,
  backend: RateLimitBackend = getStore()
): Promise<void> {
  try {
    await backend.rateLimitReset(rateKey(bucket, chave));
  } catch {
    // O bucket antigo permanece protegendo até expirar; falha não libera tentativas.
  }
}

// ----------------------------------------------------------------------------
// Compatibilidade com o fluxo de login (IP + e-mail)
// ----------------------------------------------------------------------------

/**
 * Fallback VOLÁTIL e restrito ao endereço administrativo de emergência.
 *
 * O PostgreSQL pode estar indisponível justamente quando o administrador
 * precisa entrar para diagnóstico. Nesse cenário, o rate limit persistente
 * não existe; ainda assim, não liberamos tentativas ilimitadas: aplicamos
 * limite por IP + e-mail neste processo. O handler de login continua sendo
 * responsável por validar ADMIN_PASSWORD e emitir somente o token restrito
 * de emergência. Usuários comuns continuam recebendo 503.
 */
const emergencyLoginAttempts = new Map<string, { startedAt: number; count: number }>();

function limitarLoginEmergencia(req: Request, res: Response): 'allowed' | 'blocked' | null {
  // Exige opt-in explícito e allowlist de IPs; sem ambos, falha fechada.
  if (!emergencyLoginPermitido(req)) return null;

  // O fallback de emergência só existe no endpoint de login. Nunca deve
  // contornar a proteção de /forgot, convites ou qualquer outra rota.
  const rotaBruta = String(req.path || '');
  const rota = rotaBruta.endsWith('/') ? rotaBruta.slice(0, -1) : rotaBruta;
  if (rota !== '/api/auth/login') return null;

  const adminEmail = String(process.env.ADMIN_EMAIL || 'admin@brobond.com.br').trim().toLowerCase();
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!adminEmail || email !== adminEmail) return null;

  const now = Date.now();
  const key = loginBucketKey(req);
  // Remove entradas expiradas para manter o mapa limitado em processos longos.
  for (const [k, v] of emergencyLoginAttempts) {
    if (now - v.startedAt >= WINDOW_MS) emergencyLoginAttempts.delete(k);
  }
  let bucket = emergencyLoginAttempts.get(key);
  if (!bucket || now - bucket.startedAt >= WINDOW_MS) {
    bucket = { startedAt: now, count: 0 };
    emergencyLoginAttempts.set(key, bucket);
  }
  if (bucket.count >= MAX_ATTEMPTS) {
    const retrySeconds = Math.max(1, Math.ceil((WINDOW_MS - (now - bucket.startedAt)) / 1000));
    res.setHeader('Retry-After', String(retrySeconds));
    res.status(429).json({ error: 'Muitas tentativas de login de emergência. Tente novamente após o período informado.' });
    return 'blocked';
  }
  bucket.count += 1;
  // Uma autenticação bem-sucedida libera uma nova janela para o operador.
  res.once('finish', () => {
    if (res.statusCode >= 200 && res.statusCode < 300) emergencyLoginAttempts.delete(key);
  });
  return 'allowed';
}

/** Middleware de login: bloqueia após MAX_ATTEMPTS falhas dentro da janela. */
async function aplicarLoginRateLimit(
  req: Request,
  res: Response,
  next: NextFunction,
  backend?: RateLimitBackend
): Promise<void> {
  try {
    // Importante: getStore() precisa ficar DENTRO do try. Como default de
    // parâmetro, uma exceção ocorria antes do try e deixava a requisição sem
    // resposta em Express 4 (Promise rejeitada não encaminhada ao next).
    const rateBackend = backend ?? getStore();
    const estado = await rateBackend.rateLimitEstado(loginBucketKey(req), WINDOW_MS);
    const agora = Date.now();
    const bloqueadoAte = estado?.bloqueado_ate ? new Date(estado.bloqueado_ate).getTime() : 0;
    const fimDaJanela = estado?.primeira_em ? new Date(estado.primeira_em).getTime() + WINDOW_MS : 0;
    // A contagem persistida também é autoritativa. Não dependemos exclusivamente
    // de bloqueado_ate, pois um estado legado/incompleto não pode reabrir o
    // bucket depois que MAX_ATTEMPTS já foi atingido.
    const limiteAtingido = Number(estado?.count || 0) >= MAX_ATTEMPTS && fimDaJanela > agora;
    if (bloqueadoAte > agora || limiteAtingido) {
      const liberarEm = bloqueadoAte > agora ? bloqueadoAte : fimDaJanela;
      const restanteMs = Math.max(1, liberarEm - agora);
      const min = Math.ceil(restanteMs / 60_000);
      res.setHeader('Retry-After', String(Math.ceil(restanteMs / 1000)));
      return void res.status(429).json({ error: `Muitas tentativas de login. Tente novamente em ${min} minuto${min === 1 ? '' : 's'}.` });
    }
    next();
  } catch (e) {
    // Banco degradado: somente o candidato ao acesso emergencial segue para
    // o handler, protegido por rate limit volátil. O handler valida a senha.
    const emergencia = limitarLoginEmergencia(req, res);
    if (emergencia === 'blocked') return;
    if (emergencia === 'allowed') {
      next();
      return;
    }
    console.error('⚠️  Rate limit de login indisponível; login bloqueado:', e instanceof Error ? e.name : 'erro desconhecido');
    next(erroRateLimitIndisponivel());
  }
}

/**
 * Cria um middleware Express com aridade de três argumentos.
 * Express 4 reserva callbacks de quatro argumentos para error-handlers e
 * os ignora na cadeia normal de middlewares da rota.
 */
export function criarLoginRateLimit(backend?: RateLimitBackend) {
  return function loginRateLimitHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
    return aplicarLoginRateLimit(req, res, next, backend);
  };
}

/** Middleware de login padrão: Express executa a proteção antes do handler. */
export const loginRateLimit = criarLoginRateLimit();

/** Registra uma falha de login. Retorna quantas tentativas restam (0 = bloqueado agora). */
export async function registerLoginFailure(req: Request): Promise<number> {
  return registrarFalha('login', `${clientIp(req)}|${String(req.body?.email || '').trim().toLowerCase()}`);
}

/** Limpa o contador após login bem-sucedido. */
export async function registerLoginSuccess(req: Request): Promise<void> {
  return registrarSucesso('login', `${clientIp(req)}|${String(req.body?.email || '').trim().toLowerCase()}`);
}
