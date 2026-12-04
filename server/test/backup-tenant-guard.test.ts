import test from 'node:test';
import assert from 'node:assert/strict';

import {
  adminBackup,
  adminBackupXlsx,
  backupInfo,
  exigirBackupGlobal,
} from '../src/backup';

const adminA = {
  id: 101,
  name: 'Admin A',
  email: 'admin-a@example.test',
  perfil: 'admin' as const,
  empresa_id: 10,
  empresas: [10],
};

const adminConsolidado = {
  ...adminA,
  pode_consolidar: true,
  empresas: [10, 20],
  consolidar: true,
};

function request(user: unknown) {
  return { user } as any;
}

function resposta() {
  return {
    setHeader() { return this; },
    end() { return this; },
    json() { return this; },
  } as any;
}

function proibido(fn: () => unknown) {
  assert.throws(fn, (error: any) => error?.status === 403);
}

test('backup integral não é autorizado apenas pelo perfil admin da empresa ativa', () => {
  proibido(() => exigirBackupGlobal(adminA as any));
});

test('backup integral exige privilégio de consolidação E ativação explícita na sessão', () => {
  proibido(() => exigirBackupGlobal({ ...adminA, pode_consolidar: true, empresas: [10, 20] } as any));
  proibido(() => exigirBackupGlobal({ ...adminA, consolidar: true, empresas: [10, 20] } as any));
  assert.equal(exigirBackupGlobal(adminConsolidado as any).consolidado, true);
});

test('backup integral não aceita gerente nem identidade de emergência', () => {
  proibido(() => exigirBackupGlobal({ ...adminConsolidado, perfil: 'gerente' } as any));
  proibido(() => exigirBackupGlobal({ ...adminConsolidado, id: 0 } as any));
});

test('as três rotas de backup bloqueiam tenant admin antes de acessar dados globais', async () => {
  const req = request(adminA);
  await assert.rejects(() => adminBackup(req, resposta()), (error: any) => error?.status === 403);
  await assert.rejects(() => adminBackupXlsx(req, resposta()), (error: any) => error?.status === 403);
  await assert.rejects(() => backupInfo(req, resposta()), (error: any) => error?.status === 403);
});
