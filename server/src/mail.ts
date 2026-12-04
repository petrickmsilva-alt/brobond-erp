// ============================================================
// E-mail transacional do ERP: convite de acesso, "esqueci minha senha"
// e avisos periódicos.
//
// Regra de ouro: todo link enviado precisa ser ABSOLUTO (com protocolo e
// domínio). Um link relativo ("/convite/abc") não tem para onde ir fora do
// site — o Gmail/Outlook responde "URL inválida". Os links saem montados por
// server/src/urlPublica.ts, e enviarEmail() avisa no log se algum href relativo
// aparecer aqui dentro.
//
// Dois transportes, nesta ordem de preferência:
//
//   1. HTTP (API compatível com a Resend) — necessário na Render, cujo plano
//      free bloqueia tráfego de saída nas portas SMTP 25/465/587:
//        MAIL_HTTP_URL=https://api.resend.com/emails  MAIL_HTTP_KEY=<chave>
//        MAIL_HTTP_FROM=ERP <nao-responda@dominio>
//   2. SMTP (nodemailer):
//        SMTP_HOST=<servidor SMTP>  SMTP_PORT=587  SMTP_USER=<usuário SMTP>
//        SMTP_PASS=<senha de app>  SMTP_FROM=<remetente>
//
// Sem transporte configurado, nenhuma mensagem ou link secreto é registrado no
// console. Convites podem ser entregues manualmente pelo administrador
// autenticado; recuperação de senha exige um transporte ou suporte.
// ============================================================
import { createRequire } from 'node:module';
import { hostInterno } from './urlPublica';
import { resolveProviderBaseUrl } from '../../modules/connectors/core/provider-url';

const require = createRequire(import.meta.url);

/**
 * SMTP_PORT é opcional: Nodemailer usa 587 por padrão (ou 465 quando
 * explicitamente configurado). A detecção precisa refletir o mesmo contrato
 * do transporte, caso contrário uma instalação válida sem SMTP_PORT é tratada
 * como se não tivesse e-mail configurado.
 */
export function smtpConfigurado(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}
/** Provedor HTTP configurado (API compatível com a Resend: {from,to,subject,html,text}). */
export function mailHttpConfigurado(): boolean {
  return Boolean(process.env.MAIL_HTTP_KEY && (process.env.MAIL_HTTP_URL || process.env.MAIL_HTTP_FROM));
}
/** Existe ALGUM transporte de e-mail utilizável (HTTP tem prioridade sobre SMTP). */
export function emailConfigurado(): boolean {
  return mailHttpConfigurado() || smtpConfigurado();
}
function remetenteEmail(): string | undefined {
  return process.env.MAIL_HTTP_FROM || process.env.SMTP_FROM || process.env.SMTP_USER;
}
/**
 * Envia pela API HTTP. Erros do provedor não são registrados crus: a resposta
 * pode conter a chave ou o destinatário.
 */
export function resolveMailHttpUrl(env: Record<string, string | undefined> = process.env): string {
  const hostsExtras = (env.MAIL_HTTP_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return resolveProviderBaseUrl(
    'MAIL_HTTP_URL',
    'https://api.resend.com/emails',
    'HTTP mail provider',
    ['api.resend.com', ...hostsExtras],
    env,
  );
}

async function enviarPorHttp(msg: EmailMsg, texto: string): Promise<'enviado' | 'nao_enviado'> {
  try {
    const url = resolveMailHttpUrl();
    const resposta = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.MAIL_HTTP_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: remetenteEmail(),
        to: [msg.to],
        subject: msg.assunto,
        html: msg.html,
        text: texto,
      }),
      signal: AbortSignal.timeout(Number(process.env.MAIL_HTTP_TIMEOUT_MS) || 10_000),
    });
    if (!resposta.ok) {
      console.warn(`[mail] Provedor HTTP recusou o envio (status ${resposta.status}); mensagem não enviada.`);
      return 'nao_enviado';
    }
    return 'enviado';
  } catch {
    console.warn('[mail] Falha de rede/timeout no provedor HTTP; mensagem não enviada.');
    return 'nao_enviado';
  }
}

type EmailMsg = { to: string; assunto: string; html: string };

/** Escapa texto vindo do banco antes de montá-lo no HTML do e-mail. */
export function escaparHtml(valor: unknown): string {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Bloco de link para os e-mails do sistema. Sempre imprime a URL também em
 * texto (copiável): se o botão falhar — cliente de e-mail que bloqueia
 * links, pré-visualização que reescreve o href, corretor ortográfico que
 * começa o endereço — quem recebe ainda consegue colar o endereço no navegador.
 */
export function blocoLinkEmail(url: string, rotulo: string): string {
  const segura = escaparHtml(url);
  return [
    `<p style="margin:24px 0 8px;">`,
    `<a href="${segura}" style="display:inline-block;background:#0f2c52;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;">${escaparHtml(rotulo)}</a>`,
    `</p>`,
    `<p style="margin:0 0 20px;font-size:13px;color:#64748b;">Se o botão não abrir, copie e cole este endereço no navegador:<br/><span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;color:#0f2c52;">${segura}</span></p>`,
  ].join('');
}

/** Casca padrão (texto discreto, sem CSS externo) para os avisos transacionais. */
export function corpoEmail(paragrafos: string[]): string {
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a;line-height:1.6;font-size:15px;">${paragrafos.join('')}</div>`;
}

/**
 * Links que não abrem na mão de quem recebe o e-mail:
 *   • relativos ("/convite/abc") — o cliente de e-mail não tem de onde partir;
 *   • apontando para endereço interno (localhost, IP privado, nome sem
 *     domínio) — abrem na máquina de quem lê, não no servidor.
 * Usado só para avisar: o e-mail sai mesmo assim, mas URLs nunca são
 * registradas no log, pois podem conter tokens de acesso de uso único.
 */
export function linksQueNaoAbrem(html: string): string[] {
  const achados = new Set<string>();
  for (const m of String(html || '').matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
    const url = m[1]!.trim();
    if (/^(mailto:|tel:|#|data:)/i.test(url)) continue;
    if (!/^https?:\/\//i.test(url)) {
      achados.add(url); // relativo
      continue;
    }
    try {
      if (hostInterno(new URL(url).hostname)) achados.add(url); // absoluto, mas interno
    } catch {
      achados.add(url);
    }
  }
  return [...achados];
}

/** Transporte SMTP a partir das variáveis SMTP_*; null se a dependência não carregar. */
function criarTransporteSmtp(): any | null {
  let nodemailer: any = null;
  try {
    nodemailer = require('nodemailer');
  } catch {
    return null;
  }
  const port = Number(process.env.SMTP_PORT) || 587;
  // A Render bloqueia saída em 25/465/587 nos web services free. O aviso é
  // emitido uma vez por criação de transporte, sem derrubar o boot: quem
  // estiver no free deve usar o transporte HTTP (MAIL_HTTP_*).
  if (process.env.RENDER && [25, 465, 587].includes(port) && !process.env.MAIL_HTTP_KEY) {
    console.warn(`⚠️  [mail] SMTP na porta ${port} é bloqueado pela Render no plano free; configure MAIL_HTTP_URL/MAIL_HTTP_KEY.`);
  }
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE == null
      ? port === 465
      : ['1', 'true', 'yes', 'on'].includes(String(process.env.SMTP_SECURE).trim().toLowerCase()),
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

export type VerificacaoSmtp =
  | { ok: true }
  | { ok: false; motivo: 'nao_configurado' | 'dependencia_ausente' | 'autenticacao_recusada' | 'falha_conexao' };

/**
 * Prova de conexão SMTP (`transporter.verify()`), sem enviar mensagem.
 * O erro bruto do servidor pode conter usuário e resposta: só a categoria sai daqui.
 */
export async function verificarConexaoSmtp(): Promise<VerificacaoSmtp> {
  if (!smtpConfigurado()) return { ok: false, motivo: 'nao_configurado' };
  const transporter = criarTransporteSmtp();
  if (!transporter) return { ok: false, motivo: 'dependencia_ausente' };
  try {
    await transporter.verify();
    return { ok: true };
  } catch (erro) {
    const codigo = String((erro as { code?: unknown } | null)?.code ?? '');
    return { ok: false, motivo: codigo === 'EAUTH' ? 'autenticacao_recusada' : 'falha_conexao' };
  }
}

/** Envia por HTTP ou SMTP; sem transporte funcional, não registra mensagem nem destinatário. */
export async function enviarEmail(msg: EmailMsg): Promise<'enviado' | 'nao_enviado'> {
  const cfg = emailConfigurado();
  const quebrados = linksQueNaoAbrem(msg.html);
  if (quebrados.length) {
    console.warn(
      `⚠️  [mail] ${quebrados.length} link(s) relativo(s) ou interno(s) podem não abrir — ` +
        'defina APP_URL com o endereço público do ERP (ex.: https://erp.brobond.com.br). ' +
        'Sem isso o destinatário vê "URL inválida" ao clicar.'
    );
  }
  const texto = msg.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cfg) {
    console.warn('[mail] Nenhum transporte de e-mail configurado; mensagem não enviada.');
    return 'nao_enviado';
  }
  if (mailHttpConfigurado()) return enviarPorHttp(msg, texto);
  try {
    const transporter = criarTransporteSmtp();
    if (!transporter) {
      console.warn('[mail] Transporte SMTP indisponível; mensagem não enviada.');
      return 'nao_enviado';
    }
    await transporter.sendMail({
      from: remetenteEmail(),
      to: msg.to,
      subject: msg.assunto,
      html: msg.html,
      text: texto,
    });
    return 'enviado';
  } catch {
    // SMTP errors may contain credentials, recipients and response contents.
    console.warn('[mail] Falha no transporte SMTP; mensagem não enviada.');
    return 'nao_enviado';
  }
}
