import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { clearApiCache, isSharedDelegationContractPath } from './hmr-cache';

test('reloads a rebuilt delegation contract while preserving unrelated cached state', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aglit-contract-cache-'));
  const contract = path.join(root, 'packages/types/dist/employee-task-delegation.js');
  const unrelated = path.join(root, 'unrelated.cjs');
  const require = createRequire(path.join(root, 'entry.cjs'));
  mkdirSync(path.dirname(contract), { recursive: true });
  try {
    writeFileSync(contract, 'exports.version = 1;');
    writeFileSync(unrelated, 'module.exports = { resident: true };');
    const resident = require(unrelated);
    assert.equal(require(contract).version, 1);
    writeFileSync(contract, 'exports.version = 2; exports.employeeTaskOwnership = () => "owner";');
    assert.equal(require(contract).employeeTaskOwnership, undefined);

    clearApiCache();

    assert.equal(require(contract).version, 2);
    assert.equal(require(contract).employeeTaskOwnership(), 'owner');
    assert.equal(require(unrelated), resident);
  } finally {
    delete require.cache[contract];
    delete require.cache[unrelated];
    rmSync(root, { recursive: true, force: true });
  }
});

test('matches the exact built contract on Mac and Windows', () => {
  assert.equal(isSharedDelegationContractPath('/repo/packages/types/dist/employee-task-delegation.js'), true);
  assert.equal(isSharedDelegationContractPath('C:\\repo\\packages\\types\\dist\\employee-task-delegation.js'), true);
  assert.equal(isSharedDelegationContractPath('/repo/packages/types/dist/employee-task-delegation.d.ts'), false);
  assert.equal(isSharedDelegationContractPath('/repo/other/employee-task-delegation.js'), false);
});
