require('tsx/cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PausedToolService } = require('../src/node/approvals/paused-tool-service.ts');
const { withApprovalMutationFence } = require('../src/node/approvals/native-mcp-approval-projection.ts');

test('native questions use the original waiter and redact answers from durable approval records', async () => {
  const pipeline = path.join(os.homedir(), '.aglit-ai/pipelines/native-question-tests');
  fs.mkdirSync(pipeline, { recursive: true, mode: 0o700 });
  const root = fs.mkdtempSync(path.join(pipeline, 'paused-'));
  const stored = new Map(), saves = [];
  const service = new PausedToolService({
    userDataPath: root,
    list: async () => [], get: async (_namespace, id) => stored.get(id),
    put: async (_namespace, id, entry) => { stored.set(id, entry); saves.push(entry); },
    delete: async (_namespace, id) => stored.delete(id), getFullFilePath: () => root,
    getToolApprovalRecoveryStore: () => ({}),
  }, { resolveSessionPath: () => root, wasSessionFinalized: () => false, setSessionPendingApproval: () => true });
  await service.ensureStorageLoaded();
  const request = { threadId: 'thread', turnId: 'turn', itemId: 'question', isBlocking: true,
    questions: [{ id: 'answer', header: 'Answer', question: 'Your answer?', isSecret: true }] };
  const entry = { id: randomUUID(), employeeId: 'agent', sessionId: 'chat', sessionPath: root,
    toolName: 'request_user_input', arguments: request, userInputRequest: request,
    presentation: { resolvedToolId: 'request_user_input', displayName: 'Your input', actionLabel: null, appIcon: null, appId: null },
    requestedAt: new Date().toISOString(), status: 'pending', pausedType: 'manual', executionOwnerPid: process.pid };
  const directory = path.join(root, 'tool-use'); fs.mkdirSync(directory);
  const file = path.join(directory, `${Date.now()}_${entry.id}.json`);
  fs.writeFileSync(file, JSON.stringify({ request: { toolName: entry.toolName, arguments: entry.arguments },
    response: { status: 'pending_approval', approvalRequired: true }, isError: false, metadata: entry }));
  const drain = async () => {
    await withApprovalMutationFence(root, async () => {});
    await new Promise(resolve => setImmediate(resolve));
    await withApprovalMutationFence(root, async () => {});
  };
  try {
    service.registerUserInputRequest(entry);
    await drain();
    const reader = new PausedToolService({
      userDataPath: root, list: async () => [...stored.keys()], get: async (_namespace, id) => stored.get(id),
      put: async () => { throw Error('Read projection must not manufacture a native waiter'); },
      delete: async () => { throw Error('Read projection must preserve original question evidence'); },
      getFullFilePath: () => root, getToolApprovalRecoveryStore: () => ({}),
    }, { resolveSessionPath: () => root, wasSessionFinalized: () => false, setSessionPendingApproval: () => true });
    await reader.ensureStorageLoaded();
    assert.equal(reader.listPendingApprovalsForSession('chat').length, 0);
    assert.equal(await reader.rehydratePendingApproval(entry.id, { sessionId: 'chat', employeeId: 'agent' }), null);
    assert.equal(service.getSessionPausedAction('chat'), null);
    const pending = service.waitForApprovalResolution(entry.id);
    assert.equal(service.getSessionPausedAction('chat').userInputRequest.itemId, 'question');
    assert.throws(() => service.consumePendingApproval(entry.id, { status: 'approved' }));
    assert.throws(() => service.consumePendingApproval(entry.id, { status: 'approved', userInputAnswers: { foreign: { answers: ['fixture-secret'] } } }));
    service.consumePendingApproval(entry.id, { status: 'approved', userInputAnswers: { answer: { answers: ['fixture-secret'] } } });
    const resolution = await pending;
    assert.equal(service.getSessionPausedAction('chat'), null);
    await drain();
    assert.equal(resolution.entry.userInputAnswers.answer.answers[0], 'fixture-secret');
    assert.equal(fs.readFileSync(file, 'utf8').includes('fixture-secret'), false);
    assert.equal(saves.some(saved => saved.userInputAnswers), false);
    assert.equal(service.getPendingApproval(entry.id), undefined);
    assert.equal(stored.size, 0);
  } finally { await drain(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('retired manual reply/question records stay read-only and cannot recreate a waiter', async () => {
  const legacy = { id: randomUUID(), employeeId: 'agent', sessionId: 'chat', toolName: 'p1_system',
    arguments: { action: 'request_clarification' }, requestedAt: new Date().toISOString(), status: 'pending', pausedType: 'manual',
    presentation: { resolvedToolId: 'p1_system', displayName: 'Old question', actionLabel: null, appIcon: null, appId: null } };
  let writes = 0;
  const service = new PausedToolService({
    list: async () => [legacy.id], get: async () => legacy,
    put: async () => { writes++; }, delete: async () => { writes++; }, getToolApprovalRecoveryStore: () => ({}),
  }, { resolveSessionPath: () => { throw Error('Old question evidence must not be mutated'); },
    wasSessionFinalized: () => false, setSessionPendingApproval: () => true });
  await service.ensureStorageLoaded();
  assert.equal(service.listPendingApprovalsForSession('chat').length, 0);
  assert.throws(() => service.registerUserInputRequest(legacy));
  service.registerPendingApproval(legacy);
  assert.equal(service.listPendingApprovalsForSession('chat').length, 0);
  assert.equal(writes, 0);
});

test('a recorded tool stays visible without recreating its original execution waiter', async () => {
  const pipeline = path.join(os.homedir(), '.aglit-ai/pipelines/native-question-tests');
  fs.mkdirSync(pipeline, { recursive: true, mode: 0o700 });
  const root = fs.mkdtempSync(path.join(pipeline, 'orphan-'));
  const stored = new Map(), projections = [];
  const service = new PausedToolService({ userDataPath: root, list: async () => [],
    get: async (_namespace, id) => stored.get(id), put: async (_namespace, id, value) => stored.set(id, value),
    delete: async (_namespace, id) => stored.delete(id), getFullFilePath: () => root,
    getToolApprovalRecoveryStore: () => ({}),
  }, { resolveSessionPath: () => root, wasSessionFinalized: () => false,
    setSessionPendingApproval: (_session, pending) => projections.push(pending) });
  await service.ensureStorageLoaded();
  const entry = { id: randomUUID(), employeeId: 'agent', sessionId: 'chat', sessionPath: root,
    toolName: 'p1_codex_computer', arguments: { action: 'inspect_system_prompt' },
    presentation: { resolvedToolId: 'p1_codex_computer', displayName: 'Recorded inspection', actionLabel: null, appIcon: null, appId: null },
    requestedAt: new Date().toISOString(), status: 'pending', pausedType: 'tool', executionOwnerPid: process.pid };
  try {
    service.registerPendingApproval(entry);
    assert.equal(service.getSessionPausedAction('chat').id, entry.id);
    assert.deepEqual(service.getSessionPendingApprovals('chat').map(action => action.id), [entry.id]);
    assert.equal(service.hasExecutionOwner(entry.id), false);
    const abort = new AbortController();
    const waiting = service.waitForApprovalResolution(entry.id, { abortSignal: abort.signal });
    assert.equal(service.getSessionPausedAction('chat').id, entry.id);
    assert.equal(projections.at(-1), true);
    abort.abort();
    assert.equal((await waiting).status, 'aborted');
    assert.equal(service.getSessionPausedAction('chat').id, entry.id);
    assert.deepEqual(service.getSessionPendingApprovals('chat').map(action => action.id), [entry.id]);
    assert.equal(projections.at(-1), true);
    assert.equal(service.hasExecutionOwner(entry.id), false);
    assert.equal(service.getPendingApproval(entry.id).status, 'pending');
  } finally {
    await withApprovalMutationFence(root, async () => {});
    await new Promise(resolve => setImmediate(resolve));
    await withApprovalMutationFence(root, async () => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('restart projects the same pending tool that blocks admission without adopting its execution', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-visibility-'));
  const projections = [];
  const entry = { id: randomUUID(), employeeId: 'agent', sessionId: 'chat', sessionPath: root,
    toolName: 'p1_computer_use', arguments: { action: 'execute' },
    presentation: { resolvedToolId: 'p1_computer_use', displayName: 'Pending action', actionLabel: null, appIcon: null, appId: null },
    requestedAt: new Date().toISOString(), status: 'pending', pausedType: 'tool', executionOwnerPid: -1 };
  let writes = 0;
  try {
    const service = new PausedToolService({
      list: async () => [entry.id], get: async () => entry,
      put: async () => { writes++; }, delete: async () => { writes++; },
      getToolApprovalRecoveryStore: () => ({}),
    }, { resolveSessionPath: () => root, wasSessionFinalized: () => false,
      setSessionPendingApproval: (_session, pending, options) => { projections.push({ pending, options }); return true; } });
    await service.ensureStorageLoaded();
    assert.equal(service.listPendingApprovalsForSession('chat')[0].id, entry.id);
    assert.equal(service.getSessionPausedAction('chat').id, entry.id);
    assert.equal(service.getSessionPendingApprovals('chat')[0].id, entry.id);
    assert.equal(projections.at(-1).pending, true);
    assert.equal(projections.at(-1).options.pausedAction.id, entry.id);
    assert.equal(service.hasExecutionOwner(entry.id), false);
    assert.equal((await service.waitForApprovalResolution(entry.id)).status, 'aborted');
    assert.equal(service.hasExecutionOwner(entry.id), false);
    assert.equal(service.getPendingApproval(entry.id).status, 'pending');
    assert.equal(writes, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
