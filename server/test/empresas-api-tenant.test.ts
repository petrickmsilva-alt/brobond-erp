// ============================================================================
// AUDITORIA ADVERSARIAL — administração de vínculos multiempresa.
//
// Um administrador local só administra empresas que constam em sua alçada.
// A consulta de vínculos também precisa ocultar empresas fora desse escopo.
// ============================================================================

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { concederEmpresa, listarEmpresasDoUsuario, revogarEmpresa } = await import('../src/empresasApi');
const { invalidarCacheEmpresas } = await import('../src/empresasAcesso');
const { ADMIN, garantirAdmin, criarAtor, reqDe, resFake, esperarErro } = await import('./_p1util');

await garantirAdmin();

const store = getStore();
const empresaB = await store.insert(RESOURCES.empresas, { nome: 'AUDIT TENANT B' });
const empresaBId = Number(empresaB.id);
const adminA = { ...ADMIN, empresa_id: 1, empresas: [1] };
const adminComAcessoB = { ...ADMIN, empresa_id: 1, empresas: [1, empresaBId] };
const adminConsolidado = { ...adminComAcessoB, pode_consolidar: true, consolidar: true };

const usuarioA = await criarAtor(1, 'operador');
const usuarioB = await criarAtor(empresaBId, 'operador');

async function vincular(usuarioId: number, empresaId: number) {
  await store.insert(RESOURCES.usuario_empresas, { usuario_id: usuarioId, empresa_id: empresaId });
  invalidarCacheEmpresas(usuarioId);
}

async function chamar(handler: (req: any, res: any) => Promise<unknown>, req: any) {
  const { res, saida } = resFake();
  await handler(req, res);
  return saida.json;
}

test('admin da A não concede acesso à B', async () => {
  await esperarErro(
    () => concederEmpresa(reqDe({ empresa_id: empresaBId }, { params: { id: String(usuarioA.id) }, user: adminA }), resFake().res),
    403
  );
  const link = await store.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioA.id, empresa_id: empresaBId });
  assert.equal(link, null);
});

test('admin da A não revoga acesso existente à B', async () => {
  await vincular(usuarioA.id, empresaBId);
  await esperarErro(
    () => revogarEmpresa(reqDe({}, { params: { id: String(usuarioA.id), empresaId: String(empresaBId) }, user: adminA }), resFake().res),
    403
  );
  const link = await store.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioA.id, empresa_id: empresaBId });
  assert.ok(link, 'o vínculo da Empresa B deve permanecer intacto');
});

test('admin da A não consulta usuário exclusivo da B nem seus vínculos', async () => {
  await esperarErro(
    () => listarEmpresasDoUsuario(reqDe({}, { params: { id: String(usuarioB.id) }, user: adminA }), resFake().res),
    404
  );
});

test('admin da A vê apenas os vínculos do usuário que pertencem à A', async () => {
  await vincular(usuarioA.id, empresaBId);
  const data = await chamar(
    listarEmpresasDoUsuario,
    reqDe({}, { params: { id: String(usuarioA.id) }, user: adminA })
  );
  assert.equal(data.empresa_padrao, 1);
  assert.deepEqual(data.empresas.map((x: any) => x.id), [1]);
  assert.equal(data.empresas.some((x: any) => x.id === empresaBId), false);
  assert.equal(data.pode_consolidar, null, 'privilégio global não é exposto fora da visão consolidada');
});

test('admin pode conceder acesso dentro da própria empresa', async () => {
  await chamar(
    concederEmpresa,
    reqDe({ empresa_id: 1 }, { params: { id: String(usuarioB.id) }, user: adminA })
  );
  const link = await store.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioB.id, empresa_id: 1 });
  assert.ok(link, 'a concessão dentro do tenant autorizado deve funcionar');
});

test('admin com acesso explícito à B pode administrar B sem ativar consolidação', async () => {
  await chamar(
    concederEmpresa,
    reqDe({ empresa_id: empresaBId }, { params: { id: String(usuarioA.id) }, user: adminComAcessoB })
  );
  const link = await store.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioA.id, empresa_id: empresaBId });
  assert.ok(link);
  await chamar(
    revogarEmpresa,
    reqDe({}, { params: { id: String(usuarioA.id), empresaId: String(empresaBId) }, user: adminComAcessoB })
  );
  const removido = await store.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioA.id, empresa_id: empresaBId });
  assert.equal(removido, null);
});

test('admin consolidado pode administrar B quando a concessão está explícita', async () => {
  await chamar(
    concederEmpresa,
    reqDe({ empresa_id: empresaBId }, { params: { id: String(usuarioB.id) }, user: adminConsolidado })
  );
  const link = await store.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioB.id, empresa_id: empresaBId });
  assert.ok(link);
});
