import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toHttpError } from '../src/services';

test('malformed JSON parser errors become the stable public HTTP 400 error', () => {
  const parserError = Object.assign(new SyntaxError('Unexpected token in JSON'), {
    type: 'entity.parse.failed',
  });

  const normalized = toHttpError(parserError);

  assert.equal(normalized.status, 400);
  assert.equal(normalized.message, 'JSON inválido no corpo da requisição');
  assert.equal(normalized.code, undefined);
  assert.equal(normalized.fields, undefined);
});
