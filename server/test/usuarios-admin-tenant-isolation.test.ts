import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES, getResource } = await import('../src/resources');
const { getStore } = await import('../src/services');
const { invalidarCacheEmpresas } = await import('../src/empresasAcesso');
const { reconciliarWebhooksLegados } = await import('../src/webhookReconciliacao');
const { cronWebhooks } = await import('../src/gateway');
const { obterEnderecoPublico } = await import('../src/configSistema');
const { listRecords, getRecord, createRecord, updateRecord, deleteRecord, optionsFor, diagnosticarDependencias } = await import('../src/services');
const {
  resumoUsuarios,
  atividadeUsuario,
  desbloquearUsuario,
  forcarTrocaSenha,
  certificacaoUsuarios,
  obterPoliticaSenha,
  salvarPoliticaSenha,
} = await import('../src/usuariosAdmin');
const {
  listarEmpresasDoUsuario,
  concederEmpresa,
  revogarEmpresa,
  configurarAlcadaCompra,
} = await import('../src/empresasApi');

function req(user: any, params: Record<string, string> = {}, body: any = {}) {
  return { user, params, body, query: {} } as any;
}
function response() {
  let body: any;
  let status = 0;
  const res: any = {
    json(value: any) { body = value; if (!status) status = 200; return res; },
    status(value: number) { status = value; return res; },
    setHeader() { return res; },
  };
  return { res, body: () => body, status: () => status };
}
async function call(handler: (req: any, res: any) => Promise<unknown>, request: any) {
  const r = response();
  try {
    await handler(request, r.res);
  } catch (erro: any) {
    if (Number.isInteger(erro?.status)) return { status: erro.status, body: { message: String(erro.message || '') } };
    throw erro;
  }
  return { status: r.status(), body: r.body() };
}

test('admin local só administra identidades exclusivas do tenant e não altera vínculos de outras empresas', async () => {
  const store = getStore();
  const grants = getResource('usuario_empresas')!;
  const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
  let empresaA = 0;
  let empresaB = 0;
  let empresaC = 0;
  const idsUsuarios: number[] = [];
  const idsVinculos: number[] = [];

  try {
    empresaA = Number((await store.insert(RESOURCES.empresas, { nome: `Tenant A ${suffix}` })).id);
    empresaB = Number((await store.insert(RESOURCES.empresas, { nome: `Tenant B ${suffix}` })).id);
    empresaC = Number((await store.insert(RESOURCES.empresas, { nome: `Tenant C ${suffix}` })).id);

    const admin = await store.insert(RESOURCES.usuarios, {
      nome: 'Admin Tenant A', email: `admin-a-${suffix}@teste.local`, perfil: 'admin',
      ativo: true, empresa_id: empresaA, pode_consolidar: false,
    });
    const globalAdminA = await store.insert(RESOURCES.usuarios, {
      nome: 'Admin consolidado Tenant A', email: `global-admin-a-${suffix}@teste.local`, perfil: 'admin',
      ativo: true, empresa_id: empresaA, pode_consolidar: true,
    });
    const local = await store.insert(RESOURCES.usuarios, {
      nome: 'Operador Tenant A', email: `local-a-${suffix}@teste.local`, perfil: 'operador',
      ativo: true, empresa_id: empresaA, senha_definida_em: new Date().toISOString(),
    });
    const foreign = await store.insert(RESOURCES.usuarios, {
      nome: 'Operador Tenant B', email: `foreign-b-${suffix}@teste.local`, perfil: 'operador',
      ativo: true, empresa_id: empresaB, senha_definida_em: new Date().toISOString(),
      bloqueio_manual: true, motivo_bloqueio: 'teste tenant',
    });
    const foreignAdmin = await store.insert(RESOURCES.usuarios, {
      nome: 'Admin Tenant B', email: `foreign-admin-b-${suffix}@teste.local`, perfil: 'admin',
      ativo: true, empresa_id: empresaB,
    });
    const foreignC = await store.insert(RESOURCES.usuarios, {
      nome: 'Operador Tenant C', email: `foreign-c-${suffix}@teste.local`, perfil: 'operador',
      ativo: true, empresa_id: empresaC,
    });
    const shared = await store.insert(RESOURCES.usuarios, {
      nome: 'Conta compartilhada', email: `shared-${suffix}@teste.local`, perfil: 'operador',
      ativo: true, empresa_id: empresaA, senha_definida_em: new Date().toISOString(),
      bloqueio_manual: true, motivo_bloqueio: 'teste shared',
    });
    idsUsuarios.push(Number(admin.id), Number(globalAdminA.id), Number(local.id), Number(foreign.id), Number(foreignAdmin.id), Number(foreignC.id), Number(shared.id));

    const link = await store.insert(grants, { usuario_id: Number(shared.id), empresa_id: empresaB });
    idsVinculos.push(Number(link.id));
    invalidarCacheEmpresas(Number(shared.id));

    const atorA = {
      id: Number(admin.id), name: 'Admin Tenant A', email: String(admin.email), perfil: 'admin',
      empresa_id: empresaA, empresa_sessao: empresaA, empresas: [empresaA],
      pode_consolidar: false, consolidar: false,
    };

    const listaCrud = await listRecords(RESOURCES.usuarios, { page: 1, pageSize: 100, filter: {} }, atorA as any);
    const idsCrud = listaCrud.rows.map((x: any) => Number(x.id));
    const opcoesCrud = await optionsFor(RESOURCES.usuarios, atorA as any);
    const idsOpcoes = opcoesCrud.map((x: any) => Number(x.value));
    assert.ok(idsOpcoes.includes(Number(admin.id)));
    assert.ok(idsOpcoes.includes(Number(local.id)));
    assert.ok(!idsOpcoes.includes(Number(globalAdminA.id)), 'options não revela conta com privilégio de consolidação');
    assert.ok(!idsOpcoes.includes(Number(foreign.id)), 'options de usuários não revela B');
    assert.ok(!idsOpcoes.includes(Number(shared.id)), 'options não revela conta compartilhada');
    assert.ok(idsCrud.includes(Number(admin.id)));
    assert.ok(idsCrud.includes(Number(local.id)));
    assert.ok(!idsCrud.includes(Number(globalAdminA.id)), 'CRUD local não lista conta com privilégio de consolidação');

    const atorConsolidadoSintetico = {
      id: 999_991, name: 'Admin global de teste', perfil: 'admin',
      empresa_id: empresaA, empresa_sessao: empresaA, empresas: [empresaA, empresaB],
      pode_consolidar: true, consolidar: true,
    };
    await assert.rejects(
      () => updateRecord(RESOURCES.usuarios, Number(globalAdminA.id), { ativo: false }, atorConsolidadoSintetico as any),
      (erro: any) => erro?.status === 403,
      'a visão consolidada é somente leitura, inclusive para contas com privilégio global'
    );

    const globalAdminB = await store.insert(RESOURCES.usuarios, {
      nome: 'Admin consolidado Tenant B', email: `global-admin-b-${suffix}@teste.local`, perfil: 'admin',
      ativo: true, empresa_id: empresaB, pode_consolidar: true,
    });
    idsUsuarios.push(Number(globalAdminB.id));
    const atorConsolidadoB = {
      id: Number(globalAdminB.id), name: 'Admin consolidado B', perfil: 'admin',
      empresa_id: empresaB, empresa_sessao: empresaA, empresas: [empresaA, empresaB],
      pode_consolidar: true, consolidar: true,
    };
    const listaConsolidada = await listRecords(RESOURCES.usuarios, { page: 1, pageSize: 100, filter: {} }, atorConsolidadoB as any);
    const idsConsolidados = listaConsolidada.rows.map((x: any) => Number(x.id));
    assert.ok(idsConsolidados.includes(Number(admin.id)), 'consolidação lista identidades da empresa A autorizada');
    assert.ok(idsConsolidados.includes(Number(foreignAdmin.id)), 'consolidação lista identidades da empresa B autorizada');
    assert.ok(idsConsolidados.includes(Number(shared.id)), 'consolidação lista conta compartilhada apenas entre empresas autorizadas');
    assert.ok(!idsConsolidados.includes(Number(foreignC.id)), 'consolidação não atravessa empresa C fora das permissões');
    const leituraCompartilhada = await getRecord(RESOURCES.usuarios, Number(shared.id), atorConsolidadoB as any);
    assert.equal(Number(leituraCompartilhada.id), Number(shared.id));

    // A consolidação lê somente a auditoria das empresas atualmente permitidas.
    // Eventos históricos de C não podem reaparecer só porque a identidade tem
    // vínculo válido em A e B.
    const agoraAuditoria = new Date().toISOString();
    for (const empresaId of [empresaA, empresaB, empresaC]) {
      await store.insert(RESOURCES.auditoria, {
        empresa_id: empresaId,
        usuario_id: Number(shared.id),
        usuario: String(shared.email),
        acao: 'login',
        recurso: 'usuarios',
        registro_id: Number(shared.id),
        descricao: `Evento de auditoria tenant ${empresaId}`,
        data: agoraAuditoria,
      });
    }
    const fichaCompartilhada = await call(atividadeUsuario, req(atorConsolidadoB, { id: String(shared.id) }));
    assert.equal(fichaCompartilhada.status, 200);
    assert.ok((fichaCompartilhada.body.historico || []).every((evento: any) => Number(evento.empresa_id) !== empresaC));
    assert.ok((fichaCompartilhada.body.acessos || []).every((evento: any) => Number(evento.empresa_id) !== empresaC));
    assert.ok((fichaCompartilhada.body.historico || []).some((evento: any) => Number(evento.empresa_id) === empresaA));
    assert.ok((fichaCompartilhada.body.historico || []).some((evento: any) => Number(evento.empresa_id) === empresaB));
    const resumoConsolidado = await call(resumoUsuarios, req(atorConsolidadoB));
    assert.equal(resumoConsolidado.status, 200);
    const loginsAuditoria7d = (resumoConsolidado.body.serie_logins_7d || []).reduce((s: number, dia: any) => s + Number(dia.logins || 0), 0);
    assert.equal(loginsAuditoria7d, 2, 'o painel consolida A e B, mas não inclui o evento de login histórico de C');
    await assert.rejects(
      () => getRecord(RESOURCES.usuarios, Number(foreignC.id), atorConsolidadoB as any),
      (erro: any) => erro?.status === 404,
    );
    await assert.rejects(
      () => updateRecord(RESOURCES.usuarios, Number(globalAdminA.id), { ativo: false }, atorConsolidadoB as any),
      (erro: any) => erro?.status === 403,
      'administrador consolidado pode ler o grupo, mas não alterar identidade compartilhada'
    );
    const globalAdminApos = await store.findOneWhere(RESOURCES.usuarios, { id: Number(globalAdminA.id) });
    assert.equal(globalAdminApos?.ativo, true, 'a tentativa consolidada não altera o usuário');
    assert.ok(!idsCrud.includes(Number(foreign.id)), 'GET /api/usuarios não lista contas exclusivas de B');
    assert.ok(!idsCrud.includes(Number(shared.id)), 'GET /api/usuarios não lista contas compartilhadas para admin local');

    await assert.rejects(
      () => getRecord(RESOURCES.usuarios, Number(foreign.id), atorA as any),
      (erro: any) => erro?.status === 404,
    );
    await assert.rejects(
      () => getRecord(RESOURCES.usuarios, Number(shared.id), atorA as any),
      (erro: any) => erro?.status === 403,
    );
    await assert.rejects(
      () => diagnosticarDependencias(RESOURCES.usuarios, Number(foreign.id), atorA as any),
      (erro: any) => erro?.status === 404,
      'diagnóstico não revela e-mail nem dependências de usuário de outra empresa'
    );
    await assert.rejects(
      () => diagnosticarDependencias(RESOURCES.usuarios, Number(globalAdminA.id), atorA as any),
      (erro: any) => erro?.status === 403,
      'diagnóstico local não revela identidade com privilégio de consolidação'
    );
    await assert.rejects(
      () => getRecord(RESOURCES.usuarios, Number(globalAdminA.id), atorA as any),
      (erro: any) => erro?.status === 403,
      'admin local não consulta identidade com privilégio de consolidação, mesmo se ela só estiver vinculada à A'
    );
    await assert.rejects(
      () => updateRecord(RESOURCES.usuarios, Number(foreign.id), { ativo: false }, atorA as any),
      (erro: any) => erro?.status === 404,
    );
    await assert.rejects(
      () => updateRecord(RESOURCES.usuarios, Number(shared.id), { ativo: false }, atorA as any),
      (erro: any) => erro?.status === 403,
    );
    await assert.rejects(
      () => updateRecord(RESOURCES.usuarios, Number(globalAdminA.id), { ativo: false }, atorA as any),
      (erro: any) => erro?.status === 403,
    );
    await assert.rejects(
      () => deleteRecord(RESOURCES.usuarios, Number(foreign.id), atorA as any),
      (erro: any) => erro?.status === 404,
    );
    await assert.rejects(
      () => deleteRecord(RESOURCES.usuarios, Number(shared.id), atorA as any),
      (erro: any) => erro?.status === 403,
    );
    await assert.rejects(
      () => deleteRecord(RESOURCES.usuarios, Number(globalAdminA.id), atorA as any),
      (erro: any) => erro?.status === 403,
    );
    await assert.rejects(
      () => createRecord(RESOURCES.usuarios, {
        nome: 'Tentativa cross-tenant', email: `cross-${suffix}@teste.local`, perfil: 'operador', empresa_id: empresaB,
      }, atorA as any),
      (erro: any) => erro?.status === 403,
    );
    await assert.rejects(
      () => createRecord(RESOURCES.usuarios, {
        nome: 'Tentativa consolidada', email: `consolidated-${suffix}@teste.local`, perfil: 'operador', pode_consolidar: true,
      }, atorA as any),
      (erro: any) => erro?.status === 403,
    );
    await assert.rejects(
      () => updateRecord(RESOURCES.usuarios, Number(local.id), { pode_consolidar: true }, atorA as any),
      (erro: any) => erro?.status === 403,
    );

    const criadoNaEmpresaAtiva = await createRecord(RESOURCES.usuarios, {
      nome: 'Novo usuário A', email: `new-a-${suffix}@teste.local`, perfil: 'operador',
    }, atorA as any);
    idsUsuarios.push(Number(criadoNaEmpresaAtiva.id));
    assert.equal(Number(criadoNaEmpresaAtiva.empresa_id), empresaA, 'criação genérica atribui a empresa ativa no servidor');
    assert.equal(criadoNaEmpresaAtiva.pode_consolidar, false, 'criação local nunca concede privilégio consolidado');

    const certificacao = await call(certificacaoUsuarios, req(atorA));
    assert.equal(certificacao.status, 200);
    const idsCertificados = (certificacao.body.linhas || []).map((x: any) => Number(x.id));
    assert.ok(idsCertificados.includes(Number(local.id)), 'certificação local deve incluir a identidade da própria empresa');
    assert.ok(!idsCertificados.includes(Number(globalAdminA.id)), 'certificação local não lista identidade com privilégio de consolidação');
    assert.ok(!idsCertificados.includes(Number(foreign.id)), 'certificação local não lista usuário de B');
    assert.ok(!idsCertificados.includes(Number(shared.id)), 'certificação local não lista identidade compartilhada');

    const politicaGet = await call(obterPoliticaSenha, req(atorA));
    assert.equal(politicaGet.status, 200, 'admin local pode consultar a política global, sem dados de outros tenants');
    const politicaPut = await call(salvarPoliticaSenha, req(atorA, {}, { minimo: 14 }));
    assert.equal(politicaPut.status, 403, 'política de senha global não é alterável por admin local');

    const reconciliacaoGlobal = await call(reconciliarWebhooksLegados, req(atorA, {}, {}));
    assert.equal(reconciliacaoGlobal.status, 403, 'admin local não consulta nem executa reconciliação global de webhooks');
    const retryGlobal = await call(cronWebhooks, req(atorA, {}, {}));
    assert.equal(retryGlobal.status, 403, 'admin local não dispara retry global de webhooks');
    const configGlobal = await call(obterEnderecoPublico, req(atorA));
    assert.equal(configGlobal.status, 403, 'admin local não consulta configuração global e contagem global de convites');
    const configConsolidada = await call(obterEnderecoPublico, req(atorConsolidadoB));
    assert.equal(configConsolidada.status, 200, 'admin consolidado pode consultar a configuração global');
    assert.equal(configConsolidada.body.pode_alterar, true, 'a API devolve permissão autoritativa para habilitar a edição');

    const resumo = await call(resumoUsuarios, req(atorA));
    assert.equal(resumo.status, 200);
    const idsAlerta = (resumo.body.alertas || []).map((x: any) => Number(x.usuario_id));
    assert.ok(!idsAlerta.includes(Number(foreign.id)), 'resumo local não expõe alertas de usuário da Empresa B');
    assert.ok(!idsAlerta.includes(Number(shared.id)), 'resumo local não expõe alertas de identidade compartilhada');

    const fichaB = await call(atividadeUsuario, req(atorA, { id: String(foreign.id) }));
    assert.equal(fichaB.status, 404, 'usuário exclusivo da Empresa B não pode ser consultado pelo admin A');
    const fichaGlobal = await call(atividadeUsuario, req(atorA, { id: String(globalAdminA.id) }));
    assert.equal(fichaGlobal.status, 403, 'ficha de administrador consolidado exige outro administrador consolidado');
    const fichaShared = await call(atividadeUsuario, req(atorA, { id: String(shared.id) }));
    assert.equal(fichaShared.status, 403, 'ficha de identidade compartilhada exige administrador consolidado');

    const desbloqueioB = await call(desbloquearUsuario, req(atorA, { id: String(foreign.id) }));
    assert.equal(desbloqueioB.status, 404);
    const desbloqueioShared = await call(desbloquearUsuario, req(atorA, { id: String(shared.id) }));
    assert.equal(desbloqueioShared.status, 403);
    const senhaB = await call(forcarTrocaSenha, req(atorA, { id: String(foreign.id) }));
    assert.equal(senhaB.status, 404);
    const senhaGlobal = await call(forcarTrocaSenha, req(atorA, { id: String(globalAdminA.id) }));
    assert.equal(senhaGlobal.status, 403, 'admin local não força troca de senha de conta consolidada');
    const senhaShared = await call(forcarTrocaSenha, req(atorA, { id: String(shared.id) }));
    assert.equal(senhaShared.status, 403);

    const foreignAfter = await store.findOneWhere(RESOURCES.usuarios, { id: Number(foreign.id) });
    const sharedAfter = await store.findOneWhere(RESOURCES.usuarios, { id: Number(shared.id) });
    assert.equal(foreignAfter?.bloqueio_manual, true, 'admin A não remove bloqueio de B');
    assert.equal(foreignAfter?.trocar_senha, false, 'admin A não força troca de senha de B');
    assert.equal(sharedAfter?.bloqueio_manual, true, 'admin A não altera conta compartilhada');
    assert.equal(sharedAfter?.trocar_senha, false);

    const listaB = await call(listarEmpresasDoUsuario, req(atorA, { id: String(foreign.id) }));
    assert.equal(listaB.status, 404, 'não revela vínculos de usuário que não pertence à Empresa A');

    const listaGlobal = await call(listarEmpresasDoUsuario, req(atorA, { id: String(globalAdminA.id) }));
    assert.equal(listaGlobal.status, 403, 'admin local não consulta vínculos de identidade consolidada');

    const listaShared = await call(listarEmpresasDoUsuario, req(atorA, { id: String(shared.id) }));
    assert.equal(listaShared.status, 200);
    assert.equal(listaShared.body.empresas.length, 1, 'oculta a associação com a Empresa B');
    assert.equal(Number(listaShared.body.empresas[0].id), empresaA);
    assert.equal(listaShared.body.empresa_padrao, empresaA);
    assert.equal(listaShared.body.pode_consolidar, false);

    const revokeGlobal = await call(revogarEmpresa, req(atorA, { id: String(globalAdminA.id), empresaId: String(empresaA) }));
    assert.equal(revokeGlobal.status, 403, 'admin local não revoga vínculo de identidade consolidada');
    const limitGlobal = await call(configurarAlcadaCompra, req(atorA, { id: String(globalAdminA.id), empresaId: String(empresaA) }, { limite_aprovacao_compra: 1000 }));
    assert.equal(limitGlobal.status, 403, 'admin local não altera alçada de identidade consolidada');

    const grantB = await call(concederEmpresa, req(atorA, { id: String(local.id) }, { empresa_id: empresaB }));
    assert.equal(grantB.status, 403, 'admin A não concede acesso à Empresa B');
    const grantAdminB = await call(concederEmpresa, req(atorA, { id: String(foreignAdmin.id) }, { empresa_id: empresaA }));
    assert.equal(grantAdminB.status, 403, 'admin A não pode importar perfil administrador global de B para A');
    const revokeB = await call(revogarEmpresa, req(atorA, { id: String(shared.id), empresaId: String(empresaB) }));
    assert.equal(revokeB.status, 403, 'admin A não revoga acesso da Empresa B');
    const limitB = await call(configurarAlcadaCompra, req(atorA, { id: String(shared.id), empresaId: String(empresaB) }, { limite_aprovacao_compra: 1000 }));
    assert.equal(limitB.status, 403, 'admin A não altera alçada da Empresa B');

    // A gestão de um vínculo da própria Empresa A é permitida, sem revelar B.
    const grantA = await call(concederEmpresa, req(atorA, { id: String(foreign.id) }, { empresa_id: empresaA }));
    assert.equal(grantA.status, 201);
    const listAfterGrant = await call(listarEmpresasDoUsuario, req(atorA, { id: String(foreign.id) }));
    assert.equal(listAfterGrant.status, 200);
    assert.deepEqual(listAfterGrant.body.empresas.map((x: any) => Number(x.id)), [empresaA]);
    const limitA = await call(configurarAlcadaCompra, req(atorA, { id: String(foreign.id), empresaId: String(empresaA) }, { limite_aprovacao_compra: 2500 }));
    assert.equal(limitA.status, 200);
    const revokeA = await call(revogarEmpresa, req(atorA, { id: String(foreign.id), empresaId: String(empresaA) }));
    assert.equal(revokeA.status, 200);
    const listAfterRevoke = await call(listarEmpresasDoUsuario, req(atorA, { id: String(foreign.id) }));
    assert.equal(listAfterRevoke.status, 404);
  } finally {
    if (idsVinculos.length) await store.remove(grants, idsVinculos[0]).catch(() => undefined);
    for (const id of idsUsuarios) {
      await store.remove(RESOURCES.usuarios, id).catch(() => undefined);
      invalidarCacheEmpresas(id);
    }
    if (empresaA) await store.remove(RESOURCES.empresas, empresaA).catch(() => undefined);
    if (empresaB) await store.remove(RESOURCES.empresas, empresaB).catch(() => undefined);
    if (empresaC) await store.remove(RESOURCES.empresas, empresaC).catch(() => undefined);
  }
});
