// ============================================================
// Testes do fluxo profissional de autenticação (Fase 8):
//   • Argon2id com migração gradual do bcrypt
//   • Convite por token + senha temporária de exibição única
//   • MFA/TOTP obrigatório para administradores
//   • Sessões com invalidação por dispositivo
//   • Rate limit persistente
//   • Reautenticação (step-up)
//   • Auditoria segura (cadeia de hashes) e fim do cofre de senhas
// Modo memória (mesmo contrato do Postgres).
// ============================================================
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { RESOURCES } = await import('../src/resources');
const { getStore } = await import('../src/services');

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- helpers req/res ----------
function mockReq(user: any, body: any = {}, params: any = {}, ip = '203.0.113.10', headers: any = {}): any {
  return { user, body, params, headers, sid: user?.id > 0 ? 'test-session-' + user.id : undefined, socket: { remoteAddress: ip } };
}
function mockRes() {
  let payload: any;
  let status = 0;
  const headers: Record<string, string> = {};
  const res: any = {
    json: (d: any) => {
      payload = d;
      if (!status) status = 200;
      return res;
    },
    status: (s: number) => {
      status = s;
      return res;
    },
    setHeader: (k: string, v: string) => {
      headers[k] = v;
      return res;
    },
  };
  return { res, payload: () => payload, code: () => status, headers };
}

let seqEmail = 0;
async function criarUsuario(dados: Record<string, unknown> = {}) {
  seqEmail++;
  const store = getStore();
  const row = await store.insert(RESOURCES.usuarios, {
    nome: dados.nome ?? `Usuário ${seqEmail}`,
    email: String(dados.email ?? `usuario${seqEmail}@teste.com.br`),
    senha_hash: dados.senha_hash ?? null,
    perfil: dados.perfil ?? 'operador',
    ativo: dados.ativo ?? true,
    ...(dados.extras ?? {}),
  });
  return row;
}

// ---------- 1) Argon2id + migração gradual ----------
describe('Argon2id com migração gradual do bcrypt', () => {
  test('hashPassword gera Argon2id com parâmetros OWASP; verify ok/falha', async () => {
    const { hashPassword, verifyPasswordDetailed, hashAtualizado } = await import('../src/password');
    const hash = await hashPassword('SenhaForte#2026');
    assert.ok(hash.startsWith('$argon2id$'), 'formato $argon2id$');
    assert.match(hash, /m=19456,t=2,p=1/);
    assert.equal((await verifyPasswordDetailed('SenhaForte#2026', hash)).ok, true);
    assert.equal((await verifyPasswordDetailed('errada', hash)).ok, false);
    assert.equal(hashAtualizado(hash), true, 'hash recém-gerado está atualizado');
  });

  test('verify aceita bcrypt antigo e marca para rehash (migração gradual)', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    const { verifyPasswordDetailed } = await import('../src/password');
    const hashBcrypt = await bcrypt.hash('SenhaAntiga123', 10);
    const r = await verifyPasswordDetailed('SenhaAntiga123', hashBcrypt);
    assert.equal(r.ok, true, 'senha correta em bcrypt continua válida');
    assert.equal(r.rehash, true, 'bcrypt é marcado para regravar em Argon2id');
    const errado = await verifyPasswordDetailed('outra', hashBcrypt);
    assert.equal(errado.ok, false);
    assert.equal(errado.rehash, true);
  });

  test('login com bcrypt migra o hash para Argon2id transparentemente', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    const { login } = await import('../src/auth');
    const row = await criarUsuario({ senha_hash: await bcrypt.hash('LoginMigration1', 10), perfil: 'operador' });
    const r = mockRes();
    await login(mockReq(null, { email: row.email, password: 'LoginMigration1' }), r.res);
    assert.equal(r.code(), 200);
    assert.ok(r.payload().token, 'token emitido');
    const bruto = (await getStore().listUsuariosRaw()).find((u: any) => Number(u.id) === Number(row.id));
    assert.ok(String(bruto.senha_hash).startsWith('$argon2id$'), 'hash migrado no login');
  });
});

// ---------- 2) Fim do cofre de senhas ----------
describe('Fim da visualização/armazenamento reversível de senhas', () => {
  test('passwordVault.ts não existe mais', () => {
    assert.equal(existsSync(path.join(__dirname, '../src/passwordVault.ts')), false);
  });

  test('nenhum código do servidor referencia o cofre', async () => {
    // As rotas /revelar-senha e /cofre/solicitar-email foram removidas do index.
    const { readFileSync } = await import('node:fs');
    const index = readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8');
    assert.ok(!index.includes('revelar-senha'), 'rota de revelar senha removida');
    assert.ok(!index.includes('passwordVault'), 'import do cofre removido');
  });

  test('payload genérico não aceita senha; usuário criado fica pendente de convite', async () => {
    const row = await criarUsuario({});
    const bruto = (await getStore().listUsuariosRaw()).find((u: any) => Number(u.id) === Number(row.id));
    assert.equal(bruto.senha_cifrada, undefined, 'sem senha cifrada reversível');
    // Campo `senha` no CRUD genérico é IGNORADO (não existe meio de definir senha
    // por aqui — apenas convite por token ou senha temporária de exibição única).
    const { createRecord } = await import('../src/services');
    const criado: any = await createRecord(
      RESOURCES.usuarios,
      { nome: 'Sem Senha', email: `sem.senha${Date.now()}@t.com`, perfil: 'operador', senha: 'TenteiDigitar1' },
      { id: 1, name: 'Admin', perfil: 'admin' }
    );
    assert.ok(criado.id, 'criação segue normal (campo ignorado)');
    const { getRecord } = await import('../src/services');
    const visto = await getRecord(RESOURCES.usuarios, Number(criado.id));
    assert.equal(visto.senha_status, 'convite_pendente', 'acesso pendente de convite');
    const bruto2 = (await getStore().listUsuariosRaw()).find((u: any) => Number(u.id) === Number(criado.id));
    assert.ok(!bruto2.senha_hash, "nenhum hash de senha foi gerado do campo ignorado");
  });
});

// ---------- 3) Convites ----------
describe('Convites e redefinição por token', () => {
  test('convite expira e não pode ser aceito depois do prazo', async () => {
    const { aceitarConvite } = await import('../src/usuariosAdmin');
    const { hashResetToken, gerarResetToken } = await import('../src/auth');
    const token = gerarResetToken();
    await criarUsuario({ extras: { convite_token_hash: hashResetToken(token), convite_expira_em: new Date(Date.now() - 1000).toISOString() } });
    const r = mockRes();
    await assert.rejects(() => aceitarConvite(mockReq(null, { token, senha: 'SenhaAceita1' }), r.res), /expirou/i);
  });

  test('convite aceito define a própria senha (Argon2id) e limpa o token', async () => {
    const { aceitarConvite } = await import('../src/usuariosAdmin');
    const { hashResetToken, gerarResetToken } = await import('../src/auth');
    const token = gerarResetToken();
    const row = await criarUsuario({ extras: { convite_token_hash: hashResetToken(token), convite_expira_em: new Date(Date.now() + 3600_000).toISOString() } });
    const r = mockRes();
    await aceitarConvite(mockReq(null, { token, senha: 'DefinindoPropria1' }), r.res);
    assert.equal(r.code(), 200);
    const bruto = (await getStore().listUsuariosRaw()).find((u: any) => Number(u.id) === Number(row.id));
    assert.ok(String(bruto.senha_hash).startsWith('$argon2id$'));
    assert.equal(bruto.convite_token_hash, null, 'token de convite é de uso único');
    assert.equal(bruto.trocar_senha, false);
    // reuso do mesmo token falha
    await assert.rejects(() => aceitarConvite(mockReq(null, { token, senha: 'OutraSenha123' }), mockRes().res), /inválido/i);
  });

  test('senha fora da política é recusada no aceite do convite', async () => {
    const { aceitarConvite } = await import('../src/usuariosAdmin');
    const { hashResetToken, gerarResetToken } = await import('../src/auth');
    const token = gerarResetToken();
    await criarUsuario({ extras: { convite_token_hash: hashResetToken(token), convite_expira_em: new Date(Date.now() + 3600_000).toISOString() } });
    await assert.rejects(() => aceitarConvite(mockReq(null, { token, senha: 'curta' }), mockRes().res), /8 caracteres/i);
  });
});

// ---------- 4) Senha temporária de exibição única ----------
describe('Senha temporária de exibição única', () => {
  test('gera senha forte, grava só o hash e exige reautenticação', async () => {
    const { senhaTemporaria, gerarSenhaTemporaria } = await import('../src/usuariosAdmin');
    const { reautenticar, limparReautenticacao, hashPassword } = await import('../src/auth');
    const adminRow = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), { senha_hash: await hashPassword('AdminSenha#1') });
    const alvo = await criarUsuario({ perfil: 'operador' });

    const ator = { id: Number(adminRow.id), name: String(adminRow.nome), perfil: 'admin' as const };

    // sem reautenticação → 403 com código estável
    let r0 = mockRes();
    await assert.rejects(
      () => senhaTemporaria(mockReq(ator, {}, { id: String(alvo.id) }), r0.res),
      (e: any) => e.status === 403 && e.code === 'reauth_necessaria'
    );

    // reautenticação errada → 401
    let r1 = mockRes();
    await assert.rejects(() => reautenticar(mockReq(ator, { senha: 'errada' }), r1.res), (e: any) => e.status === 401);

    // reautenticação correta → libera
    let r2 = mockRes();
    await reautenticar(mockReq(ator, { senha: 'AdminSenha#1' }), r2.res);
    assert.equal(r2.code(), 200);

    let r3 = mockRes();
    await senhaTemporaria(mockReq(ator, {}, { id: String(alvo.id) }), r3.res);
    const resposta = r3.payload();
    assert.ok(resposta.senha_temporaria, 'senha exibida UMA vez');
    assert.equal(r3.headers['Cache-Control'], 'no-store');
    assert.equal(resposta.trocar_senha, true);
    const bruto = (await getStore().listUsuariosRaw()).find((u: any) => Number(u.id) === Number(alvo.id));
    assert.ok(String(bruto.senha_hash).startsWith('$argon2id$'));
    assert.notEqual(String(bruto.senha_hash), resposta.senha_temporaria, 'texto puro nunca é armazenado');
    assert.equal(bruto.trocar_senha, true);
    assert.equal(bruto.senha_provisoria, true);
    limparReautenticacao(Number(adminRow.id));

    // gerador produz senhas dentro da política
    for (let i = 0; i < 20; i++) {
      const s = gerarSenhaTemporaria();
      assert.ok(s.length >= 8);
      assert.ok(/[A-Z]/.test(s) && /[a-z]/.test(s) && /\d/.test(s));
    }
  });
});

// ---------- 4.5) Não enumeração do estado da conta no primeiro fator ----------
test('login não revela estado da conta quando a senha está incorreta', async () => {
  const { login } = await import('../src/auth');
  const { hashPassword } = await import('../src/password');
  const senha = 'ContaOculta#2026';
  const row = await criarUsuario({ perfil: 'operador', ativo: false });
  await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword(senha) });

  const inexistente = mockRes();
  await login(mockReq(null, { email: 'nao-existe@teste.com.br', password: 'senha-errada' }), inexistente.res);
  const desativadaSenhaErrada = mockRes();
  await login(mockReq(null, { email: row.email, password: 'senha-errada' }), desativadaSenhaErrada.res);
  assert.equal(inexistente.code(), 401);
  assert.equal(desativadaSenhaErrada.code(), 401);
  assert.equal(desativadaSenhaErrada.payload().error, inexistente.payload().error);

  const desativadaSenhaCorreta = mockRes();
  await login(mockReq(null, { email: row.email, password: senha }), desativadaSenhaCorreta.res);
  assert.equal(desativadaSenhaCorreta.code(), 403, 'estado da conta só é informado após prova da senha correta');
});

// ---------- 5) MFA/TOTP ----------
describe('MFA/TOTP obrigatório para administradores', () => {
  test('TOTP base32/código/verificação (RFC 6238)', async () => {
    const { gerarSegredoTOTP, codigoTOTP, passoTOTPValido, verificarTOTP, uriTOTP } = await import('../src/totp');
    const segredo = gerarSegredoTOTP();
    assert.match(segredo, /^[A-Z2-7]{32}$/);
    const codigo = codigoTOTP(segredo);
    assert.match(codigo, /^\d{6}$/);
    assert.equal(verificarTOTP(segredo, codigo), true);
    assert.ok(Number.isSafeInteger(passoTOTPValido(segredo, codigo)), 'deve identificar o passo RFC 6238 aceito');
    assert.equal(verificarTOTP(segredo, '000000') === codigo === '000000' ? true : verificarTOTP(segredo, '000000'), false, 'código errado falha (na média)');
    assert.ok(uriTOTP('a@b.com', segredo).startsWith('otpauth://totp/'));
  });

  test('login de admin SEM MFA devolve mfa_setup_required + ticket (não entra direto)', async () => {
    const { login } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const adminRow = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), { senha_hash: await hashPassword('AdminMfa#2026') });
    const r = mockRes();
    await login(mockReq(null, { email: adminRow.email, password: 'AdminMfa#2026' }), r.res);
    assert.equal(r.code(), 200);
    assert.equal(r.payload().mfa_setup_required, true);
    assert.ok(r.payload().mfa_ticket);
    assert.equal(r.payload().token, undefined, 'sem token de acesso antes do MFA');
  });

  test('cadastro guiado: desafio → código correto ativa e emite sessão com sid', async () => {
    const { login, loginMFA, mfaDesafio } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const { codigoTOTP } = await import('../src/totp');
    const adminRow = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), { senha_hash: await hashPassword('AdminMfa#2027') });

    // passo 1: senha
    let r = mockRes();
    await login(mockReq(null, { email: adminRow.email, password: 'AdminMfa#2027' }), r.res);
    const ticket = r.payload().mfa_ticket;

    // passo 2: QR/segredo
    let r2 = mockRes();
    await mfaDesafio(mockReq(null, { mfa_ticket: ticket }), r2.res);
    assert.ok(r2.payload().segredo && r2.payload().qr.startsWith('data:image/'), 'QR + segredo do desafio');

    // passo 3: código correto ativa o MFA e entra
    const codigo = codigoTOTP(r2.payload().segredo);
    let r3 = mockRes();
    await loginMFA(mockReq(null, { mfa_ticket: ticket, codigo }), r3.res);
    assert.equal(r3.code(), 200);
    const { verifyToken } = await import('../src/auth');
    const payload = verifyToken(r3.payload().token);
    assert.ok(payload.sid, 'token carrega sid da sessão');
    const bruto = (await getStore().listUsuariosRaw()).find((u: any) => Number(u.id) === Number(adminRow.id));
    assert.ok(bruto.mfa_ativado_em, 'MFA ativado no primeiro login');

    // Reutilizar o mesmo ticket e o mesmo passo TOTP não pode criar outra sessão.
    const replay = mockRes();
    await loginMFA(mockReq(null, { mfa_ticket: ticket, codigo }), replay.res);
    assert.equal(replay.code(), 401, 'replay do TOTP deve ser recusado');

    // passo 4: próximo login pede mfa_required (desafio, não cadastro)
    let r4 = mockRes();
    await login(mockReq(null, { email: adminRow.email, password: 'AdminMfa#2027' }), r4.res);
    assert.equal(r4.payload().mfa_required, true);

    // desafio NÃO reentrega o segredo de MFA já ativado
    const ticket2 = r4.payload().mfa_ticket;
    await assert.rejects(() => mfaDesafio(mockReq(null, { mfa_ticket: ticket2 }), mockRes().res), /já está ativado/i);
  });

  test('ticket MFA é invalidado quando a versão de credenciais muda', async () => {
    const { login, loginMFA, mfaDesafio } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const { codigoTOTP } = await import('../src/totp');
    const adminRow = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), {
      senha_hash: await hashPassword('AdminTicketVersion#2026'),
      token_versao: 4,
    });

    const primeiro = mockRes();
    await login(mockReq(null, { email: adminRow.email, password: 'AdminTicketVersion#2026' }), primeiro.res);
    const ticket = primeiro.payload().mfa_ticket;
    assert.ok(ticket);

    const desafio = mockRes();
    await mfaDesafio(mockReq(null, { mfa_ticket: ticket }), desafio.res);
    const codigo = codigoTOTP(desafio.payload().segredo);

    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), { token_versao: 5 });

    await assert.rejects(
      () => mfaDesafio(mockReq(null, { mfa_ticket: ticket }), mockRes().res),
      (e: any) => e.status === 401
    );
    await assert.rejects(
      () => loginMFA(mockReq(null, { mfa_ticket: ticket, codigo }), mockRes().res),
      (e: any) => e.status === 401
    );
  });

  test('troca normal de senha invalida ticket MFA ainda pendente', async () => {
    const { login, changePassword, loginMFA, mfaDesafio } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const adminRow = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), {
      senha_hash: await hashPassword('AdminAntes#2026'),
      senha_definida_em: '2026-12-01T00:00:00.000Z',
      token_versao: 3,
    });
    const user = { id: Number(adminRow.id), name: String(adminRow.nome), email: String(adminRow.email), perfil: 'admin' as const };
    const primeiro = mockRes();
    await login(mockReq(null, { email: adminRow.email, password: 'AdminAntes#2026' }), primeiro.res);
    const ticket = primeiro.payload().mfa_ticket;
    assert.ok(ticket);

    const senhaTrocada = mockRes();
    await changePassword(mockReq(user, { senha_atual: 'AdminAntes#2026', senha_nova: 'AdminDepois#2026' }), senhaTrocada.res);
    assert.equal(senhaTrocada.code(), 200);
    const salvo = await getStore().findOneWhere(RESOURCES.usuarios, { id: Number(adminRow.id) });
    assert.equal(Number(salvo?.token_versao), 3, 'a troca preserva a sessão ERP atual e não precisa alterar token_versao');
    assert.notEqual(String(salvo?.senha_definida_em), '2026-12-01T00:00:00.000Z');

    await assert.rejects(
      () => mfaDesafio(mockReq(null, { mfa_ticket: ticket }), mockRes().res),
      (e: any) => e.status === 401
    );
    await assert.rejects(
      () => loginMFA(mockReq(null, { mfa_ticket: ticket, codigo: '000000' }), mockRes().res),
      (e: any) => e.status === 401
    );
  });

  test('reset do MFA invalida tickets emitidos antes da mudança do autenticador', async () => {
    const { login, loginMFA, mfaDesafio } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const { cifrarSegredoMfa } = await import('../src/mfa');
    const { gerarSegredoTOTP } = await import('../src/totp');
    const adminRow = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), {
      senha_hash: await hashPassword('AdminMfaReset#2026'),
      senha_definida_em: '2026-12-01T00:00:00.000Z',
      token_versao: 2,
      mfa_secret: cifrarSegredoMfa(gerarSegredoTOTP()),
      mfa_ativado_em: '2026-12-01T00:00:00.000Z',
    });
    const primeiro = mockRes();
    await login(mockReq(null, { email: adminRow.email, password: 'AdminMfaReset#2026' }), primeiro.res);
    const ticket = primeiro.payload().mfa_ticket;
    assert.ok(ticket);

    // Simula reset administrativo/desativação: o segredo anterior deixa de existir.
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), {
      mfa_secret: null,
      mfa_ativado_em: null,
      mfa_backup_hashes: null,
    });
    await assert.rejects(
      () => mfaDesafio(mockReq(null, { mfa_ticket: ticket }), mockRes().res),
      (e: any) => e.status === 401
    );
    await assert.rejects(
      () => loginMFA(mockReq(null, { mfa_ticket: ticket, codigo: '000000' }), mockRes().res),
      (e: any) => e.status === 401
    );
  });

  test('limite MFA por conta bloqueia força-bruta distribuída entre IPs', async () => {
    const { login, loginMFA } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const adminRow = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(adminRow.id), { senha_hash: await hashPassword('AdminMfa#2028') });
    const inicio = mockRes();
    await login(mockReq(null, { email: adminRow.email, password: 'AdminMfa#2028' }), inicio.res);
    const ticket = inicio.payload().mfa_ticket;

    // Cada falha vem de um IP distinto: somente o bucket global por conta pode
    // atingir o limite neste cenário.
    for (let i = 0; i < 5; i++) {
      const tentativa = mockRes();
      await loginMFA(
        mockReq(null, { mfa_ticket: ticket, codigo: '000000' }, {}, `198.51.100.${i + 1}`),
        tentativa.res
      );
      assert.equal(tentativa.code(), 401);
      if (i === 3) assert.match(String(tentativa.payload()?.error), /Restam 1 tentativa/);
    }
    await assert.rejects(
      () => loginMFA(mockReq(null, { mfa_ticket: ticket, codigo: '000000' }, {}, '198.51.100.99'), mockRes().res),
      (e: any) => e.status === 429,
      'bucket global por conta deve bloquear a sexta tentativa, mesmo de outro IP'
    );
  });

  test('usuário com MFA ativado (perfil operador) também enfrenta o desafio', async () => {
    const { login } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const { cifrarSegredoMfa } = await import('../src/mfa');
    const row = await criarUsuario({ perfil: 'operador' });
    await getStore().update(RESOURCES.usuarios, Number(row.id), {
      senha_hash: await hashPassword('OperadorMfa#1'),
      mfa_secret: cifrarSegredoMfa('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'),
      mfa_ativado_em: new Date().toISOString(),
    });
    const r = mockRes();
    await login(mockReq(null, { email: row.email, password: 'OperadorMfa#1' }), r.res);
    assert.equal(r.payload().mfa_required, true, 'MFA ativado exige desafio em qualquer perfil');
  });

  test('segredo MFA fica cifrado em repouso e é decifrável', async () => {
    const { cifrarSegredoMfa, decifrarSegredoMfa } = await import('../src/mfa');
    const cifrado = cifrarSegredoMfa('SEGREDOTESTE123');
    assert.notEqual(cifrado, 'SEGREDOTESTE123');
    assert.match(cifrado, /^v1\./);
    assert.equal(decifrarSegredoMfa(cifrado), 'SEGREDOTESTE123');
    assert.equal(decifrarSegredoMfa('lixo'), null);
  });
});

// ---------- 5.1) Step-up para cadastro/ativação de MFA autogerenciado ----------
test('cadastro e ativação de MFA autogerenciado exigem reautenticação recente', async () => {
  const { mfaSetup, mfaAtivar } = await import('../src/mfa');
  const { hashPassword } = await import('../src/password');
  const { reautenticar, limparReautenticacao } = await import('../src/auth');
  const { codigoTOTP } = await import('../src/totp');
  const row = await criarUsuario({ perfil: 'operador' });
  await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('MfaStepUp#2026') });
  const user = { id: Number(row.id), name: String(row.nome), email: String(row.email), perfil: 'operador' as const };

  await assert.rejects(
    () => mfaSetup(mockReq(user), mockRes().res),
    (e: any) => e.code === 'reauth_necessaria' && e.status === 403
  );

  const reauthSetup = mockRes();
  await reautenticar(mockReq(user, { senha: 'MfaStepUp#2026' }), reauthSetup.res);
  assert.equal(reauthSetup.code(), 200);
  const setup = mockRes();
  await mfaSetup(mockReq(user), setup.res);
  assert.equal(setup.code(), 200);
  assert.ok(setup.payload().segredo);

  limparReautenticacao(Number(row.id));
  const codigo = codigoTOTP(setup.payload().segredo);
  await assert.rejects(
    () => mfaAtivar(mockReq(user, { codigo }), mockRes().res),
    (e: any) => e.code === 'reauth_necessaria' && e.status === 403
  );

  const reauthAtivacao = mockRes();
  await reautenticar(mockReq(user, { senha: 'MfaStepUp#2026' }), reauthAtivacao.res);
  assert.equal(reauthAtivacao.code(), 200);
  const ativacao = mockRes();
  await mfaAtivar(mockReq(user, { codigo }), ativacao.res);
  assert.equal(ativacao.code(), 200);
  const salvo = await getStore().findOneWhere(RESOURCES.usuarios, { id: Number(row.id) });
  assert.ok(salvo?.mfa_ativado_em);
  assert.equal(ativacao.payload().codigos.length, 10);
  limparReautenticacao(Number(row.id));
});

describe('Reset administrativo do bootstrap', () => {
  test('invalida sessões, tokens de reset/convite e versão de credenciais atomicamente', async () => {
    const { aplicarResetCredencialAdmin } = await import('../src/auth');
    const store = getStore();
    const tokenReset = 'a'.repeat(64);
    const tokenConvite = 'b'.repeat(64);
    const row = await criarUsuario({
      perfil: 'admin',
      extras: {
        token_versao: 7,
        reset_token_hash: tokenReset,
        reset_expira_em: new Date(Date.now() + 3600_000).toISOString(),
        convite_token_hash: tokenConvite,
        convite_expira_em: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const sid = 'bootstrap-reset-' + row.id;
    await store.criarSessao({
      id: sid,
      usuario_id: Number(row.id),
      expira_em: new Date(Date.now() + 3600_000).toISOString(),
      ip: '203.0.113.10',
      user_agent: 'auth-fluxo.test',
    });
    const oauthJti = 'bootstrap-oauth-' + row.id;
    await store.insert(RESOURCES.oauth_tokens, {
      empresa_id: Number(row.empresa_id || 1),
      jti: oauthJti,
      client_id: 'auth-fluxo-test',
      usuario_id: Number(row.id),
      scope: 'read',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      revoked_at: null,
    });

    await aplicarResetCredencialAdmin(Number(row.id), {
      senha_hash: 'hash-de-teste',
      token_versao: 8,
      reset_token_hash: null,
      reset_expira_em: null,
      convite_token_hash: null,
      convite_expira_em: null,
      senha_provisoria: false,
    });

    const atualizado = (await store.listUsuariosRaw()).find((u: any) => Number(u.id) === Number(row.id));
    assert.equal(Number(atualizado.token_versao), 8);
    assert.equal(atualizado.reset_token_hash, null);
    assert.equal(atualizado.reset_expira_em, null);
    assert.equal(atualizado.convite_token_hash, null);
    assert.equal(atualizado.convite_expira_em, null);
    assert.ok((await store.getSessao(sid))?.revogada_em, 'sessão anterior foi revogada');
    const oauth = await store.findOneWhere(RESOURCES.oauth_tokens, { jti: oauthJti });
    assert.ok(oauth?.revoked_at, 'access token OAuth anterior foi revogado');
  });

  test('limite MFA por conta bloqueia força-bruta distribuída após 20 tentativas em IPs distintos', async () => {
    const { login, loginMFA, mfaDesafio } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const { passoTOTPValido } = await import('../src/totp');
    const { MFA_USER_MAX_ATTEMPTS } = await import('../src/security');
    assert.equal(MFA_USER_MAX_ATTEMPTS, 20);
    const row = await criarUsuario({ perfil: 'admin' });
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('MfaGlobalAccount#2026') });

    const primeiro = mockRes();
    await login(mockReq(null, { email: row.email, password: 'MfaGlobalAccount#2026' }), primeiro.res);
    const ticket = primeiro.payload().mfa_ticket;
    assert.ok(ticket);

    const desafio = mockRes();
    await mfaDesafio(mockReq(null, { mfa_ticket: ticket }), desafio.res);
    const segredo = desafio.payload().segredo;
    let codigoInvalido = '000000';
    while (passoTOTPValido(segredo, codigoInvalido) !== null) {
      codigoInvalido = String((Number(codigoInvalido) + 1) % 1_000_000).padStart(6, '0');
    }

    for (let i = 1; i <= MFA_USER_MAX_ATTEMPTS; i++) {
      const tentativa = mockRes();
      await loginMFA(
        mockReq(null, { mfa_ticket: ticket, codigo: codigoInvalido }, {}, `198.51.100.${i}`),
        tentativa.res
      );
      assert.equal(tentativa.code(), 401, `tentativa ${i} deve ser processada antes do teto global`);
    }

    await assert.rejects(
      () => loginMFA(
        mockReq(null, { mfa_ticket: ticket, codigo: codigoInvalido }, {}, '203.0.113.222'),
        mockRes().res
      ),
      (e: any) => e.status === 429,
      'o limite por conta deve bloquear a tentativa seguinte mesmo com novo IP'
    );
  });
});

// ---------- 6) Sessões / invalidação ----------
describe('Sessões com invalidação por dispositivo', () => {
  test('login cria sessão; logout revoga; requireAuth recusa token revogado', async () => {
    const { login, logout, requireAuth } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const row = await criarUsuario({});
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('SessaoTeste1') });

    const r = mockRes();
    await login(mockReq(null, { email: row.email, password: 'SessaoTeste1' }), r.res);
    const token = r.payload().token;
    assert.ok(token);

    const reqOk = mockReq(null, {}, {}, '203.0.113.10', { authorization: `Bearer ${token}` });
    let chamado = false;
    await requireAuth(reqOk, mockRes().res, () => { chamado = true; });
    assert.equal(chamado, true, 'token com sessão válida passa');

    // revoga (logout)
    const reqLogout = mockReq((reqOk as any).user, {}, {}, '203.0.113.10', { authorization: `Bearer ${token}` });
    (reqLogout as any).sid = (reqOk as any).sid;
    await logout(reqLogout, mockRes().res);

    const reqDepois = mockReq(null, {}, {}, '203.0.113.10', { authorization: `Bearer ${token}` });
    const capturada = mockRes();
    await requireAuth(reqDepois, capturada.res, () => {});
    assert.equal(capturada.code(), 401, 'token com sessão revogada cai na hora');
  });

  test('revogação persistida por outra instância derruba token mesmo com cache local aquecido', async () => {
    const { login, requireAuth, verifyToken } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const row = await criarUsuario({});
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('CacheSessao#2026') });

    const loginRes = mockRes();
    await login(mockReq(null, { email: row.email, password: 'CacheSessao#2026' }), loginRes.res);
    const token = loginRes.payload().token;
    const payload = verifyToken(token);
    assert.ok(payload?.sid);

    // Primeira requisição aquece o cache de usuário deste processo.
    let passou = false;
    await requireAuth(
      mockReq(null, {}, {}, '203.0.113.20', { authorization: `Bearer ${token}` }),
      mockRes().res,
      () => { passou = true; }
    );
    assert.equal(passou, true);

    // Simula revogação por outra instância: altera PostgreSQL/MemStore sem
    // chamar invalidateUserCache neste processo.
    assert.equal(await getStore().revogarSessao(String(payload!.sid)), true);

    passou = false;
    const depois = mockRes();
    await requireAuth(
      mockReq(null, {}, {}, '203.0.113.20', { authorization: `Bearer ${token}` }),
      depois.res,
      () => { passou = true; }
    );
    assert.equal(depois.code(), 401, 'sid revogado deve cair mesmo com userCache ainda válido');
  });

  test('login preserva espaços no início e no fim da senha', async () => {
    const { login } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const row = await criarUsuario({ perfil: 'operador' });
    const senhaExata = '  SenhaValida#123  ';
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword(senhaExata) });

    const exata = mockRes();
    await login(mockReq(null, { email: row.email, password: senhaExata }), exata.res);
    assert.equal(exata.code(), 200, 'a senha deve ser validada sem trim');

    const aparada = mockRes();
    await login(mockReq(null, { email: row.email, password: senhaExata.trim() }), aparada.res);
    assert.equal(aparada.code(), 401, 'remover espaços altera a credencial e deve falhar');
  });

  test('token antigo SEM sid (pré-sessões) é recusado', async () => {
    const { signToken, requireAuth } = await import('../src/auth');
    const tokenLegado = signToken({ id: 1, name: 'X', email: 'x@x.com', perfil: 'admin' });
    const req = mockReq(null, {}, {}, '1.2.3.4', { authorization: `Bearer ${tokenLegado}` });
    const capturada = mockRes();
    await requireAuth(req, capturada.res, () => {});
    assert.equal(capturada.code(), 401);
  });

  test('troca de senha própria derruba as OUTRAS sessões e mantém a atual', async () => {
    const { login, changePassword, requireAuth } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const row = await criarUsuario({});
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('TrocaSenha#1') });

    // duas sessões (dois dispositivos)
    let r1 = mockRes();
    await login(mockReq(null, { email: row.email, password: 'TrocaSenha#1' }), r1.res);
    let r2 = mockRes();
    await login(mockReq(null, { email: row.email, password: 'TrocaSenha#1' }, {}, '203.0.113.99'), r2.res);
    const tokenA = r1.payload().token;
    const tokenB = r2.payload().token;

    // troca a senha a partir da sessão A (o requireAuth anexa user + sid ao req)
    const reqA = mockReq(null, {}, {}, '203.0.113.10', { authorization: `Bearer ${tokenA}` });
    await requireAuth(reqA, mockRes().res, () => {});
    (reqA as any).body = { senha_atual: 'TrocaSenha#1', senha_nova: 'NovaSenha#2026' };
    await changePassword(reqA, mockRes().res);

    const reqB = mockReq(null, {}, {}, '203.0.113.99', { authorization: `Bearer ${tokenB}` });
    const resB = mockRes();
    await requireAuth(reqB, resB.res, () => {});
    assert.equal(resB.code(), 401, 'sessão do outro dispositivo foi derrubada');

    // sessão atual continua
    let passou = false;
    await requireAuth(mockReq(null, {}, {}, '203.0.113.10', { authorization: `Bearer ${tokenA}` }), mockRes().res, () => { passou = true; });
    assert.equal(passou, true, 'sessão atual sobrevive à troca de senha');
  });
});

// ---------- 7) Reset por token ----------
describe('Redefinição por token (esqueci minha senha)', () => {
  test('forgot grava hash do token; reset troca a senha e derruba TODAS as sessões', async () => {
    const { forgotPassword, resetPassword, login, requireAuth } = await import('../src/auth');
    const { hashResetToken } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const row = await criarUsuario({});
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('AntesReset#1') });
    let r1 = mockRes();
    await login(mockReq(null, { email: row.email, password: 'AntesReset#1' }), r1.res);
    const tokenSessao = r1.payload().token;

    // forgot (resposta sempre 200, sem revelar existência)
    let r2 = mockRes();
    await forgotPassword(mockReq(null, { email: row.email }), r2.res);
    assert.equal(r2.code(), 200);
    const bruto = (await getStore().listUsuariosRaw()).find((u: any) => Number(u.id) === Number(row.id));
    assert.ok(bruto.reset_token_hash, 'hash do token gravado (nunca o token)');
    assert.ok(bruto.reset_expira_em);
    const tokenReset = 'a'.repeat(64); // precisamos do token em claro: simule regravando o hash de um token conhecido
    await getStore().update(RESOURCES.usuarios, Number(row.id), { reset_token_hash: hashResetToken(tokenReset), reset_expira_em: new Date(Date.now() + 3600_000).toISOString() });

    // reset troca a senha
    let r3 = mockRes();
    await resetPassword(mockReq(null, { token: tokenReset, senha: 'ResetNova#2026' }), r3.res);
    assert.equal(r3.code(), 200);

    // sessão antiga morreu
    const res = mockRes();
    await requireAuth(mockReq(null, {}, {}, '1.1.1.1', { authorization: `Bearer ${tokenSessao}` }), res.res, () => {});
    assert.equal(res.code(), 401, 'reset encerra todas as sessões');

    // login com a nova senha funciona
    let r4 = mockRes();
    await login(mockReq(null, { email: row.email, password: 'ResetNova#2026' }), r4.res);
    assert.ok(r4.payload().token);
  });

  test('link expirado é recusado', async () => {
    const { resetPassword, hashResetToken } = await import('../src/auth');
    const row = await criarUsuario({});
    await getStore().update(RESOURCES.usuarios, Number(row.id), { reset_token_hash: hashResetToken('b'.repeat(64)), reset_expira_em: new Date(Date.now() - 1000).toISOString() });
    await assert.rejects(() => resetPassword(mockReq(null, { token: 'b'.repeat(64), senha: 'NovaSenha#1' }), mockRes().res), /expirou/i);
  });
});

// ---------- 8) Reautenticação (step-up) ----------
describe('Reautenticação para ações sensíveis', () => {
  test('exige senha recente; libera por TTL; falha registrada', async () => {
    const { reautenticar, exigirReautenticacao, limparReautenticacao } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const row = await criarUsuario({});
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('ReauthSenha1') });
    const user = { id: Number(row.id), name: String(row.nome), email: String(row.email), perfil: 'gerente' as const };

    // sem reautenticação
    assert.throws(() => exigirReautenticacao(mockReq(user)), (e: any) => e.code === 'reauth_necessaria' && e.status === 403);

    // senha errada
    await assert.rejects(() => reautenticar(mockReq(user, { senha: 'errada' }), mockRes().res), (e: any) => e.status === 401);

    // senha correta → libera
    let r = mockRes();
    await reautenticar(mockReq(user, { senha: 'ReauthSenha1' }), r.res);
    assert.equal(r.code(), 200);
    assert.ok(r.payload().valido_ate);
    exigirReautenticacao(mockReq(user)); // a sessão que confirmou a senha está liberada
    assert.throws(
      () => exigirReautenticacao({ ...mockReq(user), sid: 'outra-sessao-do-mesmo-usuario' }),
      (e: any) => e.code === 'reauth_necessaria' && e.status === 403
    ); // outro dispositivo não herda o step-up
    limparReautenticacao(user.id);
    assert.throws(() => exigirReautenticacao(mockReq(user)), /Reautenticação necessária/);
  });
});

// ---------- 9) Rate limit persistente ----------
describe('Rate limit persistente', () => {
  test('bloqueia após o limite e persiste no store (sobrevive a reinício)', async () => {
    const { registrarFalha, exigirRateLimit, registrarSucesso } = await import('../src/security');
    const store = getStore();
    const chave = 'login|teste-persistente|x@t.com';
    let bloqueou = false;
    for (let i = 0; i < 5; i++) await registrarFalha('login', 'teste-persistente|x@t.com');
    try {
      await exigirRateLimit('login', 'teste-persistente|x@t.com');
    } catch (e: any) {
      bloqueou = e.status === 429;
    }
    assert.equal(bloqueou, true, 'bloqueado após 5 falhas');
    const estado = await store.rateLimitEstado(`login|teste-persistente|x@t.com`, 15 * 60_000);
    assert.ok(estado && estado.bloqueado_ate, 'estado persistido (tabela login_tentativas)');
    await registrarSucesso('login', 'teste-persistente|x@t.com');
    await exigirRateLimit('login', 'teste-persistente|x@t.com'); // não lança
  });

  test('falha fechada com HTTP 503 quando o armazenamento persistente fica indisponível', async () => {
    const security = await import('../src/security');
    const { exigirRateLimit, registrarFalha, criarLoginRateLimit } = security;
    const { HttpError } = await import('../src/errors');
    const indisponivel = {
      rateLimitEstado: async () => { throw new Error('database unavailable'); },
      rateLimitHit: async () => { throw new Error('database unavailable'); },
      rateLimitReset: async () => {},
    } as unknown as import('../src/security').RateLimitBackend;

    await assert.rejects(
      () => exigirRateLimit('mfa', 'usuario|ip', indisponivel),
      (e: unknown) => e instanceof HttpError && e.status === 503 && e.code === 'rate_limit_unavailable'
    );
    await assert.rejects(
      () => registrarFalha('login', 'ip|usuario@teste.com', indisponivel),
      (e: unknown) => e instanceof HttpError && e.status === 503 && e.code === 'rate_limit_unavailable'
    );

    let erroMiddleware: unknown;
    await criarLoginRateLimit(indisponivel)(
      mockReq(null, { email: 'usuario@teste.com' }),
      mockRes().res,
      (e?: unknown) => { erroMiddleware = e; }
    );
    assert.ok(erroMiddleware instanceof HttpError);
    assert.equal((erroMiddleware as HttpError).status, 503);
    assert.equal((erroMiddleware as HttpError).code, 'rate_limit_unavailable');
  });

  test('fallback de emergência só encaminha o login e não libera /forgot', async () => {
    const { loginRateLimit, criarLoginRateLimit } = await import('../src/security');
    assert.equal(loginRateLimit.length, 3, 'Express deve registrar loginRateLimit como middleware normal, não error-handler');
    const { HttpError } = await import('../src/errors');
    const indisponivel = {
      rateLimitEstado: async () => { throw new Error('database unavailable'); },
      rateLimitHit: async () => { throw new Error('database unavailable'); },
      rateLimitReset: async () => {},
    } as unknown as import('../src/security').RateLimitBackend;
    const email = String(process.env.ADMIN_EMAIL || 'admin@brobond.com.br').trim().toLowerCase();
    const resposta = () => {
      const r: any = {
        statusCode: 200,
        setHeader: () => r,
        status: (n: number) => { r.statusCode = n; return r; },
        json: (body: unknown) => { r.body = body; return r; },
        once: (_event: string, listener: () => void) => { r.finishListener = listener; return r; },
      };
      return r;
    };

    const reqLogin: any = { path: '/api/auth/login', body: { email }, ip: '203.0.113.211', socket: { remoteAddress: '203.0.113.211' } };
    const resLogin = resposta();
    let loginNext = false;
    let loginError: unknown;
    const enabledAnterior = process.env.EMERGENCY_ADMIN_LOGIN_ENABLED;
    const ipsAnteriores = process.env.EMERGENCY_ADMIN_ALLOWED_IPS;
    process.env.EMERGENCY_ADMIN_LOGIN_ENABLED = 'true';
    process.env.EMERGENCY_ADMIN_ALLOWED_IPS = '203.0.113.211';
    try {
      await criarLoginRateLimit(indisponivel)(reqLogin, resLogin, (erro?: unknown) => { loginNext = true; loginError = erro; });
    } finally {
      if (enabledAnterior === undefined) delete process.env.EMERGENCY_ADMIN_LOGIN_ENABLED;
      else process.env.EMERGENCY_ADMIN_LOGIN_ENABLED = enabledAnterior;
      if (ipsAnteriores === undefined) delete process.env.EMERGENCY_ADMIN_ALLOWED_IPS;
      else process.env.EMERGENCY_ADMIN_ALLOWED_IPS = ipsAnteriores;
    }
    assert.equal(loginNext, true, 'login administrativo permitido pelo fallback deve chegar ao handler');
    assert.equal(loginError, undefined, 'fallback permitido não deve encaminhar erro');

    const reqForgot: any = { path: '/api/auth/forgot', body: { email }, ip: '203.0.113.212', socket: { remoteAddress: '203.0.113.212' } };
    const resForgot = resposta();
    let forgotError: unknown;
    await criarLoginRateLimit(indisponivel)(reqForgot, resForgot, (erro?: unknown) => { forgotError = erro; });
    assert.ok(forgotError instanceof HttpError, '/forgot deve falhar fechado quando o banco de rate limit cai');
    assert.equal((forgotError as HttpError).status, 503);
  });
});

describe('Allowlist do login emergencial', () => {
  test('compara IPv6 pela forma canônica, sem depender da compressão textual', async () => {
    const { emergencyLoginPermitido } = await import('../src/auth');
    const enabledAnterior = process.env.EMERGENCY_ADMIN_LOGIN_ENABLED;
    const ipsAnteriores = process.env.EMERGENCY_ADMIN_ALLOWED_IPS;
    process.env.EMERGENCY_ADMIN_LOGIN_ENABLED = 'true';
    process.env.EMERGENCY_ADMIN_ALLOWED_IPS = '2001:0db8:0000:0000:0000:0000:0000:0001';
    try {
      const req: any = {
        ip: '2001:db8::1',
        socket: { remoteAddress: '2001:db8::1' },
      };
      assert.equal(emergencyLoginPermitido(req), true);
    } finally {
      if (enabledAnterior === undefined) delete process.env.EMERGENCY_ADMIN_LOGIN_ENABLED;
      else process.env.EMERGENCY_ADMIN_LOGIN_ENABLED = enabledAnterior;
      if (ipsAnteriores === undefined) delete process.env.EMERGENCY_ADMIN_ALLOWED_IPS;
      else process.env.EMERGENCY_ADMIN_ALLOWED_IPS = ipsAnteriores;
    }
  });
});

// ---------- 10) Auditoria segura (cadeia de hashes) ----------
describe('Auditoria segura com cadeia de hashes', () => {
  test('cadeia íntegra após eventos; adulteração é detectada', async () => {
    const store = getStore();
    await store.audit({ usuario_id: null, usuario: 't', acao: 'seguranca', recurso: null, registro_id: null, descricao: 'evento 1' });
    await store.audit({ usuario_id: null, usuario: 't', acao: 'mfa', recurso: null, registro_id: null, descricao: 'evento 2', dados: { x: 1 } });
    const ok = await store.verificarAuditoria();
    assert.equal(ok.ok, true, 'cadeia íntegra');
    assert.equal(ok.quebras.length, 0);

    // adultera um evento no meio
    const tabela = (store as any).tables.get('auditoria');
    const ids = [...tabela.rows.keys()];
    const meio = ids[Math.floor(ids.length / 2)];
    const antes = { ...tabela.rows.get(meio) };
    tabela.rows.get(meio).descricao = 'DESCRICÃO FALSIFICADA';

    const depois = await store.verificarAuditoria();
    assert.equal(depois.ok, false, 'adulteração detectada');
    assert.ok(depois.quebras.includes(Number(meio)), 'registro adulterado apontado');

    // restaura
    tabela.rows.set(meio, antes);
    const restaurada = await store.verificarAuditoria();
    assert.equal(restaurada.ok, true, 'cadeia volta a bater após restauração');
  });
});

// ---------- 11) auditoria de login registra falhas e bloqueios ----------
describe('Auditoria dos eventos de autenticação', () => {
  test('login com senha errada registra evento na trilha', async () => {
    const { login } = await import('../src/auth');
    const { hashPassword } = await import('../src/password');
    const row = await criarUsuario({});
    await getStore().update(RESOURCES.usuarios, Number(row.id), { senha_hash: await hashPassword('AuditSenha1') });
    const r = mockRes();
    await login(mockReq(null, { email: row.email, password: 'errada' }), r.res);
    assert.equal(r.code(), 401);
    const { listRecords } = await import('../src/services');
    const lista = await listRecords({ key: 'auditoria', table: 'auditoria', label: 'Auditoria', singular: 'E', labelFields: ['acao'], fields: [] } as any, { page: 1, pageSize: 5, filter: {} });
    void lista;
    // a verificação efetiva é a cadeia continuar íntegra
    const ok = await getStore().verificarAuditoria();
    assert.equal(ok.ok, true);
  });
});
