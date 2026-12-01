// Regression test (EFTO-379): a running chat's message stream must not recompute the
// Notifications inventory. Before this, every `message_added` in any chat re-listed all
// tasks and re-read terminal-reason files while a bell follower was attached.
// Run from the repository root (Node 24):
//   node --test packages/desktop-app/api/src/services/task/todo-attention-projection.test.ts
require('tsx/cjs/api').register();
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

type Listener = (sessionId: string, employeeId: string, event: { type?: string }) => void;
let sessionListener: Listener | undefined;
let activeSessions: Array<Record<string, unknown>> = [];
// Stub the runtime modules the projection subscribes to; the projection itself is real.
const stubs: Record<string, unknown> = {
  '@aglit-ai/runtime-api/node/conversations/session-todo-store': { subscribeSessionTodoChanges: () => undefined },
  '../chat/chat-orchestrator-service': {
    getActiveProviderInvocations: () => activeSessions,
    setActiveSessionsChangeCallback: () => undefined,
    subscribeToGlobalSessionEvents: (listener: Listener) => { sessionListener = listener; },
    wasSessionUserCancelled: () => false,
  },
  '../chat/pending-todo-follow-up': { readCurrentTodoEscalation: () => undefined, STALLED_TODO_REASON_PREFIX: 'Stalled:' },
  '../../runtime/desktop-conversation-lifecycle': { readSessionTerminalReason: () => undefined },
  './task-definition-contract': { getTaskDefinitionEmployeeId: (task: { employeeId?: string }) => task.employeeId },
};
const originalLoad = Module._load;
Module._load = function (request: string, ...rest: unknown[]) {
  return request in stubs ? stubs[request] : originalLoad.call(this, request, ...rest);
};
const { TodoAttentionProjection } = require('./todo-attention-projection.ts');

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function projection() {
  let listCalls = 0;
  const tasks = [{ id: 'task-stopped', employeeId: 'emp', chatSessionId: 'stopped-chat', status: 'active', name: 'Stopped' }];
  const subject = new TodoAttentionProjection({
    storage: { subscribeNamespace: async () => undefined },
    tasks: { listTasks: async () => { listCalls += 1; return tasks; } },
    todos: {
      getSessionPath: (employeeId: string, sessionId: string) => `/tmp/${employeeId}/${sessionId}`,
      getSummary: async () => ({ unresolvedItems: [{ id: 't1', content: 'Open', status: 'pending', type: 'todo' }] }),
      list: async () => [],
    },
    conversations: {
      getConversationById: async (_sessionId: string, employeeId: string) => ({ employeeId, messages: [] }),
    },
    approvals: { ensureStorageLoaded: async () => undefined, listPendingApprovalsForSession: () => [] },
  });
  return { subject, listCalls: () => listCalls };
}

test('a running chat\'s messages do not recompute the inventory', async () => {
  activeSessions = [{ sessionId: 'running-chat', employeeId: 'emp', status: 'running', lastActivity: Date.now() }];
  const { subject, listCalls } = projection();
  const first = await subject.read();
  assert.deepEqual(first.openTodoChats.map((row: { sessionId: string }) => row.sessionId), ['stopped-chat']);
  assert.equal(listCalls(), 1);
  for (let index = 0; index < 50; index += 1) sessionListener?.('running-chat', 'emp', { type: 'message_added' });
  await tick();
  await subject.read();
  assert.equal(listCalls(), 1, 'running chat messages must reuse the computed inventory');
});

test('a message on a shown card still refreshes its reply', async () => {
  activeSessions = [];
  const { subject, listCalls } = projection();
  await subject.read();
  sessionListener?.('stopped-chat', 'emp', { type: 'message_added' });
  await tick();
  await subject.read();
  assert.equal(listCalls(), 2);
});

test('a stop still recomputes the inventory', async () => {
  activeSessions = [];
  const { subject, listCalls } = projection();
  await subject.read();
  sessionListener?.('running-chat', 'emp', { type: 'session_stopped' });
  await subject.read();
  assert.equal(listCalls(), 2);
});

// EFTO-500: the bell counts from rows that skip reply reads, before the cards load.
test('rows for the count skip reply reads and match the full inventory', async () => {
  activeSessions = [];
  let replyReads = 0;
  const { subject } = projection();
  const conversations = (subject as unknown as { deps: { conversations: { getConversationById: Function } } }).deps.conversations;
  const original = conversations.getConversationById;
  conversations.getConversationById = async (sessionId: string, employeeId: string, options: { includeMessages?: boolean }) => {
    if (options?.includeMessages) replyReads += 1;
    return original(sessionId, employeeId, options);
  };
  assert.equal(subject.isReady(), false);
  const rows = await subject.readRows();
  assert.equal(replyReads, 0, 'counting must not read any reply');
  assert.equal(subject.isReady(), false, 'rows alone do not make the full inventory ready');
  const full = await subject.read();
  assert.ok(replyReads > 0);
  assert.equal(subject.isReady(), true);
  assert.deepEqual(rows.openTodoChats.map((row: { sessionId: string }) => row.sessionId),
    full.openTodoChats.map((row: { sessionId: string }) => row.sessionId));
  assert.equal(rows.reviewChats.length, full.reviewChats.length);
});
