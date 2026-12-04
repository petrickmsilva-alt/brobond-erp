// ============================================================================
// CHAT INTERNO — RBAC E ISOLAMENTO PELA EMPRESA ATIVA.
// ============================================================================
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { sendMessage, listConversas, listMensagens, countNaoLidas } = await import('../src/chat');
const { invalidarCacheEmpresas } = await import('../src/empresasAcesso');

const store = getStore();
let empresaA = 1;
let empresaB = 0;
let atorA: any;
let colegaA: any;
let usuarioB: any;

async function criarUsuario(empresaId: number, nome: string, email: string) {
  const row = await store.insert(RESOURCES.usuarios, {
    nome,
    email,
    perfil: 'operador',
    ativo: true,
    empresa_id: empresaId,
  });
  return {
    id: Number(row.id),
    name: nome,
    perfil: 'operador',
    empresa_id: empresaId,
    empresa_sessao: empresaId,
    empresas: [empresaId],
  };
}

async function conceder(usuarioId: number, empresaId: number) {
  await store.insert(RESOURCES.usuario_empresas, { usuario_id: usuarioId, empresa_id: empresaId });
}

function req(actor: any, userId?: number, texto = 'mensagem de teste') {
  return {
    user: actor,
    params: userId ? { userId: String(userId) } : {},
    body: { texto },
  } as any;
}

function resposta() {
  const state: { status: number; body: any } = { status: 200, body: undefined };
  const res: any = {
    status(code: number) { state.status = code; return res; },
    json(body: unknown) { state.body = body; return res; },
  };
  return { res, state };
}

async function chamar(handler: (req: any, res: any) => Promise<unknown>, request: any) {
  const { res, state } = resposta();
  await handler(request, res);
  return state;
}

before(async () => {
  const padrao = await store.get(RESOURCES.empresas, 1);
  if (!padrao) {
    await store.insert(RESOURCES.empresas, { id: 1, nome: 'BROBOND PADRÃO' });
  }
  const b = await store.insert(RESOURCES.empresas, { nome: `CHAT EMPRESA B ${Date.now()}` });
  empresaB = Number(b.id);

  atorA = await criarUsuario(empresaA, 'Operador A', `chat-a-${Date.now()}@brobond.test`);
  colegaA = await criarUsuario(empresaA, 'Colega A', `chat-colega-${Date.now()}@brobond.test`);
  usuarioB = await criarUsuario(empresaB, 'Operador B', `chat-b-${Date.now()}@brobond.test`);
  // O vínculo padrão do usuário é global à identidade e não faz parte do formulário
  // público do Resource; o fixture replica a coluna interna persistida no PostgreSQL.
  (store as any).table('usuarios').rows.get(usuarioB.id).empresa_id = empresaB;
  await conceder(usuarioB.id, empresaB);

  // Ator e colega têm acesso às duas empresas, mas a sessão atual está em A.
  await conceder(atorA.id, empresaB);
  await conceder(colegaA.id, empresaB);
  atorA.empresas = [empresaA, empresaB];
  colegaA.empresas = [empresaA, empresaB];
});

test('sendMessage bloqueia destinatário que não tem concessão à empresa ativa', async () => {
  await assert.rejects(
    () => chamar(sendMessage, req(atorA, usuarioB.id, 'tentativa cross-tenant')),
    (e: any) => e?.status === 404,
  );
  const mensagens = await store.list(RESOURCES.auditoria, {
    page: 1,
    pageSize: 100,
    filter: { recurso: 'chat' },
  });
  assert.equal(mensagens.rows.some((m: any) => Number(m.registro_id) === usuarioB.id), false);
});

test('sendMessage permite usuário multiempresa quando há concessão explícita ao tenant ativo', async () => {
  await conceder(usuarioB.id, empresaA);
  invalidarCacheEmpresas(usuarioB.id);
  const state = await chamar(sendMessage, req(atorA, usuarioB.id, 'mensagem autorizada na empresa A'));
  assert.equal(state.status, 201);
  const mensagens = await store.list(RESOURCES.auditoria, {
    page: 1,
    pageSize: 100,
    filter: { recurso: 'chat', empresa_id: empresaA },
  });
  assert.ok(mensagens.rows.some((m: any) => Number(m.registro_id) === usuarioB.id));
});

test('sendMessage permite conversa entre usuários com acesso à empresa ativa', async () => {
  const state = await chamar(sendMessage, req(atorA, colegaA.id, 'mensagem da empresa A'));
  assert.equal(state.status, 201);
  const mensagens = await store.list(RESOURCES.auditoria, {
    page: 1,
    pageSize: 100,
    filter: { recurso: 'chat', empresa_id: empresaA },
  });
  assert.ok(mensagens.rows.some((m: any) => Number(m.registro_id) === colegaA.id));
});

test('listagens e contagem do chat não misturam mensagens de outra empresa', async () => {
  await store.audit({
    usuario_id: colegaA.id,
    usuario: colegaA.name,
    acao: 'criar',
    recurso: 'chat',
    registro_id: atorA.id,
    descricao: 'Mensagem recebida em A',
    dados: { de_id: colegaA.id, de_nome: colegaA.name, para_id: atorA.id, para_nome: atorA.name, texto: 'somente A', lido: false },
    empresa_id: empresaA,
  });
  await store.audit({
    usuario_id: colegaA.id,
    usuario: colegaA.name,
    acao: 'criar',
    recurso: 'chat',
    registro_id: atorA.id,
    descricao: 'Mensagem recebida em B',
    dados: { de_id: colegaA.id, de_nome: colegaA.name, para_id: atorA.id, para_nome: atorA.name, texto: 'somente B', lido: false },
    empresa_id: empresaB,
  });

  const publicas = await store.list(RESOURCES.auditoria, {
    page: 1,
    pageSize: 100,
    filter: { recurso: 'chat', empresa_id: empresaA },
  });
  assert.ok(publicas.rows.every((m: any) => !('dados' in m)), 'listagem pública da auditoria continua ocultando payloads');
  const brutas = await store.listChatMessages(empresaA, 100);
  const pares = brutas.filter((m: any) => {
    const d = m.dados || {};
    return (Number(d.de_id) === atorA.id && Number(d.para_id) === colegaA.id)
      || (Number(d.de_id) === colegaA.id && Number(d.para_id) === atorA.id);
  });
  assert.equal(pares.length, 2, `auditoria bruta do tenant A: ${JSON.stringify({ empresaA, ator: atorA.id, colega: colegaA.id, rows: brutas.map((m: any) => ({ empresa_id: m.empresa_id, recurso: m.recurso, dados: m.dados })) })}`);
  const mensagens = await chamar(listMensagens, req(atorA, colegaA.id));
  assert.equal(mensagens.body.length, 2, 'uma mensagem enviada em A e uma recebida em A');
  assert.ok(mensagens.body.every((m: any) => m.texto !== 'somente B'));

  const conversas = await chamar(listConversas, req(atorA));
  assert.equal(conversas.body.length, 2, 'as duas conversas existentes na empresa A aparecem');
  assert.ok(conversas.body.some((item: any) => item.com_usuario_id === colegaA.id && item.com_usuario === colegaA.name));

  const naoLidas = await chamar(countNaoLidas, req(atorA));
  assert.equal(naoLidas.body.count, 1, 'somente a mensagem recebida na empresa A entra na contagem');
});
