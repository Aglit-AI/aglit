const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the hook's real derivation without starting transport or mounting UI.
const source = readFileSync(join(__dirname, 'useSessionHistory.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exportsObject = {};
vm.runInNewContext(compiled, {
  exports: exportsObject,
  require(name) {
    if (name === 'react') return {
      useCallback: fn => fn,
      useLayoutEffect() {},
      useRef: current => ({ current }),
      useSyncExternalStore: () => 0,
    };
    if (name.endsWith('/webChatDockStore')) return { useWebChatDockStore: () => 'account' };
    if (name.endsWith('/remoteScopeStore')) return { useRemoteScopeStore: () => 0 };
    if (name.endsWith('/warmChatRead')) return { warmChatReadInvalidation: () => 0 };
    return {};
  },
}, { filename: 'useSessionHistory.js' });
const { deriveHistoryPaginationState: derive } = exportsObject.useSessionHistory({
  employeeId: 'employee', sessionId: 'chat', sessionIdRef: { current: 'chat' },
});
const conversation = (messages, tools, extra = {}) => ({
  id: 'chat', employeeId: 'employee', messages: [], toolExecutions: [],
  sessionContext: {
    totalMessages: 100, totalToolCalls: 80,
    nextMessageOffset: messages, nextToolExecutionOffset: tools,
    hasOlderMessages: messages < 100, hasOlderToolExecutions: tools < 80,
    ...extra,
  },
});

test('a latest-window refresh cannot reopen exhausted message or tool history', () => {
  const exhausted = derive(conversation(100, 80));
  const refreshed = derive(conversation(20, 20), exhausted);
  assert.equal(refreshed.hasOlderMessages, false);
  assert.equal(refreshed.hasOlderToolExecutions, false);
  assert.equal(refreshed.loadedMessages, 100);
  assert.equal(refreshed.loadedToolExecutions, 80);
});

test('a shallower refresh preserves the next cursor while older history remains', () => {
  const paged = derive(conversation(60, 50, { nextMessageCursor: 'older-60' }));
  const refreshed = derive(conversation(20, 20, { nextMessageCursor: 'older-20' }), paged);
  assert.equal(refreshed.hasOlderMessages, true);
  assert.equal(refreshed.hasOlderToolExecutions, true);
  assert.equal(refreshed.nextMessageCursor, 'older-60');
});

test('a shallow summary cannot discard still-available older pages', () => {
  const paged = derive(conversation(60, 50, { nextMessageCursor: 'older-60' }));
  const refreshed = derive(conversation(20, 20, {
    hasOlderMessages: false, hasOlderToolExecutions: false,
  }), paged);
  assert.equal(refreshed.hasOlderMessages, true);
  assert.equal(refreshed.hasOlderToolExecutions, true);
  assert.equal(refreshed.nextMessageCursor, 'older-60');
});

test('the final page clears availability and the message cursor', () => {
  const paged = derive(conversation(60, 50, { nextMessageCursor: 'older-60' }));
  const exhausted = derive(conversation(100, 80), paged);
  assert.equal(exhausted.hasOlderMessages, false);
  assert.equal(exhausted.hasOlderToolExecutions, false);
  assert.equal(exhausted.nextMessageCursor, null);
});

test('message and tool pagination advance independently', () => {
  const paged = derive(conversation(100, 40));
  const refreshed = derive(conversation(20, 80), paged);
  assert.equal(refreshed.hasOlderMessages, false);
  assert.equal(refreshed.hasOlderToolExecutions, false);
});

test('a new short chat starts exhausted and a long chat remains pageable', () => {
  assert.equal(derive(conversation(3, 0, { totalMessages: 3, totalToolCalls: 0,
    hasOlderMessages: false, hasOlderToolExecutions: false })).hasOlderMessages, false);
  assert.equal(derive(conversation(20, 20)).hasOlderMessages, true);
});
