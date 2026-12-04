import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveProviderBaseUrl } from '../src/../..//modules/connectors/core/provider-url';

const ALLOWED = ['api.mercadopago.com'] as const;

test('usa o endpoint oficial padrão quando não há override', () => {
  assert.equal(
    resolveProviderBaseUrl('MERCADOPAGO_API_BASE_URL', 'https://api.mercadopago.com', 'MERCADOPAGO', ALLOWED, { NODE_ENV: 'production' }),
    'https://api.mercadopago.com',
  );
});

test('aceita somente host oficial HTTPS em produção', () => {
  assert.equal(
    resolveProviderBaseUrl('MERCADOPAGO_API_BASE_URL', 'https://api.mercadopago.com', 'MERCADOPAGO', ALLOWED, {
      NODE_ENV: 'production',
      MERCADOPAGO_API_BASE_URL: 'https://api.mercadopago.com/',
    }),
    'https://api.mercadopago.com',
  );
});

test('recusa host arbitrário em produção antes de enviar credenciais', () => {
  assert.throws(
    () => resolveProviderBaseUrl('MERCADOPAGO_API_BASE_URL', 'https://api.mercadopago.com', 'MERCADOPAGO', ALLOWED, {
      NODE_ENV: 'production',
      MERCADOPAGO_API_BASE_URL: 'https://attacker.example/api',
    }),
    /host oficial/i,
  );
});

test('recusa HTTP, porta não padrão, credenciais e query em produção', () => {
  for (const value of [
    'http://api.mercadopago.com',
    'https://api.mercadopago.com:444',
    'https://user:pass@api.mercadopago.com',
    'https://api.mercadopago.com?redirect=https://attacker.example',
  ]) {
    assert.throws(
      () => resolveProviderBaseUrl('MERCADOPAGO_API_BASE_URL', 'https://api.mercadopago.com', 'MERCADOPAGO', ALLOWED, {
        NODE_ENV: 'production',
        MERCADOPAGO_API_BASE_URL: value,
      }),
    );
  }
});

test('Render é tratado como produção mesmo se NODE_ENV estiver ausente', () => {
  assert.throws(
    () => resolveProviderBaseUrl('MERCADOPAGO_API_BASE_URL', 'https://api.mercadopago.com', 'MERCADOPAGO', ALLOWED, {
      RENDER_SERVICE_ID: 'srv-production',
      MERCADOPAGO_API_BASE_URL: 'https://attacker.example',
    }),
    /host oficial/i,
  );
});

test('ambiente local pode apontar para mock HTTP', () => {
  assert.equal(
    resolveProviderBaseUrl('MERCADOPAGO_API_BASE_URL', 'https://api.mercadopago.com', 'MERCADOPAGO', ALLOWED, {
      NODE_ENV: 'test',
      MERCADOPAGO_API_BASE_URL: 'http://127.0.0.1:4311',
    }),
    'http://127.0.0.1:4311',
  );
});
