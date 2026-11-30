'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { signOutComputerUse } = require('./computer-use-sign-out.cjs');

function deps(revokeError) {
  const calls = [];
  return { calls, value: {
    registeredDevice: async () => 'device-1',
    disable: async () => { calls.push('disable'); },
    isDisabled: async () => true,
    revoke: async () => { calls.push('revoke'); if (revokeError) throw revokeError; },
    logout: async () => { calls.push('logout'); },
    forgetRegistration: async () => { calls.push('forget'); },
  } };
}

test('a session the server rejects still signs out locally', async () => {
  const d = deps(Error('Account/team request denied (401)'));
  assert.deepEqual(await signOutComputerUse(d.value), { cloudRevocation: 'session-rejected' });
  assert.deepEqual(d.calls, ['disable', 'revoke', 'logout', 'forget']);
});

test('other revocation failures keep the account for a retry', async () => {
  const d = deps(Error('Account/team request denied (503)'));
  await assert.rejects(signOutComputerUse(d.value), /503/);
  assert.deepEqual(d.calls, ['disable', 'revoke']);
});

test('a successful revocation signs out', async () => {
  const d = deps();
  assert.deepEqual(await signOutComputerUse(d.value), { cloudRevocation: 'confirmed' });
  assert.deepEqual(d.calls, ['disable', 'revoke', 'logout', 'forget']);
});
