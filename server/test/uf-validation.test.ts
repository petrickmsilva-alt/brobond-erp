import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UFS_BRASIL, ufValida as ufValidaCompartilhada } from '../../packages/domain/src/brasil';
import { UFS, ufValida } from '../src/documentos';

const UFS_OFICIAIS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

test('servidor preserva os aliases UFS e UFValida ligados à fonte compartilhada', () => {
  assert.strictEqual(UFS, UFS_BRASIL);
  assert.equal(UFS.length, 27);
  assert.deepEqual(UFS, UFS_OFICIAIS);
});

test('domínio compartilhado valida todas as 27 UFs oficiais', () => {
  for (const uf of UFS_OFICIAIS) {
    assert.equal(ufValidaCompartilhada(uf), true, `UF oficial rejeitada: ${uf}`);
    assert.equal(ufValidaCompartilhada(uf.toLowerCase()), true, `UF minúscula rejeitada: ${uf}`);
  }
});

test('contrato público do servidor aceita normalização e rejeita valores inválidos', () => {
  assert.equal(ufValida(' go '), true);
  for (const valor of ['', ' ', 'BR', 'XX', 'GO1', 'G O', null, undefined, 0, {}]) {
    assert.equal(ufValida(valor), false, `valor inválido aceito: ${String(valor)}`);
  }
});
