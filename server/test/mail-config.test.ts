import test from 'node:test';
import assert from 'node:assert/strict';
import { emailConfigurado, mailHttpConfigurado, smtpConfigurado } from '../src/mail';

const KEYS = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'MAIL_HTTP_KEY',
  'MAIL_HTTP_URL',
  'MAIL_HTTP_FROM',
] as const;

function withEnv(values: Partial<Record<(typeof KEYS)[number], string>>, fn: () => void) {
  const previous = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
  try { fn(); }
  finally {
    for (const key of KEYS) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('SMTP é considerado configurado sem SMTP_PORT porque a porta padrão é 587', () => {
  withEnv({ SMTP_HOST: 'smtp.example.test', SMTP_USER: 'erp@example.test', SMTP_PASS: 'test-password' }, () => {
    assert.equal(smtpConfigurado(), true);
    assert.equal(emailConfigurado(), true);
  });
});

test('SMTP continua configurado quando uma porta explícita é informada', () => {
  withEnv({ SMTP_HOST: 'smtp.example.test', SMTP_PORT: '465', SMTP_USER: 'erp@example.test', SMTP_PASS: 'test-password' }, () => {
    assert.equal(smtpConfigurado(), true);
  });
});

test('SMTP não é configurado quando falta uma credencial obrigatória', () => {
  withEnv({ SMTP_HOST: 'smtp.example.test', SMTP_USER: 'erp@example.test' }, () => {
    assert.equal(smtpConfigurado(), false);
    assert.equal(emailConfigurado(), false);
  });
});

test('transporte HTTP continua válido e tem precedência independente do SMTP', () => {
  withEnv({ MAIL_HTTP_KEY: 'test-key', MAIL_HTTP_URL: 'https://mail.example.test/send' }, () => {
    assert.equal(mailHttpConfigurado(), true);
    assert.equal(emailConfigurado(), true);
    assert.equal(smtpConfigurado(), false);
  });
});
