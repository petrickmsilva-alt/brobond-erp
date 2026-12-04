import type { ConnectorProviderName } from './providers';

/**
 * Resolve a provider API/auth base URL without allowing production credentials
 * to be sent to an arbitrary host through an environment override.
 *
 * Overrides remain flexible in local/test environments. In production (or on
 * Render even if NODE_ENV was accidentally omitted), only exact official
 * HTTPS hosts are accepted.
 */
export function resolveProviderBaseUrl(
  envName: string,
  defaultUrl: string,
  provider: ConnectorProviderName,
  allowedHosts: readonly string[],
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = env[envName]?.trim();
  if (!raw) return defaultUrl;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${envName} precisa ser uma URL absoluta válida para ${provider}.`);
  }

  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${envName} não pode conter credenciais, query string ou fragmento.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${envName} precisa usar HTTPS.`);
  }

  const production =
    (env.NODE_ENV ?? '').toLowerCase() === 'production' ||
    Boolean(env.RENDER_SERVICE_ID);
  if (production) {
    const host = url.hostname.toLowerCase();
    const portSeguro = !url.port || url.port === '443';
    if (url.protocol !== 'https:' || !portSeguro || !allowedHosts.includes(host)) {
      throw new Error(
        `${envName} em produção deve usar HTTPS e um host oficial de ${provider} (${allowedHosts.join(', ')}).`,
      );
    }
  }

  return url.toString().replace(/\/+$/, '');
}
