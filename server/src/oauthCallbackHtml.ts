/**
 * Renderiza a página pública de retorno OAuth.
 * Todos os campos dinâmicos são texto/atributos HTML não confiáveis e devem
 * ser escapados antes da interpolação.
 */
function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char] ?? char);
}

export function renderOAuthCallbackPage(
  title: string,
  message: string,
  ok: boolean,
  returnUrl: string,
): string {
  const color = ok ? '#047857' : '#b91c1c';
  const safeTitle = escapeHtml(title.slice(0, 160));
  const safeMessage = escapeHtml(message.slice(0, 1200));
  const safeReturnUrl = escapeHtml(returnUrl.slice(0, 2048));

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title></head>
<body style="font-family:system-ui,sans-serif;background:#f8fafc;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center">
<main style="background:#fff;border-radius:12px;padding:32px;max-width:460px;box-shadow:0 10px 30px rgba(15,23,42,.08);text-align:center">
<h1 style="color:${color};font-size:20px;margin:0 0 12px">${safeTitle}</h1>
<p style="color:#334155;line-height:1.5;margin:0 0 20px">${safeMessage}</p>
<a href="${safeReturnUrl}" style="display:inline-block;background:#0f172a;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px">Voltar ao ERP</a>
</main></body></html>`;
}
