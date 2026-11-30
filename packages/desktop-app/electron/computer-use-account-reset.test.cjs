'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resetComputerAccount } = require('./computer-use-account-reset.cjs');

function deps({ stillEnabled = false } = {}) {
  const calls = [];
  return { calls, value: {
    disable: async () => { calls.push('disable'); return { enabled: false, cloudRevocation: 'pending' }; },
    isDisabled: async () => !stillEnabled,
    deactivateSessions: async () => { calls.push('sessions'); },
    forgetRegistration: async () => { calls.push('registration'); },
    resetAccountServer: async () => { calls.push('server'); },
  } };
}

test('reset clears local account state without the server', async () => {
  const d = deps();
  assert.deepEqual(await resetComputerAccount(d.value), { reset: true, cloudRevocation: 'pending' });
  assert.deepEqual(d.calls, ['disable', 'sessions', 'registration', 'server']);
});

test('reset keeps the account when Anywhere Access does not stop', async () => {
  const d = deps({ stillEnabled: true });
  await assert.rejects(resetComputerAccount(d.value), /has not stopped/);
  assert.deepEqual(d.calls, ['disable']);
});
