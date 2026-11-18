const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture({ dock, snapshot, now = Date.now } = {}) {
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
    readActiveChatSnapshot: async response => snapshot?.(response.deviceId) ?? [{
      employeeId: 'employee', sessionId: response.deviceId, streamId: 'turn',
      agentName: 'Assistant', startTime: 10, lastActivity: 20,
    }],
    useWebChatDockStore: dock ?? { getState: () => ({ accountScopeKey, openAttentionChat: (...args) => opened.push(args) }) },
  };
  const context = { module: { exports: {} }, require: () => dependencies, AbortController, AbortSignal, URL, Date: { now }, console, window: {
    location: { origin: 'https://dev.aglit.ai' }, addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener: name => { delete listeners[name]; },
  } };
  vm.runInNewContext(transformSync(fs.readFileSync(__dirname + '/useWorkingParticipantChats.ts', 'utf8'), { loader: 'ts', format: 'cjs' }).code, context);
  return { opened, requested, listeners, start(enabled = true) { context.module.exports.useWorkingParticipantChats(enabled, 'account'); }, stop() { cleanup?.(); }, changeAccount() { accountScopeKey = 'other'; }, pause() { pause = true; }, release() { release?.(); } };
}
test('routes each authorized device independently and opens collapsed headers once per page', async () => {
  const f = fixture(); f.start(); await flush();
  assert.deepEqual(f.requested.map(x => x.scope.deviceId), ['first', 'second']);
  assert.deepEqual(f.opened.map(x => [x[0].deviceId, x[0].minimized]), [['first', true], ['second', true]]);
  assert.deepEqual(f.opened.map(x => x[1].occurredAt), [20, 20]);
  assert.notEqual(f.opened[0][1].eventKey, f.opened[1][1].eventKey);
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

function loadDock(localStorage, now) {
  const module = { exports: {} };
  const imports = {
    zustand: { create: require('zustand/vanilla').createStore },
    '../config/api-auth-storage': { REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'credentials-changed' },
    '@aglit-ai/types': { normalizeExamplePhraseList: () => [] },
    '../utils/conversationDisplayTitle': {
      resolveConversationDisplayTitle: input => ({ title: input.title }),
    },
    '../utils/sessionMetadataProjection': {},
  };
  const source = fs.readFileSync(__dirname + '/../stores/webChatDockStore.ts', 'utf8');
  vm.runInNewContext(transformSync(source, { loader: 'ts', format: 'cjs' }).code, {
    module, require: name => imports[name], Date: { now },
    window: { localStorage, addEventListener() {} },
  });
  const dock = module.exports.useWebChatDockStore;
  dock.getState().setAccountScope('account');
  return dock;
}

test('a remounted page keeps a closed snapshot closed until the source reports new activity', async () => {
  const saved = new Map();
  const localStorage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  let time = 200;
  let sourceActivity = 150;
  const now = () => time;
  const source = { sessionId: 'task', streamId: 'source-turn', deviceId: 'first',
    employeeId: 'sender', title: 'Task', participants: [], startTime: 100 };
  const receiving = { sessionId: 'task', streamId: 'receiving-turn', deviceId: 'second',
    employeeId: 'receiver', title: 'Task', startTime: 220 };
  const snapshot = deviceId => deviceId === source.deviceId
    ? [{ ...source, lastActivity: sourceActivity }, { ...source, sessionId: 'unknown', startTime: undefined }]
    : [{ ...receiving }];
  const initial = loadDock(localStorage, now);
  initial.getState().openChat(source);
  assert.equal(await initial.getState().closeChat(source.sessionId, source), true);
  assert.equal(initial.getState().chats.length, 0);

  time = 250;
  const restored = loadDock(localStorage, now);
  const secondPage = fixture({ dock: restored, snapshot, now });
  secondPage.start();
  await flush();
  assert.deepEqual(Array.from(restored.getState().chats, chat => chat.employeeId), ['receiver']);
  secondPage.stop();

  sourceActivity = 275;
  time = 300;
  const fresh = loadDock(localStorage, now);
  const thirdPage = fixture({ dock: fresh, snapshot, now });
  thirdPage.start();
  await flush();
  assert.deepEqual(Array.from(fresh.getState().chats, chat => chat.employeeId), ['receiver', 'sender']);
  thirdPage.stop();
});
