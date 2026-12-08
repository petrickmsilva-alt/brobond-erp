import assert from 'node:assert/strict';
import { test } from 'node:test';
import { round2 as round2Domain, somaMoeda as somaMoedaDomain } from '../../packages/domain/src/numeros';
import { round2 as round2Server, somaMoeda as somaMoedaServer } from '../src/utils';

test('server reexports the canonical pure domain round2 implementation', () => {
  assert.equal(round2Server, round2Domain);
});

test('server reexports the canonical domain money-sum implementation', () => {
  assert.equal(somaMoedaServer, somaMoedaDomain);
  assert.equal(somaMoedaDomain([0.1, 0.2, 0.3]), 0.6);
  assert.equal(somaMoedaDomain([1.005, 2.005]), 3.02);
});

test('canonical round2 preserves the existing simple Math.round contract', () => {
  assert.equal(round2Domain(12.344), 12.34);
  assert.equal(round2Domain(12.345), 12.35);
  assert.equal(round2Domain(0), 0);
  assert.equal(round2Domain(-12.345), -12.34);
});
