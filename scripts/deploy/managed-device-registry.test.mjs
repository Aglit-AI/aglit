import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const resolver = path.join(repoRoot, 'scripts/deploy/managed-device-registry.mts');

const runResolver = registry => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-device-registry-'));
  const registryPath = path.join(tempRoot, 'registry.json');
  fs.writeFileSync(registryPath, JSON.stringify(registry));
  try {
    return execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        resolver,
        'resolve-mac',
        '--registry',
        registryPath,
        '--device-id',
        'arm-device',
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, AGLIT_MANAGED_DEVICE_IDENTITY_SECRET_RESTORE: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
};

const armDevice = overrides => ({
  deviceId: 'arm-device',
  deviceName: 'Arm Guest',
  dns: 'arm-guest.example.test',
  platform: 'mac',
  rolloutEnabled: true,
  ...overrides,
});

test('rollout-enabled ARM devices must not target the physical host', () => {
  assert.throws(
    () => runResolver([armDevice({ runtimeTarget: 'host' })]),
    /must target a guest VM/
  );
});

test('rollout-enabled ARM devices require an explicit guest VM name', () => {
  assert.throws(() => runResolver([armDevice({})]), /must declare vmName/);
});

test('rollout-enabled ARM devices resolve as guest VM targets', () => {
  const result = JSON.parse(runResolver([armDevice({ vmName: 'tahoe-base' })]));
  assert.equal(result.runtimeTarget, 'vm');
  assert.equal(result.hostTargets.length, 0);
  assert.deepEqual(
    result.guestTargets.map(target => ({ deviceId: target.deviceId, vmName: target.vmName })),
    [{ deviceId: 'arm-device', vmName: 'tahoe-base' }]
  );
});

test('demo-tagged Mac guests carry the disclaimer flag into deployment', () => {
  const demo = JSON.parse(runResolver([armDevice({ vmName: 'tahoe-base', tags: ['demo'] })]));
  assert.equal(demo.guestTargets[0].isDemoComputer, true);

  const regular = JSON.parse(runResolver([armDevice({ vmName: 'tahoe-base' })]));
  assert.equal(regular.guestTargets[0].isDemoComputer, false);
});
