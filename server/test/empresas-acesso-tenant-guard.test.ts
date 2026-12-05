// ============================================================================
// SEGURANÇA MULTIEMPRESA — administração das concessões de acesso.
// Um administrador local não pode conceder, revogar ou inspecionar vínculos
// de usuários de outro tenant. Consolidação autoriza somente leitura; escrita
// entre empresas exige administrador da empresa-raiz e autorização explícita.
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

  const empresaA = await createRecord(RESOURCES.empresas, { nome: `TENANT A ${Date.now()}` }, ADMIN);
  const empresaAId = Number(empresaA.id);
  const empresaB = await createRecord(RESOURCES.empresas, { nome: `TENANT B ${Date.now()}` }, ADMIN);
  const empresaBId = Number(empresaB.id);

  const adminA = { ...ADMIN, perfil: 'admin' as const, empresa_id: empresaAId, empresa_sessao: empresaAId, empresas: [empresaAId], pode_consolidar: false, consolidar: false };
  const adminConsolidado = {
    ...ADMIN,
    perfil: 'admin' as const,
    empresa_id: empresaAId,
    empresa_sessao: empresaAId,
    empresas: [1, empresaAId, empresaBId],
    pode_consolidar: true,
    consolidar: true,
  };
  const adminSemAtivacao = { ...adminConsolidado, consolidar: false };
  const adminRaiz = {
    ...ADMIN,
    perfil: 'admin' as const,
    empresa_id: 1,
    empresa_sessao: 1,
    empresas: [1, empresaAId, empresaBId],
    pode_consolidar: false,
    consolidar: false,
  };

  const usuarioA = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Usuário Tenant A', email: `tenant-a-${Date.now()}@test.local`, perfil: 'gerente', ativo: true },
    adminA
  );
  const usuarioAId = Number(usuarioA.id);
  await s.update(RESOURCES.usuarios, usuarioAId, { empresa_id: empresaAId });

  const usuarioB = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Usuário Tenant B', email: `tenant-b-${Date.now()}@test.local`, perfil: 'gerente', ativo: true },
    { ...ADMIN, empresa_id: empresaBId, empresas: [empresaBId] }
  );
  const usuarioBId = Number(usuarioB.id);
  await s.update(RESOURCES.usuarios, usuarioBId, { empresa_id: empresaBId, perfil: 'admin', pode_consolidar: true });
  await s.insert(RESOURCES.usuario_empresas, { usuario_id: usuarioBId, empresa_id: empresaBId });
  invalidarCacheEmpresas(usuarioBId);

  // Admin local não pode nem inspecionar as concessões de um usuário de B.
  await esperarErro(
    () => chamar(listarEmpresasDoUsuario, reqDe({}, { params: { id: usuarioBId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );

  // Um administrador com acesso aos dois tenants, mas sem autoridade da raiz,
  // não pode gravar vínculos cross-tenant só por possuir pode_consolidar.
  await esperarErro(
    () => chamar(concederEmpresa, reqDe({ empresa_id: empresaBId }, { params: { id: usuarioAId }, user: adminSemAtivacao }), 201),
    403,
    /administrador da empresa-raiz/i
  );

  // Admin A local não pode criar uma concessão de acesso a B.
  await esperarErro(
    () => chamar(concederEmpresa, reqDe({ empresa_id: empresaBId }, { params: { id: usuarioAId }, user: adminA }), 201),
    404,
    /Empresa não encontrada/i
  );
  assert.equal(
    (await s.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioAId, empresa_id: empresaBId })) ?? null,
    null,
    'a tentativa negada não cria vínculo cross-tenant'
  );

  // A visão consolidada é somente leitura, mesmo com todas as empresas autorizadas.
  await esperarErro(
    () => chamar(concederEmpresa, reqDe({ empresa_id: empresaBId }, { params: { id: usuarioAId }, user: adminConsolidado }), 201),
    403,
    /consolidação é somente leitura/i
  );

  // Escrita cross-tenant é uma autoridade separada, reservada ao admin da raiz.
  const concedida = await chamar(
    concederEmpresa,
    reqDe({ empresa_id: empresaBId }, { params: { id: usuarioAId }, user: adminRaiz }),
    201
  );
  assert.equal(concedida.empresa_id, empresaBId);

  // Admin local não pode revogar o vínculo de B nem alterar sua alçada.
  await esperarErro(
    () => chamar(revogarEmpresa, reqDe({}, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminA })),
    404,
    /Empresa não encontrada/i
  );
  await esperarErro(
    () => chamar(configurarAlcadaCompra, reqDe({ limite_aprovacao_compra: 5000 }, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminA })),
    404,
    /Empresa não encontrada/i
  );

  // A conta agora é compartilhada por A e B; admin local não pode consultar
  // nem administrar metadados globais dessa identidade.
  await esperarErro(
    () => chamar(listarEmpresasDoUsuario, reqDe({}, { params: { id: usuarioAId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );

  // Visão consolidada permite consultar os vínculos autorizados, mas não gravar.
  const listaGlobal = await chamar(listarEmpresasDoUsuario, reqDe({}, { params: { id: usuarioAId }, user: adminConsolidado }));
  assert.ok(listaGlobal.empresas.some((e: any) => Number(e.id) === empresaBId));
  await esperarErro(
    () => chamar(configurarAlcadaCompra, reqDe({ limite_aprovacao_compra: 5000 }, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminConsolidado })),
    403,
    /consolidação é somente leitura/i
  );
  await esperarErro(
    () => chamar(revogarEmpresa, reqDe({}, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminConsolidado })),
    403,
    /consolidação é somente leitura/i
  );

  const alcada = await chamar(
    configurarAlcadaCompra,
    reqDe({ limite_aprovacao_compra: 5000 }, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminRaiz })
  );
  assert.equal(Number(alcada.limite_aprovacao_compra), 5000);

  await chamar(revogarEmpresa, reqDe({}, { params: { id: usuarioAId, empresaId: empresaBId }, user: adminRaiz }));
  assert.equal(
    await s.findOneWhere(RESOURCES.usuario_empresas, { usuario_id: usuarioAId, empresa_id: empresaBId }),
    null,
    'a operação autorizada revoga somente o vínculo selecionado'
  );
});
