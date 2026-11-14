const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const compiled = transformSync(fs.readFileSync(require.resolve('./useSessionLifecycle.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code;

for (const deferred of [false, true]) test(`tool-only hydration preserves follow-ups with ${deferred ? 'deferred' : 'immediate'} React updates`, async () => {
  const updates = [];
  let resolveRead;
  const read = new Promise(resolve => { resolveRead = resolve; });
  const original = { id: 'chat', employeeId: 'employee', agentName: 'Test',
    startTime: new Date(1), lastActivity: new Date(1), sessionContext: { deviceId: 'device' },
    messages: [{ role: 'user', content: 'First message', timestamp: new Date(1) }], toolExecutions: [] };
  let current = original;
  let stored = original;
  const refs = [];
  let refIndex = 0;
  const loaded = { exports: {} };
  const helpers = {
    ensureDate: value => new Date(value), logRecentChatDebug() {},
    sanitizeConversationUserMessages: value => value, dedupeSessionToolExecutions: value => value,
    dedupeToolExecutions: value => value,
    resolveAuthoritativePausedAction: value => value.pausedAction ?? null,
  };
  vm.runInNewContext(compiled, { module: loaded, exports: loaded.exports, Date, console,
    require(name) {
      if (name === 'react') return { useCallback: fn => fn, useEffect() {},
        useRef: value => refs[refIndex++] ?? (refs[refIndex - 1] = { current: value }) };
      if (name.endsWith('/runtime-api')) return { getRuntimeAPI: () => ({ getChat: () => read }) };
      if (name.endsWith('/sessionConversationStore')) return {
        useSessionConversationStore: { getState: () => ({
          getConversation: () => stored, updateConversation: (_id, value) => { stored = value; },
        }) },
        mergeSessionContext: (a, b) => ({ ...a, ...b }),
        areConversationsEquivalent: (a, b) => JSON.stringify(a) === JSON.stringify(b),
      };
      if (name.endsWith('/chatDialogStateHelpers')) return helpers;
      if (name.endsWith('/runtimeChatResponse')) return { resolveRuntimeChatConversation: value => value.conversation };
      return {};
    },
  });
  const ref = current => ({ current });
  const params = { employeeId: 'employee', deviceId: 'device', sessionId: 'chat', currentSession: current,
    sessionIdRef: ref('chat'), sessionContextRef: ref({}), sessionEventsRef: ref({}),
    recentToolHydratedSessionsRef: ref(new Set()), recentToolHydrationCompletedAtRef: ref({}),
    recentToolHydrationInflightRef: ref({}),
    setCurrentSession: fn => { if (deferred) updates.push(fn); else current = fn(current); }, setHistoryPaginationBySession() {},
    deriveHistoryPaginationState: () => ({}),
  };
  const render = () => { refIndex = 0; return loaded.exports.useSessionLifecycle({ ...params, currentSession: current }); };
  const pending = render().hydrateRecentToolWindow('chat', 'employee');
  const followup = { role: 'user', clientMessageId: 'send-2', content: 'Follow-up', timestamp: new Date(2), status: 'queued' };
  current = { ...current, messages: [...current.messages, followup] };
  stored = current;
  render();
  resolveRead({ success: true, conversation: { ...original, messages: [], toolExecutions: [{ id: 'tool-1' }] } });
  await pending;
  if (deferred) {
    current = { ...current, messages: [...current.messages, { ...followup, clientMessageId: 'send-3' }] };
    updates.forEach(fn => { current = fn(current); });
  }
  assert.equal(current.messages.length, deferred ? 3 : 2, 'tool hydration must not hide a locally accepted follow-up');
  assert.equal(current.messages[1].clientMessageId, 'send-2');
  assert.equal(current.toolExecutions[0].id, 'tool-1');
  assert.equal(stored.messages.length, 2, 'the shared cache must retain the same follow-up');
});
