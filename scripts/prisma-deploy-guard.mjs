import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * O ERP usa migrações SQL-first em db/migrations.
 * Prisma migrate deploy é uma ferramenta auxiliar apenas para ambientes
 * descartáveis/isolados; nunca pode ser disparada pelo atalho db:deploy em
 * produção. O opt-in explícito evita execução acidental em desenvolvimento.
 */
export function avaliarPrismaDeploy(env = process.env) {
  if (String(env.NODE_ENV || '').trim().toLowerCase() === 'production') {
    return { permitido: false, motivo: 'Prisma migrate deploy é proibido em produção; use o fluxo SQL-first aprovado.' };
  }
  if (String(env.ALLOW_PRISMA_MIGRATE_DEPLOY || '').trim() !== 'true') {
    return { permitido: false, motivo: 'Defina ALLOW_PRISMA_MIGRATE_DEPLOY=true somente em um banco descartável/isolado.' };
  }
  const databaseUrl = String(env.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    return { permitido: false, motivo: 'DATABASE_URL é obrigatória para executar Prisma migrate deploy.' };
  }
  let hostname;
  try {
    hostname = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    return { permitido: false, motivo: 'DATABASE_URL precisa ser uma URL PostgreSQL válida.' };
  }
  // O projeto usa SQL-first em produção. Mesmo com opt-in, este atalho só pode
  // atingir bancos locais/isolados; uma variável NODE_ENV manipulada não pode
  // transformar um host remoto (ex.: Neon) em alvo permitido.
  const hostsLocais = new Set(['localhost', '127.0.0.1', '[::1]', 'postgres', 'db', 'database', 'host.docker.internal']);
  if (!hostsLocais.has(hostname)) {
    return { permitido: false, motivo: 'Prisma migrate deploy só pode apontar para PostgreSQL local/isolado; hosts remotos são bloqueados.' };
  }
  return { permitido: true, motivo: '' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const gate = avaliarPrismaDeploy();
  if (!gate.permitido) {
    console.error(`[db:deploy bloqueado] ${gate.motivo}`);
    process.exitCode = 1;
  } else {
    const result = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (result.error) {
      console.error('[db:deploy] Não foi possível iniciar Prisma CLI:', result.error.message);
      process.exitCode = 1;
    } else {
      process.exitCode = result.status ?? 1;
    }
  }
}
