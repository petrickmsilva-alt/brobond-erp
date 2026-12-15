import { test } from 'node:test';
import assert from 'node:assert/strict';
import { avaliarPrismaDeploy } from './prisma-deploy-guard.mjs';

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

test('permite somente ambiente não produtivo com opt-in e banco definido', () => {
  const result = avaliarPrismaDeploy({
    NODE_ENV: 'test',
    ALLOW_PRISMA_MIGRATE_DEPLOY: 'true',
    DATABASE_URL: 'postgres://localhost/test',
  });
  assert.equal(result.permitido, true);
});
