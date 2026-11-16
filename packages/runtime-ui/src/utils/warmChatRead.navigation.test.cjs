const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function fixture() {
  const listeners = new Map();
  let onScope, onAccount;
  const api = {};
  vm.runInNewContext(ts.transpileModule(
    readFileSync(join(__dirname, 'warmChatRead.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText, {
    exports: api,
    window: { addEventListener: (name, fn) => listeners.set(name, fn) },
    require(name) {
      if (name.endsWith('/webChatDockStore')) return { useWebChatDockStore: { subscribe: fn => { onAccount = fn; } } };
      if (name.endsWith('/remoteScopeStore')) return { useRemoteScopeStore: { subscribe: fn => { onScope = fn; } } };
      if (name.endsWith('/api-auth-storage')) return {
        getRemoteUserEmail: () => 'allen@aglit.ai',
        REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'credentials',
        PUBLIC_CHAT_AUTH_CHANGED_EVENT: 'public-auth',
      };
      if (name.endsWith('/customer-host-transport')) return { subscribeCustomerHostTransport() {} };
      return {};
    },
  });
  const chat = { id: 'chat', employeeId: 'employee', sessionContext: { deviceId: 'device-a' } };
  api.rememberWarmChatRead('allen@aglit.ai', 'device-a', chat, () => true);
  return {
    api, chat,
    scope: (next, before) => onScope(next, before),
    account: (next, before) => onAccount(next, before),
    event: (name, value = {}) => listeners.get(name)(value),
  };
}
const account = 'email:allen@aglit.ai';
test('employee selection and readiness do not reset existing chat hydration', () => {
  const f = fixture();
  const before = f.api.warmChatReadInvalidation(account, 'device-a', 'chat');
  const scope = { cacheEpoch: 0, enabled: true, deviceId: 'device-a', authReady: true };
  f.scope({ ...scope, deviceId: 'device-b', authReady: false, activeContext: null }, scope);
  f.event('credentials', { detail: { key: 'aglit.remoteSession.token' } });
  f.event('storage', { key: 'aglit.remoteSession.sessionId.scope.v2.other-device' });
  // Another authenticated tab publishes its binding during ordinary renewal.
  for (let renewal = 0; renewal < 5; renewal++) {
    f.event('storage', { key: 'aglit.remoteSession.binding.v1.scope.v2.other-device' });
  }
  assert.equal(f.api.warmChatReadInvalidation(account, 'device-a', 'chat'), before);
  assert.equal(f.api.hasWarmChatRead(account, 'device-a', f.chat), true);
});
test('account authorization changes still invalidate retained histories', () => {
  for (const invalidate of [
    f => f.event('credentials', { detail: { key: 'aglit.remoteUser.email' } }),
    f => f.event('public-auth'),
    f => f.event('credentials', { detail: { key: 'aglit.remoteSession.clientId' } }),
    f => f.event('storage', { key: 'aglit.remoteSession.clientId' }),
    f => f.event('storage', { key: 'aglit.publicChat.authSessionId' }),
    f => f.scope({ cacheEpoch: 1, enabled: true }, { cacheEpoch: 0, enabled: true }),
    f => f.account({ accountScopeKey: 'other' }, { accountScopeKey: account }),
  ]) {
    const f = fixture();
    const before = f.api.warmChatReadInvalidation(account, 'device-a', 'chat');
    invalidate(f);
    assert.notEqual(f.api.warmChatReadInvalidation(account, 'device-a', 'chat'), before);
    assert.equal(f.api.hasWarmChatRead(account, 'device-a', f.chat), false);
  }
});
test('a denied chat read only invalidates the affected chat', () => {
  const f = fixture();
  const other = f.api.warmChatReadInvalidation(account, 'device-b', 'other');
  f.api.revokeWarmChatRead(account, 'device-a', 'chat');
  assert.equal(f.api.hasWarmChatRead(account, 'device-a', f.chat), false);
  assert.equal(f.api.warmChatReadInvalidation(account, 'device-b', 'other'), other);
});

test('retaining hydration identities does not extend a transport receipt', () => {
  const f = fixture();
  let current = true;
  f.api.rememberWarmChatRead('allen@aglit.ai', 'device-a', f.chat, () => current);
  const receipt = f.api.captureWarmChatRead(account, 'device-a', f.chat);
  assert.equal(receipt(), true);
  current = false;
  f.event('credentials', { detail: { key: 'aglit.remoteSession.token' } });
  assert.equal(receipt(), false);
  assert.equal(f.api.hasWarmChatRead(account, 'device-a', f.chat), false);
});
