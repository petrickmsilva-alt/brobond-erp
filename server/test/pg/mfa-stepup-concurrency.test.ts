// ============================================================================
// MFA + STEP-UP — concorrência e persistência em PostgreSQL real.
// ============================================================================
// Exige DATABASE_URL. O CI executa este arquivo no job testes-postgres.
// ============================================================================

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

if (!process.env.DATABASE_URL) {
  throw new Error('pg/mfa-stepup-concurrency.test.ts exige DATABASE_URL e PostgreSQL real.');
}

test('código de recuperação MFA só pode ser consumido uma vez sob concorrência', async () => {
  const { migrate, query } = await import('../../src/db');
  await migrate();
  const { getStore } = await import('../../src/services');
  const { gerarLoteCodigos, hashCodigo } = await import('../../src/mfaBackup');
  const store = getStore();
  const email = `mfa-race-${randomUUID()}@brobond.test`;
  const lote = gerarLoteCodigos();
  let userId = 0;
  try {
    const criado = await query<{ id: number }>(
      `INSERT INTO usuarios (nome, email, perfil, ativo, mfa_backup_hashes)
       VALUES ('MFA concurrency test', $1, 'operador', TRUE, $2)
       RETURNING id`,
      [email, JSON.stringify(lote.registro)]
    );
    userId = Number(criado.rows[0].id);
    const hash = hashCodigo(lote.codigos[0]);

    // Várias instâncias/requisições competem pela mesma linha. SELECT FOR UPDATE
    // garante que só uma veja o hash ainda não consumido.
    const resultados = await Promise.all(
      Array.from({ length: 12 }, () => store.consumeMfaBackupCode(userId, hash))
    );
    assert.equal(resultados.filter((n) => n !== null).length, 1, 'exatamente uma requisição consome o código');
    assert.deepEqual(resultados.filter((n) => n !== null), [9], 'o consumo vencedor deixa nove códigos');
    const salvo = await query<{ mfa_backup_hashes: string }>(
      'SELECT mfa_backup_hashes FROM usuarios WHERE id = $1',
      [userId]
    );
    const registro = JSON.parse(salvo.rows[0].mfa_backup_hashes);
    assert.equal(registro.filter((item: any) => item.usado_em).length, 1);
    assert.equal(registro.filter((item: any) => !item.usado_em).length, 9);
  } finally {
    if (userId) await query('DELETE FROM usuarios WHERE id = $1', [userId]);
  }
});

test('TOTP: apenas uma requisição concorrente consome o mesmo passo em PostgreSQL', async () => {
  const { migrate, query } = await import('../../src/db');
  await migrate();
  const { getStore } = await import('../../src/services');
  const store = getStore();
  const email = `totp-race-${randomUUID()}@brobond.test`;
  let userId = 0;
  const passo = Math.floor(Date.now() / 30_000);
  try {
    const criado = await query<{ id: number }>(
      `INSERT INTO usuarios (nome, email, perfil, ativo)
       VALUES ('TOTP replay test', $1, 'admin', TRUE)
       RETURNING id`,
      [email]
    );
    userId = Number(criado.rows[0].id);
    const resultados = await Promise.all(
      Array.from({ length: 12 }, () => store.consumeMfaTotpStep(userId, passo))
    );
    assert.equal(resultados.filter(Boolean).length, 1, 'exatamente uma requisição consome o passo');
    assert.equal(await store.consumeMfaTotpStep(userId, passo), false, 'o mesmo passo não pode ser reutilizado');
    assert.equal(await store.consumeMfaTotpStep(userId, passo + 1), true, 'um passo posterior pode ser consumido');
    assert.equal(await store.consumeMfaTotpStep(userId, passo), false, 'um passo anterior nunca volta a ser válido');
    const salvo = await query<{ mfa_ultimo_passo: string }>(
      'SELECT mfa_ultimo_passo FROM usuarios WHERE id = $1',
      [userId]
    );
    assert.equal(Number(salvo.rows[0]?.mfa_ultimo_passo), passo + 1);
  } finally {
    if (userId) await query('DELETE FROM usuarios WHERE id = $1', [userId]);
  }
});

test('step-up persiste por sessão, é visível fora do processo e respeita revogação/expiração', async () => {
  const { migrate, query } = await import('../../src/db');
  await migrate();
  const { getStore } = await import('../../src/services');
  const store = getStore();
  const email = `stepup-${randomUUID()}@brobond.test`;
  let userId = 0;
  const sid = randomUUID().replace(/-/g, '');
  try {
    const criado = await query<{ id: number }>(
      `INSERT INTO usuarios (nome, email, perfil, ativo)
       VALUES ('Step-up persistence test', $1, 'admin', TRUE)
       RETURNING id`,
      [email]
    );
    userId = Number(criado.rows[0].id);
    await store.criarSessao({
      id: sid,
      usuario_id: userId,
      expira_em: new Date(Date.now() + 60 * 60_000).toISOString(),
      ip: null,
      user_agent: 'postgres-stepup-test',
    });
    const ate = new Date(Date.now() + 5 * 60_000).toISOString();
    assert.equal(await store.setSessionReauth(userId, sid, ate), true);
    assert.equal(await store.hasSessionReauth(userId, sid), true);

    // Simula outra instância lendo diretamente o estado durável no PostgreSQL.
    const deOutraConexao = await query<{ valido: boolean }>(
      `SELECT (reauth_valid_until > now() AND revogada_em IS NULL AND expira_em > now()) AS valido
       FROM sessoes WHERE id = $1 AND usuario_id = $2`,
      [sid, userId]
    );
    assert.equal(deOutraConexao.rows[0]?.valido, true);

    assert.equal(await store.setSessionReauth(userId + 1, sid, ate), false, 'não pode vincular step-up a outro usuário');
    assert.equal(await store.setSessionReauth(userId, sid, new Date(Date.now() - 1000).toISOString()), true);
    assert.equal(await store.hasSessionReauth(userId, sid), false, 'step-up expirado não autoriza');
    assert.equal(await store.setSessionReauth(userId, sid, ate), true);
    assert.equal(await store.revogarSessao(sid), true);
    assert.equal(await store.hasSessionReauth(userId, sid), false, 'revogar sessão também revoga step-up');
  } finally {
    await query('DELETE FROM sessoes WHERE id = $1', [sid]).catch(() => undefined);
    if (userId) await query('DELETE FROM usuarios WHERE id = $1', [userId]);
  }
});
