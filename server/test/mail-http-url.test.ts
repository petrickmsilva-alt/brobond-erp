import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMailHttpUrl } from '../src/mail';

test('e-mail HTTP usa Resend como endpoint padrão', () => {
  assert.equal(resolveMailHttpUrl({ NODE_ENV: 'production' }), 'https://api.resend.com/emails');
});

test('e-mail HTTP aceita o host oficial Resend em produção', () => {
  assert.equal(
    resolveMailHttpUrl({ NODE_ENV: 'production', MAIL_HTTP_URL: 'https://api.resend.com/emails' }),
    'https://api.resend.com/emails',
  );
});

test('e-mail HTTP recusa host arbitrário antes de enviar MAIL_HTTP_KEY', () => {
  assert.throws(
    () => resolveMailHttpUrl({ NODE_ENV: 'production', MAIL_HTTP_URL: 'https://attacker.example/send' }),
    /host oficial/i,
  );
});

test('provedor compatível customizado exige allowlist explícita do hostname', () => {
  assert.equal(
    resolveMailHttpUrl({
      NODE_ENV: 'production',
      MAIL_HTTP_URL: 'https://mail.brobond.example/v1/send',
      MAIL_HTTP_ALLOWED_HOSTS: 'mail.brobond.example',
    }),
    'https://mail.brobond.example/v1/send',
  );
  assert.throws(
    () => resolveMailHttpUrl({
      NODE_ENV: 'production',
      MAIL_HTTP_URL: 'https://mail.brobond.example.attacker.test/v1/send',
      MAIL_HTTP_ALLOWED_HOSTS: 'mail.brobond.example',
    }),
    /host oficial/i,
  );
});

test('e-mail HTTP recusa HTTP em produção', () => {
  assert.throws(
    () => resolveMailHttpUrl({
      NODE_ENV: 'production',
      MAIL_HTTP_URL: 'http://api.resend.com/emails',
    }),
    /HTTPS/i,
  );
});
