// ============================================================================
// OAuth 2.1 — revogação de conta em PostgreSQL real.
//
// Prova que a alteração de estado + revogação global é atômica no banco
// compartilhado, e que access/refresh tokens observados por outra operação
// deixam de funcionar após o commit (sem cache local de identidade).
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const skip = process.env.DATABASE_URL ? false : 'requer DATABASE_URL e PostgreSQL real';

test('OAuth PG: bloqueio e revogação transacional invalidam access e refresh tokens', { skip }, async () => {
  process.env.NODE_ENV = 'test';
  const { migrate, query } = await import('../../src/db');
  await migrate();
  const { getStore } = await import('../../src/services');
  const { RESOURCES } = await import('../../src/resources');
  const { emitirAccessToken, emitirRefreshToken, validarAccessToken, trocarRefreshToken, revogarTudoDoUsuario } =
    await import('../../../modules/operational-control/oauth/tokens');
  const { SCOPES } = await import('../../../modules/operational-control/domain/scopes');

  const store = getStore();
  const sufixo = randomUUID();
  const usuario = await store.insert(RESOURCES.usuarios, {
    nome: 'OAuth PG revocation',
    email: `oauth-pg-${sufixo}@brobond.test`,
    perfil: 'admin',
    ativo: true,
    empresa_id: 1,
    senha_hash: 'fixture-hash',
    senha_definida_em: new Date().toISOString(),
    token_versao: 0,
  });
  const usuarioId = Number(usuario.id);
  const cliente = `oauth-pg-${sufixo}`;
  const access = await emitirAccessToken({
    usuarioId,
    empresaId: 1,
    clientId: cliente,
    scopes: [SCOPES.workflowRead],
  });
  const refresh = await emitirRefreshToken({
    usuarioId,
    empresaId: 1,
    clientId: cliente,
    scopes: ['workflow:read'],
  });

  try {
    assert.equal((await validarAccessToken(access.token)).ok, true);

    const revogados = await store.transaction(async (tx) => {
      await store.update(RESOURCES.usuarios, usuarioId, {
        bloqueio_manual: true,
        token_versao: 1,
      }, tx);
      return revogarTudoDoUsuario(usuarioId, tx);
    });

    assert.equal(revogados, 2, 'a transação deve revogar o access e o refresh token');
    assert.equal((await validarAccessToken(access.token)).ok, false, 'access token deve falhar após o commit');
    await assert.rejects(() => trocarRefreshToken(refresh.token, cliente), 'refresh token bloqueado não pode emitir novo par');

    // Reativar não pode ressuscitar tokens assinados com a versão anterior.
    await store.update(RESOURCES.usuarios, usuarioId, { bloqueio_manual: false });
    assert.equal((await validarAccessToken(access.token)).ok, false);
    const linhas = await query(
      `SELECT count(*)::int AS total FROM oauth_tokens WHERE usuario_id = $1 AND revoked_at IS NOT NULL`,
      [usuarioId]
    );
    assert.equal(Number(linhas.rows[0].total), 2);
  } finally {
    await revogarTudoDoUsuario(usuarioId).catch(() => undefined);
  }
});
