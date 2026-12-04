import test from 'node:test';
import assert from 'node:assert/strict';
import { renderOAuthCallbackPage } from '../src/oauthCallbackHtml';

test('callback OAuth escapa HTML não confiável no título e na mensagem', () => {
  const html = renderOAuthCallbackPage(
    '<svg onload="alert(1)">Conector</svg>',
    '<script>alert("xss")</script><img src=x onerror=alert(2)>',
    false,
    'https://erp.example.test/conectores',
  );

  assert.ok(html.includes('&lt;svg onload=&quot;alert(1)&quot;&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'));
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<svg'), false);
});

test('callback OAuth escapa aspas e ampersands no atributo de retorno', () => {
  const html = renderOAuthCallbackPage(
    'Conector conectado',
    'Conta conectada.',
    true,
    'https://erp.example.test/conectores?next="x"&mode=1',
  );

  assert.ok(html.includes('href="https://erp.example.test/conectores?next=&quot;x&quot;&amp;mode=1"'));
});
