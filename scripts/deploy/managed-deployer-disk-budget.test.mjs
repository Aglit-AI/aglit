import assert from 'node:assert/strict';
import test from 'node:test';
import { assertDeployerDiskCapacity } from './managed-deployer-disk-budget.mjs';
const GIB = 1024 ** 3;
test('an installed runtime delta admits sufficient bounded headroom but rejects insufficient space', () => {
  assert.equal(assertDeployerDiskCapacity(21 * GIB, { runtimeDelta: true, dependenciesReady: true }), 16 * GIB);
  assert.throws(() => assertDeployerDiskCapacity(15 * GIB, { runtimeDelta: true, dependenciesReady: true }), /16 GiB/);
});
test('cold dependencies and full native builds retain the 25 GiB reserve', () => {
  assert.throws(() => assertDeployerDiskCapacity(21 * GIB, { runtimeDelta: true, dependenciesReady: false }), /25 GiB/);
  assert.throws(() => assertDeployerDiskCapacity(21 * GIB, { dependenciesReady: true }), /25 GiB/);
  assert.throws(() => assertDeployerDiskCapacity(NaN, {}), /25 GiB/);
});
