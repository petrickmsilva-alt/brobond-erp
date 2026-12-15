import test from 'node:test';
import assert from 'node:assert/strict';

import {
  adminBackup,
  adminBackupXlsx,
  backupInfo,
  exigirBackupGlobal,
  colunasSegurasParaXlsx,
  listarTodasAsLinhasParaXlsx,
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

test('XLSX exclui hashes e segredos mesmo quando o recurso os declara como texto', () => {
  const campos = colunasSegurasParaXlsx([
    { name: 'nome', type: 'text' },
    { name: 'token_hash', type: 'text' },
    { name: 'lease_token_hash', type: 'text' },
    { name: 'secret_hash', type: 'text' },
    { name: 'access_token', type: 'text' },
    { name: 'senha_hash', type: 'text' },
    { name: 'token_prefix', type: 'text' },
    { name: 'imagem', type: 'images' },
    { name: 'senha', type: 'password' },
    { name: 'campo_virtual', type: 'text', virtual: true },
  ]);
  assert.deepEqual(campos.map((campo) => campo.name), ['nome', 'token_prefix']);
});

test('XLSX pagina todas as linhas sem truncar depois da primeira página', async () => {
  const total = 2_501;
  const storeFake = {
    async list(_resource: any, params: { page: number; pageSize: number }) {
      const inicio = (params.page - 1) * params.pageSize;
      const rows = Array.from({ length: Math.max(0, Math.min(params.pageSize, total - inicio)) }, (_, i) => ({ id: inicio + i + 1 }));
      return { rows, total, page: params.page, pageSize: params.pageSize };
    },
  };
  const rows = await listarTodasAsLinhasParaXlsx(storeFake as any, {} as any);
  assert.equal(rows.length, total);
  assert.equal(rows[0].id, 1);
  assert.equal(rows.at(-1)?.id, total);
});
