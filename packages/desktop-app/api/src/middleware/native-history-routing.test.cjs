const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

function load(file, imports = {}) {
  const module = { exports: {} };
  const code = transformSync(fs.readFileSync(path.join(__dirname, file), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  vm.runInNewContext(code, { module, exports: module.exports,
    require(id) { if (id in imports) return imports[id]; return require(id); } });
  return module.exports;
}
const owners = load('../services/provider/computer-use-history-owner.ts');
class NativeHistoryAccessError extends Error {}
const routing = load('native-history-routing.ts', {
  '../services/sdk/customer-guest-console-principal': { customerGuestConsoleReceipt: () => undefined },
  '../../source-development-sdk-operator': { isSourceDevelopmentSdkOperator: () => false },
  '../services/provider/computer-use-history-owner': owners,
  '@aglit-ai/runtime-api/node/conversations/session-config-utils': { getLocalSessionDeviceId: () => 'device' },
  '../services/provider/codex-session-history': { NativeHistoryAccessError },
});
const storage = { userDataPath: '/original/profile' };
const scope = { employeeId: 'employee', sourceSessionId: 'original-session' };
const request = () => ({ remoteUser: { email: 'owner@example.test' },
  authorizedSessionEventScope: { deviceId: 'device', canAccessAttention: () => false } });

test('the admitted original installation owner can list its own employee history', async () => {
  let current = true;
  const release = owners.mountComputerUseHistoryOwner(storage.userDataPath, async () => {
    if (!current) throw Error('Owner revoked');
    return { profileRoot: storage.userDataPath, deviceId: 'device', employeeId: 'employee',
      ownerId: 'owner-id', email: 'owner@example.test', sessionId: 'owner-session' };
  });
  try {
    await routing.assertNativeHistoryRequestAccess(request(), storage, { employeeId: 'employee' });
    current = false;
    await assert.rejects(routing.assertNativeHistoryRequestAccess(request(), storage, scope), { status: 403 });
  } finally { release(); }
});

test('original installation authority cannot be inherited by a different viewer, device, profile or employee', async () => {
  const release = owners.mountComputerUseHistoryOwner(storage.userDataPath, async () => ({
    profileRoot: storage.userDataPath, deviceId: 'device', employeeId: 'employee',
    ownerId: 'owner-id', email: 'owner@example.test', sessionId: 'owner-session',
  }));
  try {
    const viewer = request(); viewer.remoteUser.email = 'other@example.test';
    await assert.rejects(routing.assertNativeHistoryRequestAccess(viewer, storage, scope));
    const device = request(); device.authorizedSessionEventScope.deviceId = 'other-device';
    await assert.rejects(routing.assertNativeHistoryRequestAccess(device, storage, scope));
    await assert.rejects(routing.assertNativeHistoryRequestAccess(request(), { userDataPath: '/other/profile' }, scope));
    await assert.rejects(routing.assertNativeHistoryRequestAccess(request(), storage, { employeeId: 'other-employee' }));
  } finally { release(); }
});

test('routing fields and a claimed owner email do not replace consolidated remote admission', async () => {
  const req = { remoteUser: { email: 'owner@example.test' }, params: { employeeId: 'employee' },
    body: { authorizedSessionEventScope: { deviceId: 'device' }, role: 'owner' } };
  await assert.rejects(routing.assertNativeHistoryRequestAccess(req, storage, scope));
});

test('a scoped remote recipient can read only its independently authorized original chat', async () => {
  const req = request(); req.authorizedSessionEventScope.canAccessAttention = input =>
    input.employeeId === 'employee' && input.sessionId === 'original-session';
  await routing.assertNativeHistoryRequestAccess(req, storage, scope);
  await assert.rejects(routing.assertNativeHistoryRequestAccess(req, storage, { employeeId: 'employee', sourceSessionId: 'foreign-session' }));
  await assert.rejects(routing.assertNativeHistoryRequestAccess(req, storage, { employeeId: 'employee' }));
});

test('an installation capability removed during revalidation cannot authorize a request', async () => {
  const release = owners.mountComputerUseHistoryOwner(storage.userDataPath, async () => {
    release();
    return { profileRoot: storage.userDataPath, deviceId: 'device', employeeId: 'employee',
      ownerId: 'owner-id', email: 'owner@example.test', sessionId: 'owner-session' };
  });
  await assert.rejects(routing.assertNativeHistoryRequestAccess(request(), storage, scope), /Original Computer Use history owner required/);
});
