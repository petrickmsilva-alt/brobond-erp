// ============================================================================
// OAUTH 2.1 (Resource Server do MCP) — Authorization Code + PKCE S256
//
// Exercita o código REAL do Authorization Server com o MemStore: PKCE
// obrigatório, código de uso único, vínculo cliente/redirect/verifier, refresh
// com rotação, validação de assinatura/issuer/audience/expiração/revogação e os
// documentos de descoberta.
//
// O que este arquivo NÃO pode provar (e o teste `pg-operational-control` cobre
// no banco real) é a unicidade/índice parcial — aqui a garantia é a lógica.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const jwt = (await import('jsonwebtoken')).default;
const { getStore } = await import('../src/services');
const { RESOURCES } = await import('../src/resources');
const { cadastrarCliente, resolverCliente, redirectUriValida, scopesPermitidosAoCliente } = await import('../../modules/operational-control/oauth/clients');
const { criarCodigo, consumirCodigo, derivarChallenge, pkceConfere } = await import('../../modules/operational-control/oauth/codes');
const { emitirAccessToken, emitirRefreshToken, trocarRefreshToken, validarAccessToken, revogarToken, issuer, audience, TTL_ACCESS_S } = await import('../../modules/operational-control/oauth/tokens');
const { obterChaves, jwks } = await import('../../modules/operational-control/oauth/keys');
const { metadadosRecurso, metadadosAutorizacao } = await import('../../modules/operational-control/oauth/metadata');
const { SCOPES, TODOS_OS_SCOPES } = await import('../../modules/operational-control/domain/scopes');
const { ehTokenOAuth, requisicaoComTokenOAuth, exigirConfirmacaoHumana } = await import('../../modules/operational-control/http/operational-control.middleware');
const { signToken } = await import('../src/auth');

const CLIENTE = 'chatgpt-client';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const VERIFIER = 'verifier-de-teste-com-43-caracteres-ou-mais-abcdefghij';

let seq = 0;
async function usuario(): Promise<number> {
  seq++;
  const row = await getStore().insert(RESOURCES.usuarios, { nome: `OAuth ${seq}`, email: `oauth-${seq}-${Date.now()}@brobond.test`, perfil: 'admin', ativo: true, senha_hash: 'fixture-hash', senha_definida_em: new Date().toISOString() });
  return Number(row.id);
}
async function empresa(): Promise<number> {
  seq++;
  const row = await getStore().insert(RESOURCES.empresas, { nome: `OAuth Emp ${seq} ${Date.now()}` });
  return Number(row.id);
}

async function garantirCliente(): Promise<void> {
  const existe = await resolverCliente(CLIENTE);
  if (!existe) {
    await cadastrarCliente({
      clientId: CLIENTE,
      nome: 'ChatGPT (MCP)',
      redirectUris: [REDIRECT],
      scopes: [...TODOS_OS_SCOPES],
    });
  }
}

// ---------------------------------------------------------------------------
// 1) DESCOBERTA — metadados anunciam PKCE S256 e os escopos iniciais
// ---------------------------------------------------------------------------
test('descoberta: o Resource Server anuncia audience, AS e escopos; PKCE S256 é o único método', async () => {
  const rs = metadadosRecurso();
  assert.equal(rs.resource, audience());
  assert.deepEqual(rs.authorization_servers, [issuer()]);
  assert.deepEqual(rs.scopes_supported, [...TODOS_OS_SCOPES]);
  assert.deepEqual(rs.bearer_methods_supported, ['header']);

  const as = metadadosAutorizacao();
  assert.equal(as.issuer, issuer());
  assert.equal(as.token_endpoint, `${issuer()}/oauth/token`);
  assert.ok(String(as.jwks_uri).endsWith('/.well-known/jwks.json'));
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(as.response_types_supported, ['code']);
  assert.deepEqual(as.grant_types_supported, ['authorization_code', 'refresh_token']);
  // CIMD é anunciado SOMENTE quando habilitado (fail-closed): não se anuncia
  // capacidade inexistente. Sem `OAUTH_CIMD_ENABLED=true`, é `false`.
  assert.equal(as.client_id_metadata_document_supported, false);
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ['none', 'client_secret_post']);
  // Nenhum escopo de escrita genérica existe no catálogo.
  assert.ok(!TODOS_OS_SCOPES.some((s) => /write|admin|execute|shell/.test(s)), 'não pode existir escopo genérico de escrita');
});

test('JWKS publica só a chave PÚBLICA (nunca o expoente privado `d`)', async () => {
  const doc = await jwks();
  assert.equal(doc.keys.length, 1);
  const k = doc.keys[0];
  assert.equal(k.kty, 'RSA');
  assert.equal(k.alg, 'RS256');
  assert.ok(typeof k.n === 'string' && typeof k.e === 'string');
  assert.ok(!('d' in k), 'o JWKS nunca inclui a chave privada');
});

// ---------------------------------------------------------------------------
// 2) PKCE S256 — obrigatório e conferido em tempo constante
// ---------------------------------------------------------------------------
test('PKCE: challenge = base64url(SHA-256(verifier)) e a conferência recusa verifier errado', () => {
  const challenge = derivarChallenge(VERIFIER);
  assert.equal(challenge, derivarChallenge(VERIFIER));
  assert.equal(pkceConfere(VERIFIER, challenge), true);
  assert.equal(pkceConfere('outro-verifier-qualquer-com-tamanho-suficiente-xxxxxx', challenge), false);
});

test('PKCE: challenge curta (não-S256) é recusada na criação do código', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  await assert.rejects(
    () => criarCodigo({ clientId: CLIENTE, usuarioId: uid, empresaId: eid, perfil: 'admin', redirectUri: REDIRECT, scope: SCOPES.githubRead, codeChallenge: 'curto' }),
    /PKCE/i
  );
});

// ---------------------------------------------------------------------------
// 3) CÓDIGO — uso único, vinculado a cliente/redirect/verifier
// ---------------------------------------------------------------------------
test('código: troca válida consome; reutilizar o mesmo código é CONFLITO', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const codigo = await criarCodigo({ clientId: CLIENTE, usuarioId: uid, empresaId: eid, perfil: 'admin', redirectUri: REDIRECT, scope: `${SCOPES.githubRead} ${SCOPES.workflowRead}`, codeChallenge: derivarChallenge(VERIFIER) });

  const consumido = await consumirCodigo(codigo, CLIENTE, REDIRECT, VERIFIER);
  assert.equal(consumido.usuarioId, uid);
  assert.equal(consumido.empresaId, eid);
  assert.equal(consumido.scope, `${SCOPES.githubRead} ${SCOPES.workflowRead}`);

  await assert.rejects(() => consumirCodigo(codigo, CLIENTE, REDIRECT, VERIFIER), /já foi utilizado/i);
});

test('código: verifier errado, cliente errado e redirect divergente são recusados', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const novo = () => criarCodigo({ clientId: CLIENTE, usuarioId: uid, empresaId: eid, perfil: 'admin', redirectUri: REDIRECT, scope: SCOPES.auditRead, codeChallenge: derivarChallenge(VERIFIER) });

  await assert.rejects(async () => consumirCodigo(await novo(), CLIENTE, REDIRECT, 'verifier-errado-mas-com-tamanho-suficiente-xxxxxxxx'), /PKCE/i);
  await assert.rejects(async () => consumirCodigo(await novo(), 'outro-cliente', REDIRECT, VERIFIER), /outro cliente/i);
  await assert.rejects(async () => consumirCodigo(await novo(), CLIENTE, 'https://malicioso.example/cb', VERIFIER), /redirect_uri/i);
});

test('cliente: redirect_uri só passa por IGUALDADE EXATA e escopo pedido é subconjunto do concedido', async () => {
  await garantirCliente();
  const cliente = await resolverCliente(CLIENTE);
  assert.ok(cliente);
  assert.equal(redirectUriValida(cliente!, REDIRECT), true);
  // Prefixo/variação não passa: fecha o open redirect.
  assert.equal(redirectUriValida(cliente!, `${REDIRECT}?extra=1`), false);
  assert.equal(redirectUriValida(cliente!, 'https://chatgpt.com/'), false);
  // Escopo fora do concedido ao cliente é filtrado (nunca amplia).
  assert.deepEqual(scopesPermitidosAoCliente(cliente!, [SCOPES.githubRead, 'brobond:write:all']), [SCOPES.githubRead]);
});

// ---------------------------------------------------------------------------
// 4) ACCESS TOKEN — assinatura, issuer, audience, expiração e revogação
// ---------------------------------------------------------------------------
test('access token: RS256 válido é aceito; token de outro audience é recusado', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const { token } = await emitirAccessToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes: [SCOPES.githubRead] });

  const ok = await validarAccessToken(token);
  assert.equal(ok.ok, true);
  assert.equal(ok.claims?.sub, `user:${uid}`);
  assert.equal(ok.claims?.aud, audience());
  assert.equal(ok.claims?.iss, issuer());
  assert.equal(ok.claims?.emp, eid);

  // Assinado com a MESMA chave, mas para OUTRO recurso → audience não confere.
  const chaves = await obterChaves();
  const errado = jwt.sign({ iss: issuer(), sub: `user:${uid}`, aud: 'https://outro.servico/api', client_id: CLIENTE, scope: SCOPES.githubRead, jti: 'x', emp: eid }, chaves.privateKey, { algorithm: 'RS256', keyid: chaves.kid });
  const v = await validarAccessToken(errado);
  assert.equal(v.ok, false);
  assert.equal(v.motivo, 'audience');
});

test('revogação: um cliente não revoga tokens pertencentes a outro cliente', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const emitido = await emitirAccessToken({
    usuarioId: uid,
    empresaId: eid,
    clientId: CLIENTE,
    scopes: [SCOPES.githubRead],
  });

  assert.equal(await revogarToken(emitido.token, 'outro-cliente'), false);
  assert.equal((await validarAccessToken(emitido.token)).ok, true);
  assert.equal(await revogarToken(emitido.token, CLIENTE), true);
  assert.equal((await validarAccessToken(emitido.token)).ok, false);
});

test('access token: expirado e revogado são recusados', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const { token, jti } = await emitirAccessToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes: [SCOPES.auditRead] });
  assert.ok(TTL_ACCESS_S > 0 && TTL_ACCESS_S <= 3600, 'o access token é curto (≤ 1h)');

  const chaves = await obterChaves();
  const expirado = jwt.sign({ iss: issuer(), sub: `user:${uid}`, aud: audience(), client_id: CLIENTE, scope: SCOPES.auditRead, jti, emp: eid }, chaves.privateKey, { algorithm: 'RS256', expiresIn: -10 });
  const vExp = await validarAccessToken(expirado);
  assert.equal(vExp.ok, false);
  assert.equal(vExp.motivo, 'expirado');

  assert.equal(await revogarToken(token, CLIENTE), true);
  const vRev = await validarAccessToken(token);
  assert.equal(vRev.ok, false);
  assert.equal(vRev.motivo, 'revogado');
});

// ---------------------------------------------------------------------------
// 5) REFRESH — rotação invalida o anterior
// ---------------------------------------------------------------------------
test('refresh concorrente: somente uma requisição consome o token', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const refresh = await emitirRefreshToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes: [SCOPES.githubRead] });

  const resultados = await Promise.allSettled([
    trocarRefreshToken(refresh.token, CLIENTE),
    trocarRefreshToken(refresh.token, CLIENTE),
  ]);
  const sucessos = resultados.filter((r) => r.status === 'fulfilled');
  const falhas = resultados.filter((r) => r.status === 'rejected');

  assert.equal(sucessos.length, 1, 'exatamente uma requisição pode consumir o refresh token');
  assert.equal(falhas.length, 1, 'a requisição concorrente deve ser recusada');
  const falha = falhas[0];
  assert.ok(falha && falha.status === 'rejected');
  assert.match(String(falha.reason?.message ?? falha.reason), /inválido|já utilizado|reutilizado|revogada/i);

  const sucesso = sucessos[0];
  assert.ok(sucesso && sucesso.status === 'fulfilled');
  assert.ok(sucesso.value.access_token && sucesso.value.refresh_token);
  // A segunda troca é reuse detectado após a primeira concluir; a família
  // derivada inteira deve ser revogada, inclusive o par recém-emitido.
  assert.equal((await validarAccessToken(sucesso.value.access_token)).ok, false);
  await assert.rejects(
    () => trocarRefreshToken(sucesso.value.refresh_token, CLIENTE),
    /reutilizado|família de tokens revogada/i,
  );
});

test('refresh: reutilização do token anterior revoga toda a família derivada', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const refreshInicial = await emitirRefreshToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes: [SCOPES.githubRead] });

  const par1 = await trocarRefreshToken(refreshInicial.token, CLIENTE);
  assert.equal((await validarAccessToken(par1.access_token)).ok, true);
  const par2 = await trocarRefreshToken(par1.refresh_token, CLIENTE);
  assert.equal((await validarAccessToken(par2.access_token)).ok, true);

  await assert.rejects(
    () => trocarRefreshToken(refreshInicial.token, CLIENTE),
    /família de tokens revogada/i,
  );
  assert.equal((await validarAccessToken(par1.access_token)).ok, false, 'access derivado do refresh reutilizado foi revogado');
  assert.equal((await validarAccessToken(par2.access_token)).ok, false, 'access da geração seguinte também foi revogado');
  await assert.rejects(
    () => trocarRefreshToken(par2.refresh_token, CLIENTE),
    /inválido|reutilizado|revogada/i,
    'nenhum descendente da família comprometida pode continuar emitindo tokens',
  );
});


test('refresh: revogação explícita encerra a concessão inteira, inclusive access tokens irmãos e descendentes', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const inicial = await emitirRefreshToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes: [SCOPES.githubRead] });
  const accessInicial = await emitirAccessToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes: [SCOPES.githubRead], parentJti: inicial.jti });
  const par1 = await trocarRefreshToken(inicial.token, CLIENTE);
  const par2 = await trocarRefreshToken(par1.refresh_token, CLIENTE);

  assert.equal((await validarAccessToken(accessInicial.token)).ok, true);
  assert.equal((await validarAccessToken(par1.access_token)).ok, true);
  assert.equal((await validarAccessToken(par2.access_token)).ok, true);
  assert.equal(await revogarToken(par2.refresh_token, CLIENTE), true);

  assert.equal((await validarAccessToken(accessInicial.token)).ok, false, 'access original do authorization-code grant também deve ser revogado');
  assert.equal((await validarAccessToken(par1.access_token)).ok, false, 'access irmão da geração anterior também deve ser revogado');
  assert.equal((await validarAccessToken(par2.access_token)).ok, false, 'access descendente deve ser revogado');
  await assert.rejects(
    () => trocarRefreshToken(par2.refresh_token, CLIENTE),
    /inválido|reutilizado|família de tokens revogada/i,
    'refresh revogado não pode ser reutilizado',
  );
  await assert.rejects(
    () => trocarRefreshToken(inicial.token, CLIENTE),
    /inválido|reutilizado|família de tokens revogada/i,
    'nenhuma geração anterior da concessão pode continuar renovando',
  );
  assert.equal(await revogarToken(par2.refresh_token, CLIENTE), false, 'revogação repetida não deve registrar nova alteração');
});

test('refresh: revogação e rotação concorrentes são serializadas por concessão sem afetar outra concessão', async () => {
  const uid = await usuario();
  const eid = await empresa();
  await getStore().insert(RESOURCES.usuario_empresas, { usuario_id: uid, empresa_id: eid });
  const scopes = [SCOPES.githubRead];
  const raiz = await emitirRefreshToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes });
  const accessRaiz = await emitirAccessToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes, parentJti: raiz.jti });
  const geracao1 = await trocarRefreshToken(raiz.token, CLIENTE);
  const independente = await emitirRefreshToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes });
  const accessIndependente = await emitirAccessToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes, parentJti: independente.jti });
  const accessLegadoSemVinculo = await emitirAccessToken({ usuarioId: uid, empresaId: eid, clientId: CLIENTE, scopes });

  const resultados = await Promise.allSettled([
    revogarToken(raiz.token, CLIENTE),
    trocarRefreshToken(geracao1.refresh_token, CLIENTE),
  ]);
  assert.ok(resultados.some((resultado) => resultado.status === 'fulfilled'), 'ao menos uma operação concorrente deve concluir');
  assert.equal((await validarAccessToken(accessRaiz.token)).ok, false, 'access inicial da família revogada não pode sobreviver');
  assert.equal((await validarAccessToken(geracao1.access_token)).ok, false, 'access descendente não pode sobreviver');
  if (resultados[1].status === 'fulfilled') {
    assert.equal((await validarAccessToken(resultados[1].value.access_token)).ok, false, 'access emitido durante a corrida deve ser revogado');
    await assert.rejects(() => trocarRefreshToken(resultados[1].value.refresh_token, CLIENTE), /inválido|reutilizado|revogada/i);
  }
  assert.equal((await validarAccessToken(accessIndependente.token)).ok, true, 'outra concessão nova do mesmo usuário/empresa/cliente deve permanecer ativa');
  assert.equal((await validarAccessToken(accessLegadoSemVinculo.token)).ok, false, 'access legado sem vínculo deve ser invalidado em modo conservador');
  await assert.rejects(() => trocarRefreshToken(raiz.token, CLIENTE), /inválido|reutilizado|revogada/i);
});

// ---------------------------------------------------------------------------
// 6) ROTEAMENTO DE IDENTIDADE — RS256 (OAuth) × HS256 (sessão do ERP)
// ---------------------------------------------------------------------------
test('roteamento: o Bearer RS256 vai para o OAuth; o JWT de sessão (HS256) NÃO', () => {
  const sessao = signToken({ id: 1, name: 'Diretor', email: 'd@brobond.test', perfil: 'admin' } as never, { sid: 's1' });
  assert.equal(ehTokenOAuth(sessao), false, 'a sessão do ERP nunca cai no caminho OAuth');
  assert.equal(requisicaoComTokenOAuth({ headers: { authorization: `Bearer ${sessao}` } } as never), false);

  // Cabeçalho RS256 é reconhecido (a validação real é a assinatura).
  const falso = `${Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')}.payload.sig`;
  assert.equal(ehTokenOAuth(falso), true);
  assert.equal(requisicaoComTokenOAuth({ headers: { authorization: `Bearer ${falso}` } } as never), true);
  assert.equal(ehTokenOAuth('sem-pontos'), false);
});

test('aprovação: um ator via MCP nunca satisfaz a confirmação humana', () => {
  const req = { operationalActor: { id: 1, name: 'x', perfil: 'admin', empresa_id: 1, scopes: [...TODOS_OS_SCOPES], viaMcp: true } } as never;
  assert.throws(() => exigirConfirmacaoHumana(req), /agente MCP não aprova|confirmação humana/i);
});
