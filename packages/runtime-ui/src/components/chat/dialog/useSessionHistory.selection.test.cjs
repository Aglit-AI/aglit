const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const compiled = ts.transpileModule(readFileSync(join(__dirname, 'useSessionHistory.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const responseExports = {};
vm.runInNewContext(ts.transpileModule(readFileSync(join(__dirname, 'runtimeChatResponse.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: responseExports });

function fixture(deviceId = 'agle-device') {
  const state = { cacheEpoch: 0 };
  let account = 'email:allen@aglit.ai', invalidation = '0', selected = 'agle-device', publicSession = null;
  const updates = [];
  let resolve;
  const response = new Promise(done => { resolve = done; });
  const current = { id: 'chat', employeeId: 'agle', lastActivity: new Date(2),
    messages: [{ id: 'latest', role: 'user', content: 'Latest', timestamp: new Date(2) }], toolExecutions: [],
    sessionContext: { deviceId, totalMessages: 2, loadedMessageCount: 1, hasOlderMessages: true } };
  const store = { getConversation: () => current, updateConversation: (_id, value) => updates.push(value) };
  const scopeStore = Object.assign(select => select(state), { getState: () => state });
  const dockStore = Object.assign(select => select({ accountScopeKey: account }), { getState: () => ({ accountScopeKey: account }) });
  const api = {};
  vm.runInNewContext(compiled, {
    exports: api, console,
    require(name) {
      if (name === './runtimeChatResponse') return responseExports;
      if (name === 'react') return { useCallback: fn => fn, useRef: value => ({ current: value }),
        useLayoutEffect: fn => fn(), useSyncExternalStore: (_subscribe, read) => read() };
      if (name.endsWith('/remoteScopeStore')) return { useRemoteScopeStore: scopeStore };
      if (name.endsWith('/webChatDockStore')) return { useWebChatDockStore: dockStore };
      if (name.endsWith('/config/api')) return { getPublicChatAuthSessionId: () => publicSession };
      if (name.endsWith('/remote-runtime')) return { getRemoteRuntime: () => ({ enabled: true, apiBasePath: '/device/' + selected }) };
      if (name.endsWith('/runtime-api')) return { getRuntimeAPI: () => ({ getContext: () => 'remote', getChat: () => response }) };
      if (name.endsWith('/warmChatRead')) return { nativeChatReadScope: () => null,
        warmChatReadInvalidation: () => invalidation, subscribeWarmChatReads() {}, captureWarmChatRead: () => () => true };
      if (name.endsWith('/customer-host-transport')) return { isCustomerHostGuestView: () => false, customerHostChatReadAvailable: () => false };
      if (name.endsWith('/sessionConversationStore')) return { useSessionConversationStore: { getState: () => store },
        mergeSessionContext: (a, b) => ({ ...a, ...b }) };
      if (name.endsWith('/dedupeSessionMessages')) return { getMessageIdentityKeys: message => [message.id] };
      if (name.endsWith('/chatDialogStateHelpers')) return {
        ensureDate: value => new Date(value), logRecentChatDebug() {}, dedupeToolExecutions: value => value,
        sanitizeConversationUserMessages: value => value, dedupeSessionToolExecutions: value => value,
        conversationToEvents: () => [], insertSessionEventByTimestamp: (events, event) => [...events, event],
      };
      throw Error('Unexpected dependency ' + name);
    },
  });
  let pagination = { chat: { loadedMessages: 1, loadedToolExecutions: 0, totalMessages: 2, totalToolExecutions: 0,
    hasOlderMessages: true, hasOlderToolExecutions: false, loadingOlder: false } };
  const hook = api.useSessionHistory({
    employeeId: 'agle', deviceId, sessionId: 'chat', resolvedEmployeeId: 'agle', currentSession: current,
    sessionIdRef: { current: 'chat' }, sessionEventsRef: { current: {} }, sessionContextRef: { current: {} },
    historyPaginationBySession: pagination, setHistoryPaginationBySession: update => { pagination = update(pagination); },
    setCurrentSession() {}, olderSessionHistoryPageSize: 20,
  });
  return {
    updates, load: hook.loadOlderHistory,
    switchPage() { selected = 'brian-device'; publicSession = 'brian-page-session'; },
    revokeAccount() { state.cacheEpoch++; account = null; },
    revokeChat() { invalidation = '1'; },
    finish(responseKey = 'conversation') { resolve({ [responseKey]: { ...current,
      messages: [{ id: 'older', role: 'user', content: 'Older', timestamp: new Date(1) }],
      sessionContext: { ...current.sessionContext, loadedMessageCount: 2, hasOlderMessages: false },
    } }); },
  };
}

test('switching selected employee retains an open chat older-history response', async () => {
  const f = fixture();
  const pending = f.load();
  f.switchPage();
  f.finish('chat');
  await pending;
  assert.equal(f.updates.length, 1);
  assert.deepEqual(Array.from(f.updates[0].messages, message => message.id), ['older', 'latest']);
});

for (const revoke of ['revokeAccount', 'revokeChat']) test(revoke + ' still rejects delayed history', async () => {
  const f = fixture();
  const pending = f.load();
  f[revoke]();
  f.finish();
  await pending;
  assert.equal(f.updates.length, 0);
});

test('unscoped legacy reads still belong to their page transport', async () => {
  const f = fixture(null);
  const pending = f.load();
  f.switchPage();
  f.finish();
  await pending;
  assert.equal(f.updates.length, 0);
});
