// ============================================================================
// SEGURANÇA MULTIEMPRESA — administração de contas e relatórios globais.
// Contas com vínculos em múltiplas empresas não podem ser geridas por um admin
// local, pois sessões, MFA e credenciais são compartilhados entre tenants.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { createRecord, getStore, listRecords, getRecord, updateRecord, deleteRecord } = await import('../src/services');
const { exportarRecurso } = await import('../src/export');
const { escopoDe } = await import('../src/services');
const { construirFichaUsuarioPrintIR } = await import('../src/printTemplates');
const { invalidarCacheEmpresas } = await import('../src/empresasAcesso');
const {
  resumoUsuarios,
  atividadeUsuario,
  sessoesUsuario,
  forcarTrocaSenha,
  obterPoliticaSenha,
  salvarPoliticaSenha,
  certificacaoUsuarios,
} = await import('../src/usuariosAdmin');
const { ADMIN, garantirAdmin, reqDe, chamar, esperarErro } = await import('./_p1util');

test('administração de contas respeita todos os tenants vinculados ao usuário', async () => {
  await garantirAdmin();
  const s = getStore();

  const empresaA = await createRecord(RESOURCES.empresas, { nome: `USERS TENANT A ${Date.now()}` }, ADMIN);
  const empresaAId = Number(empresaA.id);
  const empresaB = await createRecord(RESOURCES.empresas, { nome: `USERS TENANT B ${Date.now()}` }, ADMIN);
  const empresaBId = Number(empresaB.id);
  const empresaC = await createRecord(RESOURCES.empresas, { nome: `USERS TENANT C ${Date.now()}` }, ADMIN);
  const empresaCId = Number(empresaC.id);

  const adminA = { ...ADMIN, perfil: 'admin' as const, empresa_id: empresaAId, empresa_sessao: empresaAId, empresas: [empresaAId], pode_consolidar: false, consolidar: false };
  const adminGlobal = {
    ...ADMIN,
    perfil: 'admin' as const,
    empresa_id: empresaAId,
    empresa_sessao: empresaAId,
    empresas: [empresaAId, empresaBId],
    pode_consolidar: true,
    consolidar: true,
  };

  const usuarioB = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Conta Tenant B', email: `conta-b-${Date.now()}@test.local`, perfil: 'gerente', ativo: true },
    adminA
  );
  const usuarioBId = Number(usuarioB.id);
  await s.update(RESOURCES.usuarios, usuarioBId, { empresa_id: empresaAId, perfil: 'admin', pode_consolidar: true, senha_definida_em: new Date().toISOString(), trocar_senha: false });
  await s.insert(RESOURCES.usuario_empresas, { usuario_id: usuarioBId, empresa_id: empresaBId });
  invalidarCacheEmpresas(usuarioBId);
  await esperarErro(
    () => chamar(atividadeUsuario, reqDe({}, { params: { id: usuarioBId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );

  const usuarioMulti = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Conta Multiempresa', email: `conta-multi-${Date.now()}@test.local`, perfil: 'gerente', ativo: true },
    adminA
  );
  const usuarioMultiId = Number(usuarioMulti.id);
  await s.update(RESOURCES.usuarios, usuarioMultiId, { empresa_id: empresaAId, senha_definida_em: new Date().toISOString(), trocar_senha: false });
  await s.insert(RESOURCES.usuario_empresas, { usuario_id: usuarioMultiId, empresa_id: empresaBId });
  invalidarCacheEmpresas(usuarioMultiId);
  const usuarioExclusivoA = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Conta exclusiva A', email: `conta-exclusiva-a-${Date.now()}@test.local`, perfil: 'operador', ativo: true },
    adminA
  );
  const usuarioExclusivoAId = Number(usuarioExclusivoA.id);
  const adminC = { ...adminA, empresa_id: empresaCId, empresa_sessao: empresaCId, empresas: [empresaCId] };
  const usuarioC = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Conta fora do grupo autorizado', email: `conta-c-${Date.now()}@test.local`, perfil: 'operador', ativo: true },
    adminC
  );
  const usuarioCId = Number(usuarioC.id);

  // Admin local A não consulta ficha/sessões de conta pertencente a B.
  await esperarErro(
    () => chamar(atividadeUsuario, reqDe({}, { params: { id: usuarioBId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );
  await esperarErro(
    () => chamar(sessoesUsuario, reqDe({}, { params: { id: usuarioBId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );

  // Mesmo com empresa padrão A, a conta multiempresa não pode ser administrada
  // por um admin local: credenciais, MFA e sessões são compartilhados.
  await esperarErro(
    () => chamar(atividadeUsuario, reqDe({}, { params: { id: usuarioMultiId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );
  // Ter vínculo com A e B não torna a identidade compartilhada visível sem
  // ativar a consolidação: a resposta continua sendo 404, não um 403 oracle.
  const adminABSemConsolidacao = {
    ...adminA, empresas: [empresaAId, empresaBId], pode_consolidar: false, consolidar: false,
  };
  await esperarErro(
    () => chamar(atividadeUsuario, reqDe({}, { params: { id: usuarioMultiId }, user: adminABSemConsolidacao })),
    404,
    /Usuário não encontrado/i
  );
  await esperarErro(
    () => chamar(forcarTrocaSenha, reqDe({}, { params: { id: usuarioMultiId }, user: adminA })),
    404,
    /Usuário não encontrado/i
  );
  const antes = await s.findOneWhere(RESOURCES.usuarios, { id: usuarioMultiId });
  assert.equal(antes?.trocar_senha, false, 'a tentativa local negada não altera credenciais');

  // O CRUD genérico é outra porta de entrada: listagem, ficha, PUT e DELETE
  // precisam respeitar o mesmo escopo aplicado aos handlers especializados.
  const listaCrudLocal = await listRecords(RESOURCES.usuarios, { page: 1, pageSize: 100, filter: {} } as any, adminA);
  assert.ok(!listaCrudLocal.rows.some((u: any) => Number(u.id) === usuarioBId));
  assert.ok(!listaCrudLocal.rows.some((u: any) => Number(u.id) === usuarioMultiId));
  const listaCrudConsolidada = await listRecords(RESOURCES.usuarios, { page: 1, pageSize: 100, filter: {} } as any, adminGlobal);
  assert.ok(listaCrudConsolidada.rows.some((u: any) => Number(u.id) === usuarioBId));
  assert.ok(listaCrudConsolidada.rows.some((u: any) => Number(u.id) === usuarioMultiId));
  assert.ok(!listaCrudConsolidada.rows.some((u: any) => Number(u.id) === usuarioCId), 'a visão consolidada não lista empresa C fora das permissões');
  await esperarErro(() => getRecord(RESOURCES.usuarios, usuarioCId, adminGlobal), 404, /não encontrado/i);
  await esperarErro(() => getRecord(RESOURCES.usuarios, usuarioBId, adminA), 404, /não encontrado/i);
  await esperarErro(() => getRecord(RESOURCES.usuarios, usuarioMultiId, adminA), 404, /não encontrado/i);
  await esperarErro(() => updateRecord(RESOURCES.usuarios, usuarioMultiId, { cargo: 'alteração indevida' }, adminA), 404, /não encontrado/i);
  await esperarErro(() => deleteRecord(RESOURCES.usuarios, usuarioMultiId, adminA), 404, /não encontrado/i);
  await esperarErro(
    () => construirFichaUsuarioPrintIR(usuarioMultiId, escopoDe(adminA), adminA as any),
    404,
    /não encontrado nesta empresa/i
  );

  // A exportação também não pode contornar a listagem e despejar usuários de B.
  let arquivo = '';
  const respostaExport: any = {
    setHeader: () => respostaExport,
    end: (buffer: any) => { arquivo = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer); return respostaExport; },
  };
  await exportarRecurso({ user: adminA, query: { format: 'csv' }, params: {} } as any, respostaExport, 'usuarios');
  assert.ok(!arquivo.includes(String(usuarioB.email)));
  assert.ok(!arquivo.includes(String(usuarioMulti.email)));

  // Nova conta criada pelo CRUD nasce na empresa ativa, não em empresa escolhida
  // pelo payload nem em um default global acidental.
  const adminB = { ...adminA, empresa_id: empresaBId, empresa_sessao: empresaBId, empresas: [empresaBId] };
  const novoUsuarioB = await createRecord(
    RESOURCES.usuarios,
    { nome: 'Novo usuário B', email: `novo-b-${Date.now()}@test.local`, perfil: 'operador', ativo: true },
    adminB
  );
  assert.equal(Number(novoUsuarioB.empresa_id), empresaBId);

  // Resumo e certificação são relatórios por escopo; a política de senha continua global.
  const resumoLocal = await chamar(resumoUsuarios, reqDe({}, { user: adminA }));
  assert.equal(Number(resumoLocal.totais.total), Number(listaCrudLocal.total));
  const certificacaoLocal = await chamar(certificacaoUsuarios, reqDe({}, { user: adminA }));
  assert.ok(!certificacaoLocal.linhas.some((linha: any) => Number(linha.id) === usuarioBId));
  assert.ok(!certificacaoLocal.linhas.some((linha: any) => Number(linha.id) === usuarioCId));
  await esperarErro(() => chamar(obterPoliticaSenha, reqDe({}, { user: adminA })), 403, /consolidação autorizada ou administrador da empresa-raiz/i);

  // Um usuário pode ter histórico antigo em uma empresa cujo vínculo já foi
  // revogado. A consolidação só pode expor auditoria das empresas ainda
  // permitidas ao ator, não todo o histórico global da identidade.
  const baseTempoAuditoria = Date.now() + 60_000;
  await s.insert(RESOURCES.auditoria, {
    empresa_id: empresaAId, usuario_id: usuarioMultiId, usuario: String(usuarioMulti.email),
    acao: 'login', recurso: 'usuarios', registro_id: usuarioMultiId,
    descricao: 'Evento permitido no tenant A', data: new Date(baseTempoAuditoria + 100).toISOString(),
  });
  await s.insert(RESOURCES.auditoria, {
    empresa_id: empresaBId, usuario_id: usuarioMultiId, usuario: String(usuarioMulti.email),
    acao: 'login', recurso: 'usuarios', registro_id: usuarioMultiId,
    descricao: 'Evento permitido no tenant B', data: new Date(baseTempoAuditoria + 900).toISOString(),
  });
  await s.insert(RESOURCES.auditoria, {
    empresa_id: empresaCId, usuario_id: usuarioMultiId, usuario: String(usuarioMulti.email),
    acao: 'login', recurso: 'usuarios', registro_id: usuarioMultiId,
    descricao: 'Evento histórico fora do escopo', data: new Date(baseTempoAuditoria + 500).toISOString(),
  });

  // Consolidação permite leitura global somente nas empresas autorizadas,
  // mas não concede escrita sobre identidade, credenciais, MFA ou sessões.
  const ficha = await chamar(atividadeUsuario, reqDe({}, { params: { id: usuarioMultiId }, user: adminGlobal }));
  assert.equal(Number(ficha.usuario.id), usuarioMultiId);
  assert.ok(Number(ficha.historico_total) >= 1);
  assert.equal(Number(ficha.acessos_total), 2);
  assert.ok(ficha.historico.every((evento: any) => Number(evento.empresa_id) !== empresaCId));
  assert.ok(ficha.acessos.every((evento: any) => Number(evento.empresa_id) !== empresaCId));
  assert.equal(Number(ficha.historico[0].empresa_id), empresaBId, 'o evento mais novo vence mesmo quando os timestamps diferem apenas em milissegundos');
  const fichaImpressao = await construirFichaUsuarioPrintIR(usuarioMultiId, escopoDe(adminGlobal), adminGlobal as any);
  assert.equal(fichaImpressao.docType, 'ficha_usuario');

  const sessoes = await chamar(sessoesUsuario, reqDe({}, { params: { id: usuarioMultiId }, user: adminGlobal }));
  assert.equal(Number(sessoes.usuario.id), usuarioMultiId);

  await esperarErro(
    () => chamar(forcarTrocaSenha, reqDe({}, { params: { id: usuarioMultiId }, user: adminGlobal })),
    403,
    /consolidação é somente leitura/i
  );
  await esperarErro(
    () => chamar(forcarTrocaSenha, reqDe({}, { params: { id: usuarioExclusivoAId }, user: adminGlobal })),
    403,
    /visão consolidada é somente leitura/i
  );
  const depois = await s.findOneWhere(RESOURCES.usuarios, { id: usuarioMultiId });
  assert.equal(depois?.trocar_senha, false, 'consolidação não pode alterar credenciais de outro tenant');
  await esperarErro(
    () => chamar(salvarPoliticaSenha, reqDe({ minimo: 12 }, { user: adminGlobal })),
    403,
    /consolidação é somente leitura/i
  );

  const resumo = await chamar(resumoUsuarios, reqDe({}, { user: adminGlobal }));
  assert.ok(resumo.totais.total >= 3);

  const certificacao = await chamar(certificacaoUsuarios, reqDe({}, { user: adminGlobal }));
  assert.ok(certificacao.total >= 3);

  const politica = await chamar(obterPoliticaSenha, reqDe({}, { user: adminGlobal }));
  assert.ok(politica.politica);
});
