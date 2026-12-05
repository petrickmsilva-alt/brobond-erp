import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { revogarEmpresa } = await import('../src/empresasApi');
const { empresasDoUsuario, invalidarCacheEmpresas } = await import('../src/empresasAcesso');
const { ADMIN, garantirAdmin, criarAtor, reqDe, esperarErro } = await import('./_p1util');

test('consolidação não autoriza escrita de vínculos e revogação invalida cache antes da auditoria', async () => {
  await garantirAdmin();
  const store = getStore();
  const empresaB = await store.insert(RESOURCES.empresas, { nome: 'Empresa B — revogação', ativo: true });
  const usuario = await criarAtor(1, 'operador');
  await store.insert(RESOURCES.usuario_empresas, {
    usuario_id: Number(usuario.id),
    empresa_id: Number(empresaB.id),
  });
  invalidarCacheEmpresas(Number(usuario.id));

  const adminConsolidado = {
    ...ADMIN,
    perfil: 'admin' as const,
    empresa_id: 1,
    empresa_sessao: 1,
    empresas: [1, Number(empresaB.id)],
    pode_consolidar: true,
    consolidar: true,
  };
  await esperarErro(
    () => revogarEmpresa(
      reqDe({}, { params: { id: usuario.id, empresaId: empresaB.id }, user: adminConsolidado }),
      { json: () => undefined } as any,
    ),
    403,
    /consolidação é somente leitura/i,
  );

  const antes = await empresasDoUsuario(Number(usuario.id), 1);
  assert.ok(antes.includes(Number(empresaB.id)), 'o vínculo existe e foi carregado no cache');

  const adminRaiz = {
    ...ADMIN,
    perfil: 'admin' as const,
    empresa_id: 1,
    empresa_sessao: 1,
    empresas: [1, Number(empresaB.id)],
    pode_consolidar: false,
    consolidar: false,
  };
  const auditOriginal = store.audit.bind(store);
  store.audit = async () => { throw new Error('auditoria indisponível no teste'); };
  try {
    await assert.rejects(
      () => revogarEmpresa(
        reqDe({}, { params: { id: usuario.id, empresaId: empresaB.id }, user: adminRaiz }),
        { json: () => undefined } as any,
      ),
      /auditoria indisponível no teste/,
    );
  } finally {
    store.audit = auditOriginal;
  }

  const depois = await empresasDoUsuario(Number(usuario.id), 1);
  assert.ok(!depois.includes(Number(empresaB.id)), 'o cache não pode preservar a concessão depois da remoção, mesmo com falha na auditoria');
  const vinculo = await store.findOneWhere(RESOURCES.usuario_empresas, {
    usuario_id: Number(usuario.id),
    empresa_id: Number(empresaB.id),
  });
  assert.equal(vinculo, null, 'a revogação persistiu no banco');
});
