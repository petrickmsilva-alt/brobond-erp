import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { avaliarPrismaDeploy } from './prisma-deploy-guard.mjs';

const guardScript = fileURLToPath(new URL('./prisma-deploy-guard.mjs', import.meta.url));

test('bloqueia Prisma migrate deploy em produção mesmo com opt-in', () => {
  const result = avaliarPrismaDeploy({
    NODE_ENV: 'production',
    ALLOW_PRISMA_MIGRATE_DEPLOY: 'true',
    DATABASE_URL: 'postgres://production.invalid/db',
  });
  assert.equal(result.permitido, false);
  assert.match(result.motivo, /proibido em produção/i);
});

test('bloqueia execução sem opt-in explícito', () => {
  const result = avaliarPrismaDeploy({
    NODE_ENV: 'development',
    DATABASE_URL: 'postgres://localhost/test',
  });
  assert.equal(result.permitido, false);
  assert.match(result.motivo, /ALLOW_PRISMA_MIGRATE_DEPLOY=true/);
});

test('bloqueia execução sem DATABASE_URL', () => {
  const result = avaliarPrismaDeploy({
    NODE_ENV: 'test',
    ALLOW_PRISMA_MIGRATE_DEPLOY: 'true',
  });
  assert.equal(result.permitido, false);
  assert.match(result.motivo, /DATABASE_URL/i);
});

test('bloqueia host remoto mesmo quando NODE_ENV e opt-in tentam liberar', () => {
  const result = avaliarPrismaDeploy({
    NODE_ENV: 'test',
    ALLOW_PRISMA_MIGRATE_DEPLOY: 'true',
    DATABASE_URL: 'postgresql://user:pass@ep-production.neon.tech/neondb',
  });
  assert.equal(result.permitido, false);
  assert.match(result.motivo, /hosts remotos são bloqueados/i);
});

test('permite somente PostgreSQL local/isolado com opt-in e banco definido', () => {
  const result = avaliarPrismaDeploy({
    NODE_ENV: 'test',
    ALLOW_PRISMA_MIGRATE_DEPLOY: 'true',
    DATABASE_URL: 'postgres://localhost/test',
  });
  assert.equal(result.permitido, true);
});

test('atalho npm db:deploy termina antes de invocar Prisma em produção', () => {
  const result = spawnSync(process.execPath, [guardScript], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ALLOW_PRISMA_MIGRATE_DEPLOY: 'true',
      DATABASE_URL: 'postgres://production.invalid/db',
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /db:deploy bloqueado.*proibido em produção/i);
});
