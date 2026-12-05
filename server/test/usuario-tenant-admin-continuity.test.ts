import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { exigirPreservarAdministradoresGlobais, exigirPreservarUltimoAdminConsolidado } = await import('../src/usuarioTenant');
const { garantirAdmin } = await import('./_p1util');

async function novoAdmin(podeConsolidar: boolean, extra: Record<string, unknown> = {}) {
  return getStore().insert(RESOURCES.usuarios, {
    nome: 'Admin continuidade',
    email: 'continuidade-' + randomUUID() + '@brobond.test',
    perfil: 'admin',
    ativo: true,
    empresa_id: 1,
    pode_consolidar: podeConsolidar,
    bloqueio_manual: false,
    ...extra,
  });
}

/** Isola o conjunto elegível sem deixar administradores criados por outros testes como substitutos. */
async function isolarAdministradores(store: any, patch: Record<string, unknown>, preservarIds: number[] = []) {
  const lista = await store.list(RESOURCES.usuarios, { page: 1, pageSize: 50000, filter: { perfil: 'admin' } });
  const preservar = new Set(preservarIds);
  const snapshot = lista.rows.map((row: any) => ({
    id: Number(row.id),
    empresa_id: row.empresa_id,
    pode_consolidar: row.pode_consolidar,
  }));
  for (const row of snapshot) {
    if (!preservar.has(row.id)) await store.update(RESOURCES.usuarios, row.id, patch);
  }
  return async () => {
    for (const row of snapshot) {
      if (preservar.has(row.id)) continue;
      await store.update(RESOURCES.usuarios, row.id, {
        empresa_id: row.empresa_id,
        pode_consolidar: row.pode_consolidar,
      });
    }
  };
}

test('preserva o último administrador de escrita da empresa-raiz', async () => {
  await garantirAdmin();
  const store = getStore();
  const restaurarAdmins = await isolarAdministradores(store, { empresa_id: 2, pode_consolidar: false });
  const alvoRaiz = await novoAdmin(false);
  try {
    await assert.rejects(
      () => exigirPreservarAdministradoresGlobais(store, alvoRaiz, { ativo: false }),
      (error: any) => error?.status === 400 && /único administrador da empresa-raiz/i.test(error.message),
    );
  } finally {
    await store.remove(RESOURCES.usuarios, Number(alvoRaiz.id)).catch(() => undefined);
    await restaurarAdmins();
  }
});

test('administrador-raiz expirado não conta como substituto de escrita', async () => {
  await garantirAdmin();
  const store = getStore();
  const adminBase = await store.findOneWhere(RESOURCES.usuarios, { email: 'admin-p1@brobond.test' });
  assert.ok(adminBase);
  const expiracaoOriginal = adminBase.acesso_expira_em ?? null;
  const restaurarAdmins = await isolarAdministradores(
    store,
    { empresa_id: 2, pode_consolidar: false },
    [Number(adminBase.id)],
  );
  await store.update(RESOURCES.usuarios, Number(adminBase.id), {
    acesso_expira_em: new Date(Date.now() - 60_000).toISOString(),
  });
  const alvoRaiz = await novoAdmin(false);
  try {
    await assert.rejects(
      () => exigirPreservarAdministradoresGlobais(store, alvoRaiz, { ativo: false }),
      (error: any) => error?.status === 400 && /único administrador da empresa-raiz/i.test(error.message),
    );
  } finally {
    await store.remove(RESOURCES.usuarios, Number(alvoRaiz.id)).catch(() => undefined);
    await store.update(RESOURCES.usuarios, Number(adminBase.id), { acesso_expira_em: expiracaoOriginal });
    await restaurarAdmins();
  }
});

test('administrador com acesso expirado não conta como substituto elegível', async () => {
  await garantirAdmin();
  const store = getStore();
  const restaurarAdmins = await isolarAdministradores(store, { pode_consolidar: false });
  const alvo = await novoAdmin(true);
  const expirado = await novoAdmin(true, { acesso_expira_em: new Date(Date.now() - 60_000).toISOString() });
  try {
    await assert.rejects(
      () => exigirPreservarUltimoAdminConsolidado(store, alvo, { ativo: false }),
      (erro: any) => erro?.status === 400,
    );
  } finally {
    await store.remove(RESOURCES.usuarios, Number(alvo.id)).catch(() => undefined);
    await store.remove(RESOURCES.usuarios, Number(expirado.id)).catch(() => undefined);
    await restaurarAdmins();
  }
});

test('a continuidade revalida o alvo depois do lock, ignorando snapshot obsoleto', async () => {
  await garantirAdmin();
  const store = getStore();
  const restaurarAdmins = await isolarAdministradores(store, { pode_consolidar: false });
  const alvo = await novoAdmin(false);
  const expirado = await novoAdmin(true, { acesso_expira_em: new Date(Date.now() - 60_000).toISOString() });
  const snapshotAntigo = { ...alvo };
  try {
    await store.update(RESOURCES.usuarios, Number(alvo.id), { pode_consolidar: true });
    await assert.rejects(
      () => exigirPreservarUltimoAdminConsolidado(store, snapshotAntigo, { bloqueio_manual: true }),
      (erro: any) => erro?.status === 400,
      'a função deve reler o alvo e não retornar antecipadamente com base no snapshot sem privilégio',
    );
  } finally {
    await store.remove(RESOURCES.usuarios, Number(alvo.id)).catch(() => undefined);
    await store.remove(RESOURCES.usuarios, Number(expirado.id)).catch(() => undefined);
    await restaurarAdmins();
  }
});
