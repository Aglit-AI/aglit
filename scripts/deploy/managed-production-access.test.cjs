const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { assertProductionSigningRecipients, requiresPresignedMacPayload } = require('./managed-production-access.cjs');
const PRODUCTION_DEPLOYER_DEVICE_ID = '6274c588cc041450';

test('only the explicit sole Agle recipient can receive production signing keys', () => {
  assert.doesNotThrow(() => assertProductionSigningRecipients([{ deviceId: PRODUCTION_DEPLOYER_DEVICE_ID, productionDeployment: true }]));
  for (const targets of [undefined, [], [{}], [{ deviceId: 'ecc0ab8810cb1ebf' }],
    [{ deviceId: '9ebc83c5d85d7b0e' }], [{ deviceName: 'Agle' }], [{ deviceId: PRODUCTION_DEPLOYER_DEVICE_ID }],
    [{ deviceId: PRODUCTION_DEPLOYER_DEVICE_ID, productionDeployment: true, sourceAccess: 'demo-only' }],
    [{ deviceId: PRODUCTION_DEPLOYER_DEVICE_ID }, { deviceId: 'developer' }]]) {
    assert.throws(() => assertProductionSigningRecipients(targets), /only.*Agle/);
  }
});

test('code registry designates exactly Agle as the production signing recipient; Macs do not require full pre-signed bundles', () => {
  const registry = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../packages/public-api/src/worker/managed-device-registry.json')));
  assert.deepEqual(registry.filter(device => device.productionDeployment === true).map(device => device.deviceId), [PRODUCTION_DEPLOYER_DEVICE_ID]);
  assert.equal(requiresPresignedMacPayload([{ platform: 'mac', devices: [{ productionDeployment: true }] }]), false);
  assert.equal(requiresPresignedMacPayload([{ platform: 'mac', devices: [{}] }]), false);
  assert.equal(requiresPresignedMacPayload([{ platform: 'mac', devices: [] }]), false);
  assert.equal(requiresPresignedMacPayload([{ platform: 'win', devices: [{}] }]), false);
  assert.equal(requiresPresignedMacPayload([{ platform: 'mac', devices: [{ productionDeployment: true }, {}] }]), false);
});

test('actual deploy payload builder denies mixed recipients before reading signing bytes', () => {
  const source = fs.readFileSync(path.join(__dirname, 'deploy-remote-mac-app.sh'), 'utf8');
  const start = source.indexOf('const repoRoot = process.env.ROOT_DIR || process.cwd();');
  const end = source.indexOf('\nfor (const target of targets)', start);
  assert.ok(start >= 0 && end > start);
  let fileReads = 0;
  const context = {
    process: { env: { ROOT_DIR: path.resolve(__dirname, '../..'), AGLIT_MANAGED_SIGNING_KEYCHAIN_PATH: '/private/keychain' } },
    data: { guestTargets: [{ deviceId: PRODUCTION_DEPLOYER_DEVICE_ID }, { deviceId: 'developer' }] },
    path, require,
    fs: { realpathSync() { fileReads++; throw new Error('Private key read attempted'); } },
  };
  assert.throws(() => vm.runInNewContext(source.slice(start, end), context), /only.*Agle/);
  assert.equal(fileReads, 0);
});

test('existing fast deploy prepares Mac and Windows runtime deltas without a full Mac bundle', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../packages/desktop-app/scripts/deploy.js'), 'utf8');
  const start = source.indexOf('async function prepareManagedFastPayloads(');
  const end = source.indexOf('\nfunction reusePreparedManagedFastPayloads(', start);
  const calls = [];
  const context = {
    process: { env: {} }, Date, Set, requiresPresignedMacPayload,
    getReleaseDir: () => '/unused', buildManagedFastPathArtifacts: () => {}, log: () => {},
    prepareManagedMacFastPayload: async args => { calls.push(['mac', args.preferUnpackedRuntimeOnly]); return {}; },
    prepareManagedWindowsFastPayload: async args => { calls.push(['win', args.preferUnpackedRuntimeOnly]); return {}; },
  };
  vm.runInNewContext(source.slice(start, end), context);
  await context.prepareManagedFastPayloads({
    hosts: [{ platform: 'mac', devices: [{}] }, { platform: 'win', devices: [{}] }],
    preferUnpackedRuntimeOnly: true,
  });
  assert.deepEqual(calls, [['mac', true], ['win', true]]);
  calls.length = 0;
  await context.prepareManagedFastPayloads({
    hosts: [{ platform: 'mac', devices: [{ productionDeployment: true }] }],
    preferUnpackedRuntimeOnly: true,
  });
  assert.deepEqual(calls, [['mac', true]]);
});
