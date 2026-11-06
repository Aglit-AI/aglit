const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runAvatarAction } = require('../../../dist/node/avatar/avatar-state.js');

function migratedProfile(t) {
  const userData = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-avatar-owner-')));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const employeeId = '719148f5-12ce-474f-9eae-3bacd2b45b0f';
  const sessionId = 'verified-chat';
  const identity = { kind: 'aglit-installed-employee-identity-v1', version: 1,
    employeeId, storageEmployeeId: 'root-agent', deviceId: 'original-device',
    deviceIdentityFingerprint: 'a'.repeat(64) };
  fs.writeFileSync(path.join(userData, 'installed-employee-identity.json'), JSON.stringify(identity), { mode: 0o600 });
  fs.writeFileSync(path.join(userData, 'installed-employee-identity-migration.json'), JSON.stringify({
    version: 1, state: 'complete', employeeId, deviceId: identity.deviceId,
    deviceIdentityFingerprint: identity.deviceIdentityFingerprint,
  }), { mode: 0o600 });
  const sessionRoot = path.join(userData, 'agents', 'root-agent', 'sessions', sessionId);
  fs.mkdirSync(sessionRoot, { recursive: true });
  return { scope: { userData, employeeId, sessionId }, sessionRoot };
}

test('avatar settings use the preserved session after an employee UUID migration', async t => {
  const { scope, sessionRoot } = migratedProfile(t);
  const initial = await runAvatarAction({ action: 'get' }, scope);
  assert.equal(initial.success, true);
  assert.equal(initial.state.avatar.format, 'gif');
  await runAvatarAction({ action: 'set_background', background: { color: '#123456' } }, scope);
  assert.equal(JSON.parse(fs.readFileSync(path.join(sessionRoot, 'storybook.json'), 'utf8')).background.color, '#123456');
  assert.equal(fs.existsSync(path.join(scope.userData, 'agents', scope.employeeId)), false);
});

test('another employee cannot inherit the installed employee storage binding', async t => {
  const { scope } = migratedProfile(t);
  await assert.rejects(runAvatarAction({ action: 'get' }, { ...scope,
    employeeId: '00000000-0000-4000-8000-000000000001' }));
});

test('an incomplete migration cannot expose avatar settings through its old folder', async t => {
  const { scope } = migratedProfile(t);
  const receipt = path.join(scope.userData, 'installed-employee-identity-migration.json');
  const journal = JSON.parse(fs.readFileSync(receipt, 'utf8'));
  fs.writeFileSync(receipt, JSON.stringify({ ...journal, state: 'pending' }));
  await assert.rejects(runAvatarAction({ action: 'get' }, scope), /migration is incomplete/);
});
