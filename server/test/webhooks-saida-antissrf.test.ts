// P2-01 — anti-SSRF em webhooks de saída. LOCAL: DNS e HTTP substituídos por dublês.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createHttpsServer, globalAgent } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const { enderecoInterno, hostnameInterno, destinoInterno, validarUrlWebhook, postar, conectarWebhookIpFixo } = await import(
  '../src/webhooks'
);

test('endereços internos são classificados (IPv4, IPv6 e IPv4 mapeado)', () => {
  const internos = [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '192.0.0.8', '198.18.0.1', '::1', '[::1]', '::', 'fd00::1',
    'fe80::1', 'ff02::1', '::ffff:10.0.0.5', '::ffff:127.0.0.1',
    '192.88.99.1', '192.175.48.1', '198.51.100.7', '203.0.113.9',
    '2001:db8::1', '2002:c000:0201::1', '3fff::1', '64:ff9b::a00:1',
  ];
  for (const ip of internos) assert.equal(enderecoInterno(ip), true, `${ip} deveria ser interno`);
  const publicos = ['8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '2001:4860::1', '::ffff:8.8.8.8'];
  for (const ip of publicos) assert.equal(enderecoInterno(ip), false, `${ip} deveria ser público`);
});

test('nomes de host internos por convenção são bloqueados sem DNS', () => {
  for (const h of ['localhost', 'api.localhost', 'impressora.local', 'svc.internal', 'metadata.google.internal']) {
    assert.equal(hostnameInterno(h), true, h);
  }
  assert.equal(hostnameInterno('hooks.exemplo.com.br'), false);
});

test('em produção, validarUrlWebhook exige HTTPS e recusa metadados/faixas internas', () => {
  const anterior = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.ok(validarUrlWebhook('http://hooks.exemplo.com.br/hook'));
    assert.ok(validarUrlWebhook('https://169.254.169.254/latest/meta-data'));
    assert.ok(validarUrlWebhook('https://100.64.1.1/hook'));
    assert.ok(validarUrlWebhook('https://[fd00::5]/hook'));
    assert.ok(validarUrlWebhook('https://[::ffff:10.0.0.5]/hook'));
    assert.ok(validarUrlWebhook('https://servico.internal/hook'));
    assert.ok(validarUrlWebhook('https://usuario:senha@hooks.exemplo.com.br/hook'));
    assert.equal(validarUrlWebhook('https://hooks.exemplo.com.br/brobond'), null);
  } finally {
    process.env.NODE_ENV = anterior;
  }
});

test('destinoInterno: qualquer endereço interno resolvido bloqueia; falha de resolução também', async () => {
  assert.ok(await destinoInterno('exemplo.com', async () => ['10.0.0.5']));
  assert.ok(await destinoInterno('exemplo.com', async () => ['93.184.216.34', '127.0.0.1']), 'um interno basta');
  assert.ok(await destinoInterno('exemplo.com', async () => { throw new Error('ENOTFOUND'); }), 'falha fechada');
  assert.ok(await destinoInterno('exemplo.com', async () => []), 'sem endereço = falha fechada');
  assert.equal(await destinoInterno('hooks.exemplo.com', async () => ['93.184.216.34']), null);
  assert.ok(await destinoInterno('10.0.0.1'), 'IP literal interno');
});

test('produção: destino que resolve para rede interna não recebe nenhuma requisição', async () => {
  let chamadas = 0;
  const r = await postar(
    'https://hooks.exemplo.com/x', '{}', 'user.created', null,
    { producao: true, resolver: async () => ['10.9.8.7'], fetch: (async () => { chamadas++; return new Response('ok'); }) as any }
  );
  assert.equal(chamadas, 0);
  assert.equal(r.estado, 'erro');
  assert.ok(!String(r.erro).includes('10.9.8.7'), 'mensagem não revela o endereço');
});

test('produção: conexão usa o IP validado e preserva o hostname original', async () => {
  let init: RequestInit | null = null;
  let destino: URL | null = null;
  let ipConectado = '';
  const r = await postar(
    'https://hooks.exemplo.com/x', '{"a":1}', 'user.created', 'segredo-teste',
    {
      producao: true,
      resolver: async () => ['93.184.216.34'],
      conectar: (async (u: URL, ip: string, i: RequestInit) => {
        destino = u;
        ipConectado = ip;
        init = i;
        return { status: 200, corpo: 'ok' };
      }),
    }
  );
  assert.equal(r.estado, 'ok');
  assert.equal(ipConectado, '93.184.216.34', 'conexão usa exatamente o IP que foi validado');
  assert.equal(destino?.hostname, 'hooks.exemplo.com');
  assert.equal(init?.method, 'POST');
  assert.equal(init?.redirect, 'manual');
});

test('transporte real conecta ao IP fixado e preserva Host e caminho originais', async () => {
  let hostRecebido = '';
  let enderecoRemoto = '';
  let caminhoRecebido = '';
  const server = createServer((req, res) => {
    hostRecebido = String(req.headers.host || '');
    enderecoRemoto = String(req.socket.remoteAddress || '');
    caminhoRecebido = String(req.url || '');
    res.end('ok');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;
    const resposta = await conectarWebhookIpFixo(
      new URL(`http://hooks.example.test:${port}/evento?origem=erp`),
      '127.0.0.1',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"evento":"teste"}',
        redirect: 'manual',
        signal: AbortSignal.timeout(1000),
      }
    );
    assert.equal(resposta.status, 200);
    assert.equal(resposta.corpo, 'ok');
    assert.equal(hostRecebido, `hooks.example.test:${port}`);
    assert.ok(enderecoRemoto.endsWith('127.0.0.1'), enderecoRemoto);
    assert.equal(caminhoRecebido, '/evento?origem=erp');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('HTTPS IP-pinned preserva SNI e valida o certificado pelo hostname original', async (t) => {
  const diretorio = mkdtempSync(join(tmpdir(), 'brobond-webhook-tls-'));
  const certPath = join(diretorio, 'cert.pem');
  const keyPath = join(diretorio, 'key.pem');
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath, '-days', '1',
      '-subj', '/CN=hooks.example.test',
      '-addext', 'subjectAltName=DNS:hooks.example.test',
    ], { stdio: 'ignore' });
  } catch {
    rmSync(diretorio, { recursive: true, force: true });
    t.skip('OpenSSL não está disponível para gerar o certificado efêmero de teste.');
    return;
  }

  const cert = readFileSync(certPath);
  const key = readFileSync(keyPath);
  const caAnterior = globalAgent.options.ca;
  globalAgent.options.ca = cert;
  let sniRecebido = '';
  let hostRecebido = '';
  const server = createHttpsServer({ cert, key }, (req, res) => {
    sniRecebido = (req.socket as TLSSocket).servername || '';
    hostRecebido = String(req.headers.host || '');
    res.end('tls-ok');
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;

    const resposta = await conectarWebhookIpFixo(
      new URL(`https://hooks.example.test:${port}/tls`),
      '127.0.0.1',
      { method: 'POST', headers: {}, body: '{}', signal: AbortSignal.timeout(1500) }
    );
    assert.equal(resposta.status, 200);
    assert.equal(resposta.corpo, 'tls-ok');
    assert.equal(sniRecebido, 'hooks.example.test');
    assert.equal(hostRecebido, `hooks.example.test:${port}`);

    await assert.rejects(
      conectarWebhookIpFixo(
        new URL(`https://wrong.example.test:${port}/tls`),
        '127.0.0.1',
        { method: 'GET', headers: {}, signal: AbortSignal.timeout(1500) }
      ),
      /certificate|hostname|altname/i
    );
  } finally {
    globalAgent.options.ca = caAnterior;
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(diretorio, { recursive: true, force: true });
  }
});

test('transporte IP-pinned respeita AbortSignal e encerra requisição pendente', async () => {
  const server = createServer(() => {
    // Mantém a resposta pendente para verificar o cancelamento do cliente.
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const pending = conectarWebhookIpFixo(
      new URL(`http://hooks.example.test:${address.port}/pendente`),
      '127.0.0.1',
      {
        method: 'POST',
        headers: {},
        body: '{}',
        signal: AbortSignal.timeout(50),
      }
    );
    await assert.rejects(pending, /abort/i);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('produção: recusa HTTP e nunca tenta resolver ou conectar', async () => {
  let dns = 0;
  let conexoes = 0;
  const r = await postar(
    'http://hooks.exemplo.com/x', '{}', 'user.created', null,
    {
      producao: true,
      resolver: async () => { dns++; return ['93.184.216.34']; },
      conectar: async () => { conexoes++; return { status: 200, corpo: 'ok' }; },
    }
  );
  assert.equal(r.estado, 'erro');
  assert.match(String(r.erro), /HTTPS/);
  assert.equal(dns, 0);
  assert.equal(conexoes, 0);
});

test('redirecionamento 3xx não é seguido e vira erro registrado', async () => {
  const r = await postar(
    'https://hooks.exemplo.com/x', '{}', 'user.created', null,
    { producao: false, fetch: (async () => new Response('', { status: 302, headers: { Location: 'http://169.254.169.254/' } })) as any }
  );
  assert.equal(r.estado, 'erro');
  assert.match(String(r.erro), /Redirecionamento não seguido/);
});

test('fora de produção não há verificação de DNS (ambientes de desenvolvimento seguem funcionando)', async () => {
  let dns = 0;
  const r = await postar(
    'http://localhost:9999/x', '{}', 'user.created', null,
    {
      producao: false,
      resolver: async () => { dns++; return ['127.0.0.1']; },
      fetch: (async () => new Response('', { status: 200 })) as any,
    }
  );
  assert.equal(dns, 0);
  assert.equal(r.estado, 'ok');
});
