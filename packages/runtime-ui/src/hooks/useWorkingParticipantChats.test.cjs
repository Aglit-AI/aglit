const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let cleanup;
  let accountScopeKey = 'account';
  let release;
  let gate;
  let pause = false;
  const opened = [], requested = [], listeners = {};
  const dependencies = {
    useEffect(fn) { cleanup = fn(); },
    runtimeAPI: { getActiveSessionsStreamUrl: (_, scope) => '/chats/active?deviceId=' + scope.deviceId },
    loadRemoteDeviceInventory: async () => ({ devices: [{ deviceId: 'first' }, { deviceId: 'second' }] }),
    requestScopedRemoteRaw: async (scope, path, options) => {
      requested.push({ scope, path, signal: options.signal });
      if (pause) await (gate ??= new Promise(resolve => { release = resolve; }));
      return { deviceId: scope.deviceId };
    },
    readActiveChatSnapshot: async response => [{ employeeId: 'employee', sessionId: response.deviceId, agentName: 'Assistant' }],
    useWebChatDockStore: { getState: () => ({ accountScopeKey, openAttentionChat: (...args) => opened.push(args) }) },
  };
  const context = { module: { exports: {} }, require: () => dependencies, AbortController, AbortSignal, URL, crypto: { randomUUID: () => 'page-id' }, console, window: {
    location: { origin: 'https://dev.aglit.ai' }, addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener: name => { delete listeners[name]; },
  } };
  vm.runInNewContext(transformSync(fs.readFileSync(__dirname + '/useWorkingParticipantChats.ts', 'utf8'), { loader: 'ts', format: 'cjs' }).code, context);
  return { opened, requested, listeners, start(enabled = true) { context.module.exports.useWorkingParticipantChats(enabled, 'account'); }, stop() { cleanup?.(); }, changeAccount() { accountScopeKey = 'other'; }, pause() { pause = true; }, release() { release?.(); } };
}
test('routes each authorized device independently and opens collapsed headers once per page', async () => {
  const f = fixture(); f.start(); await flush();
  assert.deepEqual(f.requested.map(x => x.scope.deviceId), ['first', 'second']);
  assert.deepEqual(f.opened.map(x => [x[0].deviceId, x[0].minimized]), [['first', true], ['second', true]]);
  assert.ok(f.opened.every(x => x[1].eventKey.startsWith('active-page:page-id:')));
  f.listeners.focus(); await flush(); assert.equal(f.opened.length, 2, 'focus must not reopen a header closed on this page');
  f.stop();
});
test('disabled web attention performs no inventory or device reads', async () => {
  const f = fixture(); f.start(false); await flush(); assert.equal(f.requested.length, 0);
});
test('account changes prevent a pending snapshot from opening an old account chat', async () => {
  const f = fixture(); f.pause(); f.start(); await flush(); f.changeAccount(); f.release(); await flush();
  assert.equal(f.opened.length, 0); f.stop();
});
