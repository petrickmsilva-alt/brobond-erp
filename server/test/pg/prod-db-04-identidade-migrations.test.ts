// ============================================================================
// MIGRATION FORENSICS — reconciliação real do prefixo 0121 em PostgreSQL.
// Prova:
//   (a) banco novo aplica 0143 e 0144 normalmente;
//   (b) reboot não reaplica migrations;
//   (c) banco legado que nunca aplicou a migration de performance executa 0144;
//   (d) banco com o nome antigo 0121_perf copia seu aplicado_em para 0144 antes
//       de o runner alcançar o arquivo renomeado, sem reexecutar o DDL.
// Roda no job testes-postgres; sem DATABASE_URL falha (skip não é aprovação).
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, cpSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MIGRATIONS_DIR,
  aplicarArquivo,
  aplicarCadeia,
  BOOTSTRAP_FILE,
  conectar,
  criarBancoDescartavel,
  destruirBancoDescartavel,
  migrationsRegistradas,
  nomesDasMigrations,
  rodarBoot,
} from './_boot-harness';

if (!process.env.DATABASE_URL) {
  throw new Error('pg/prod-db-04-identidade-migrations.test.ts exige DATABASE_URL e PostgreSQL real; não é permitido pular esta prova.');
}

const PERF = '0144_perf_busca_trigram_e_listagens.sql';
const LEGACY_PERF = '0121_perf_busca_trigram_e_listagens.sql';
const OPERATIONAL = '0121_operational_control_plane.sql';
const RECONCILIAR = '0143_reconciliar_identidade_0121_perf.sql';
const quiet = { log() {}, warn() {}, error() {} };

test('PROD-DB-04 (a+b): banco novo aplica 0144 uma vez; reboot não reaplica', async (t) => {
  const banco = await criarBancoDescartavel('ident_novo');
  t.after(() => destruirBancoDescartavel(banco));

  const r = await rodarBoot(banco);
  assert.equal(r.code, 0, `boot deveria sair 0:\n${r.stderr}`);
  assert.equal(r.estado!.status, 'ready');

  const c = await conectar(banco);
  try {
    const registrado = await migrationsRegistradas(c);
    assert.deepEqual(registrado, await nomesDasMigrations());
    assert.ok(registrado.includes(OPERATIONAL) && registrado.includes(PERF) && registrado.includes(RECONCILIAR));
    assert.ok(!registrado.includes(LEGACY_PERF), 'banco novo não deve criar identidade legada');
    const antes = (await c.query('SELECT id, aplicado_em FROM schema_migrations ORDER BY id')).rows;
    await c.end();

    const r2 = await rodarBoot(banco);
    assert.equal(r2.code, 0);
    assert.equal(r2.estado!.status, 'ready');

    const c2 = await conectar(banco);
    const depois = (await c2.query('SELECT id, aplicado_em FROM schema_migrations ORDER BY id')).rows;
    await c2.end();
    assert.equal(depois.length, antes.length);
    for (let i = 0; i < antes.length; i++) {
      assert.equal(String(depois[i].aplicado_em), String(antes[i].aplicado_em), `reboot não pode reaplicar ${antes[i].id}`);
    }
  } finally {
    await c.end().catch(() => undefined);
  }
});

test('PROD-DB-04 (c): banco legado sem 0121_perf recebe 0144 normalmente', async (t) => {
  const banco = await criarBancoDescartavel('ident_legado_sem_perf');
  t.after(() => destruirBancoDescartavel(banco));

  const c = await conectar(banco);
  await aplicarArquivo(c, readFileSync(BOOTSTRAP_FILE, 'utf8'));
  const aplicadas = await aplicarCadeia(c, OPERATIONAL);
  assert.ok(aplicadas.includes(OPERATIONAL));
  assert.ok(!aplicadas.includes(PERF));
  await c.end();

  const r = await rodarBoot(banco);
  assert.equal(r.code, 0, `boot deveria sair 0:\n${r.stderr}`);
  assert.equal(r.estado!.status, 'ready');

  const c2 = await conectar(banco);
  const registrado = await migrationsRegistradas(c2);
  assert.deepEqual(registrado, await nomesDasMigrations());
  assert.ok(registrado.includes(PERF));
  assert.ok(!registrado.includes(LEGACY_PERF));
  await c2.end();
});

test('PROD-DB-04 (d): banco com 0121_perf aplicado preserva timestamp e não reexecuta ao renomear para 0144', async (t) => {
  const banco = await criarBancoDescartavel('ident_alias_producao');
  t.after(() => destruirBancoDescartavel(banco));

  // Simula o histórico observado em produção: cadeia completa até 0142,
  // incluindo a migration de performance registrada pelo nome antigo.
  const dirLegado = mkdtempSync(path.join(os.tmpdir(), 'mig-legacy-0121-'));
  t.after(() => rmSync(dirLegado, { recursive: true, force: true }));
  for (const arquivo of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))) {
    if (arquivo === RECONCILIAR || arquivo === PERF) continue;
    cpSync(path.join(MIGRATIONS_DIR, arquivo), path.join(dirLegado, arquivo));
  }
  cpSync(path.join(MIGRATIONS_DIR, PERF), path.join(dirLegado, LEGACY_PERF));

  const c = await conectar(banco);
  await aplicarArquivo(c, readFileSync(BOOTSTRAP_FILE, 'utf8'));
  const { aplicarMigrationsVersionadas } = await import('../../src/db');
  await aplicarMigrationsVersionadas(c, { migrationsDir: dirLegado, logger: quiet });
  const legado = (await c.query('SELECT aplicado_em FROM schema_migrations WHERE id=$1', [LEGACY_PERF])).rows[0];
  assert.ok(legado, 'a identidade antiga precisa existir antes da reconciliação');
  await c.end();

  const r = await rodarBoot(banco);
  assert.equal(r.code, 0, `boot deveria sair 0:\n${r.stderr}`);
  assert.equal(r.estado!.status, 'ready');

  const c2 = await conectar(banco);
  const linhas = (await c2.query(
    'SELECT id, aplicado_em FROM schema_migrations WHERE id = ANY($1::text[]) ORDER BY id',
    [[LEGACY_PERF, PERF, RECONCILIAR]]
  )).rows;
  const antigo = linhas.find((row) => row.id === LEGACY_PERF);
  const novo = linhas.find((row) => row.id === PERF);
  assert.ok(antigo && novo, 'identidades antiga e nova devem permanecer auditáveis');
  assert.equal(String(novo.aplicado_em), String(antigo.aplicado_em), '0144 deve herdar o timestamp antigo; não pode executar o DDL novamente');
  assert.ok(linhas.some((row) => row.id === RECONCILIAR), 'a migration de reconciliação deve ficar registrada');

  const esperado = [...(await nomesDasMigrations()), LEGACY_PERF].sort();
  assert.deepEqual(await migrationsRegistradas(c2), esperado);
  await c2.end();
});
