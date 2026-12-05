// ============================================================================
// SEGURANÇA MULTIEMPRESA — administração das concessões de acesso.
// Um administrador local não pode conceder, revogar ou inspecionar vínculos
// de usuários de outro tenant. Operações entre empresas exigem privilégio de
// consolidação e ativação explícita da visão consolidada.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { invalidarCacheEmpresas } = await import('../src/empresasAcesso');
const { createRecord, getStore } = await import('../src/services');
const {
  listarEmpresasDoUsuario,
  concederEmpresa,
  revogarEmpresa,
  configurarAlcadaCompra,
} = await import('../src/empresasApi');
const { ADMIN, garantirAdmin, reqDe, chamar, esperarErro } = await import('./_p1util');

test('administração de concessões respeita o tenant do administrador e exige consolidação explícita para cruzar empresas', async () => {
  await garantirAdmin();
  const s = getStore();

  const empresaB = await createRecord(RESOURCES.empresas, { nome: `TENANT B ${Date.now()}` }, ADMIN);
  const empresaBId = Number(empresaB.id);

  const adminA = { ...ADMIN, empresa_id: 1, empresas: [1] };
  const adminConsolidado = {
    ...ADMIN,
    empresa_id: 1,
    empresa_sessao: 1,
    empresas: [1, empresaBId],
    pode_consolidar: true,
    consolidar: true,
  };
  const adminSemAtivacao = {
    ...adminConsolidado,
    consolidar: false,
  };

  const usuarioA = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Usuário Tenant A', email: `tenant-a-${Date.now()}@test.local`, perfil: 'gerente', ativo: true },
    adminA
  );
  const usuarioAId = Number(usuarioA.id);
  await s.update(RESOURCES.usuarios, usuarioAId, { empresa_id: 1 });

  const usuarioB = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Usuário Tenant B', email: `tenant-b-${Date.now()}@test.local`, perfil: 'gerente', ativo: true },
    { ...ADMIN, empresa_id: empresaBId, empresas: [empresaBId] }
  );
  const usuarioBId = Number(usuarioB.id);
  await s.insert(RESOURCES.usuario_empresas, { usuario_id: usuarioBId, empresa_id: empresaBId });
  invalidarCacheEmpresas(usuarioBId);

  // Admin local não pode nem inspecionar as concessões de um usuário de B.
  await esperarErro(
    () => chamar(listarEmpresasDoUsuario, reqDe({}, { params: { id: usuarioBId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );

  // A flag de consolidação sozinha não basta: a sessão também precisa ativá-la.
  await esperarErro(
    () => chamar(concederEmpresa, reqDe({ empresa_id: empresaBId }, { params: { id: usuarioAId }, user: adminSemAtivacao }), 201),
    403,
    /consolidação autorizada/i
  );

  // Admin A não pode criar uma concessão de acesso a B para usuário algum.
  await esperarErro(
    () => chamar(concederEmpresa, reqDe({ empresa_id: empresaBId }, { params: { id: usuarioAId }, user: adminA }), 201),
    403,
    /consolidação autorizada/i
  );
  assert.equal(
    (await s.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioAId, empresa_id: empresaBId })) ?? null,
    null,
    'a tentativa negada não cria vínculo cross-tenant'
  );

  // A consolidação autorizada permite administrar explicitamente o vínculo B.
  const concedida = await chamar(
    concederEmpresa,
    reqDe({ empresa_id: empresaBId }, { params: { id: usuarioAId }, user: adminConsolidado }),
    201
  );
  assert.equal(concedida.empresa_id, empresaBId);

  // Admin local não pode revogar o vínculo de B nem alterar sua alçada.
  await esperarErro(
    () => chamar(revogarEmpresa, reqDe({}, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminA })),
    403,
    /consolidação autorizada/i
  );
  await esperarErro(
    () => chamar(configurarAlcadaCompra, reqDe({ limite_aprovacao_compra: 5000 }, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminA })),
    403,
    /consolidação autorizada/i
  );

  // A listagem local oculta vínculos de empresas fora do escopo do administrador.
  const listaLocal = await chamar(listarEmpresasDoUsuario, reqDe({}, { params: { id: usuarioAId }, user: adminA }));
  assert.ok(listaLocal.empresas.some((e: any) => Number(e.id) === 1));
  assert.ok(!listaLocal.empresas.some((e: any) => Number(e.id) === empresaBId));

  // Visão consolidada explicitamente ativada permite consultar e administrar B.
  const listaGlobal = await chamar(listarEmpresasDoUsuario, reqDe({}, { params: { id: usuarioAId }, user: adminConsolidado }));
  assert.ok(listaGlobal.empresas.some((e: any) => Number(e.id) === empresaBId));

  const alcada = await chamar(
    configurarAlcadaCompra,
    reqDe({ limite_aprovacao_compra: 5000 }, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminConsolidado })
  );
  assert.equal(Number(alcada.limite_aprovacao_compra), 5000);

  await chamar(revogarEmpresa, reqDe({}, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminConsolidado }));
  assert.equal(
    await s.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioAId, empresa_id: empresaBId }),
    null,
    'a operação autorizada revoga somente o vínculo selecionado'
  );
});
