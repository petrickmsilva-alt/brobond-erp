import assert from 'node:assert/strict';
import { test } from 'node:test';
import { round2 as round2Domain } from '../../packages/domain/src/numeros.js';
import { round2 as round2Server } from '../src/utils';

test('server reexports the canonical pure domain round2 implementation', () => {
  assert.equal(round2Server, round2Domain);
});

test('canonical round2 preserves the existing simple Math.round contract', () => {
  assert.equal(round2Domain(12.344), 12.34);
  assert.equal(round2Domain(12.345), 12.35);
  assert.equal(round2Domain(0), 0);
  assert.equal(round2Domain(-12.345), -12.34);
});
