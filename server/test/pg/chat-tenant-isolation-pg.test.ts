// ============================================================================
// CHAT — leitura interna de mensagens com isolamento real no PostgreSQL.
// Prova que a leitura específica devolve o payload do chat somente no tenant
// solicitado, enquanto a listagem genérica da auditoria continua redigindo dados.
// ============================================================================
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

if (!process.env.DATABASE_URL) {
  throw new Error('chat-tenant-isolation-pg.test.ts exige DATABASE_URL e PostgreSQL real.');
}

process.env.NODE_ENV = 'test';
const { migrate, query } = await import('../../src/db');
const { getStore } = await import('../../src/services');
const { RESOURCES } = await import('../../src/resources');

test('PgStore.listChatMessages filtra empresa e mantém auditoria pública redigida', async () => {
  await migrate();
  const store = getStore();
  assert.equal(store.kind, 'postgres', 'a prova deve usar PgStore real');

  const tag = `CHAT-PG-${randomUUID()}`;
  const empresaBRes = await query(
    'INSERT INTO empresas (nome) VALUES ($1) RETURNING id',
    [`Empresa Chat ${tag}`],
  );
  const empresaB = Number(empresaBRes.rows[0]?.id);
  assert.ok(empresaB > 1, 'empresa B criada para a prova');

  await store.audit({
    usuario_id: null,
    usuario: 'chat-pg-test',
    acao: 'criar',
    recurso: 'chat',
    registro_id: 700001,
    descricao: `Mensagem isolada A ${tag}`,
    dados: { de_id: 700001, de_nome: 'A', para_id: 700002, para_nome: 'B', texto: `${tag}-A`, lido: false },
    empresa_id: 1,
  });
  await store.audit({
    usuario_id: null,
    usuario: 'chat-pg-test',
    acao: 'criar',
    recurso: 'chat',
    registro_id: 700001,
    descricao: `Mensagem isolada B ${tag}`,
    dados: { de_id: 700001, de_nome: 'A', para_id: 700002, para_nome: 'B', texto: `${tag}-B`, lido: false },
    empresa_id: empresaB,
  });

  const mensagensA = await store.listChatMessages(1, 100);
  const mensagensB = await store.listChatMessages(empresaB, 100);
  const tagA = mensagensA.filter((m: any) => String(m.dados?.texto || '') === `${tag}-A`);
  const tagB = mensagensB.filter((m: any) => String(m.dados?.texto || '') === `${tag}-B`);
  assert.equal(tagA.length, 1);
  assert.equal(Number(tagA[0].empresa_id), 1);
  assert.equal(tagB.length, 1);
  assert.equal(Number(tagB[0].empresa_id), empresaB);

  const auditoriaPublica = await store.list(RESOURCES.auditoria, {
    page: 1,
    pageSize: 100,
    filter: { recurso: 'chat', empresa_id: 1 },
  });
  assert.ok(auditoriaPublica.rows.every((row: any) => !('dados' in row)), 'payloads continuam ocultos no contrato público da auditoria');
});
