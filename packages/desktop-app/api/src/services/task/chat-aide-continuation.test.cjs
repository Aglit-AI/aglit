'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript');
function load(name, mocks = {}) {
  const filename = path.join(__dirname, name + '.ts');
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      experimentalDecorators: true },
  });
  const module = { exports: {} };
  vm.runInNewContext(output.outputText, { module, exports: module.exports, Buffer, process,
    structuredClone, console, require: id => {
      if (id in mocks) return mocks[id];
      if (id === './aide-search-policy') return load('aide-search-policy');
      return require(id);
    } }, { filename });
  return module.exports;
}
function admission(enabled = true) {
  class Runtime {}
  class Tasks {}
  let occurrence = null, task = null, journal = null, leaf = false;
  const rows = new Map();
  const storage = { taskRuntime: async (action, input) => {
    if (action === 'chat-aide.get') return rows.get(input.key) ?? null;
    if (action === 'chat-aide.accept') {
      const saved = rows.get(input.key) ?? { version: 1, employeeId: input.request.employeeId,
        sessionId: input.request.sessionId, requests: [] };
      if (!saved.requests.some(entry => entry.messageId === input.request.messageId))
        saved.requests.push({ ...input.request, runId: input.runId, state: 'pending' });
      rows.set(input.key, saved); return saved;
    }
    throw Error(action);
  } };
  const runtime = { getActiveBySessionId: async () => occurrence,
    getResumableBySessionId: async () => null, get: async () => ({ state: 'succeeded' }) };
  const tasks = { getTaskForLifecycle: async () => task };
  class Controller {
    async isLeaf() { return leaf; }
    async read() { return journal; }
    async active() { return journal; }
  }
  const { ChatAideAdmissionService } = load('chat-aide-admission-service', {
    tsyringe: { singleton: () => value => value, inject: () => () => {},
      container: { resolve: type => type === Runtime ? runtime : tasks } },
    '../core/file-storage-manager': { FileStorageManager: class {} },
    './task-service': { TaskService: Tasks },
    '../../runtime/desktop-task-runtime': { DurableTaskRuntimeStore: Runtime },
    './aide-controller-service': { AIDE_ADMISSION_ENABLED: enabled, AideControllerService: Controller },
    '@aglit-ai/runtime-api/node/conversations/session-path-resolver': {},
    '../chat/chat-history-service': {},
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': {},
    '@aglit-ai/runtime-api/node/conversations/session-timeline-log': {},
    '../chat/chat-orchestrator-service': {},
  });
  const service = new ChatAideAdmissionService(storage);
  service.advance = async (_key, saved) => { saved.taskId = 'canonical-task'; };
  return { service, rows, set: input => {
    ({ occurrence = occurrence, task = task, journal = journal, leaf = leaf } = input);
  } };
}
const request = { employeeId: 'employee', sessionId: 'original-chat', messageId: 'turn-1',
  message: 'Answer this question', attachments: [], requestedByEmail: 'allen@aglit.ai',
  sender: { kind: 'user', id: 'allen@aglit.ai' } };
test('when AIDE admission is enabled, internal dispatch checks actual ownership', async () => {
  const { service } = admission();
  assert.equal(await service.willControl('employee', 'original-chat'), true);
  assert.equal(await service.ownsControl('employee', 'original-chat'), false);
  const accepted = await service.accept(request);
  assert.equal(accepted.sessionId, 'original-chat');
  assert.equal(accepted.taskId, 'canonical-task');
  assert.equal(await service.ownsControl('employee', 'original-chat'), true);
  assert.equal((await service.accept(request)).runId, accepted.runId);
});
test('disabled AIDE admission leaves new chat turns on the normal Codex path', async () => {
  const { AIDE_ADMISSION_ENABLED } = load('aide-controller-service');
  assert.equal(AIDE_ADMISSION_ENABLED, false);
  const { service, rows } = admission(AIDE_ADMISSION_ENABLED);
  assert.equal(await service.willControl('employee', 'original-chat'), false);
  assert.equal(await service.accept(request), null);
  assert.equal(rows.size, 0);
});
test('finished chats admit new requests, leaves never nest, and sender spoofing still rejects', async () => {
  const f = admission();
  f.set({ occurrence: { id: 'old-run', taskId: 'old-task' },
    task: { id: 'old-task' }, journal: { terminal: 'accepted', root: {
      employeeId: 'employee', sessionId: 'original-chat', runId: 'old-run', taskId: 'old-task' } } });
  assert.equal(await f.service.willControl('employee', 'original-chat'), true);
  assert(await f.service.accept(request));
  f.set({ leaf: true });
  assert.equal(await f.service.willControl('employee', 'original-chat'), false);
  assert.equal(await f.service.accept({ ...request, messageId: 'leaf-turn' }), null);
  await assert.rejects(f.service.accept({ ...request, sender: { kind: 'unknown' } }), /authenticated/);
});
test('a fresh Stop request does not create new work', async () => {
  const { service, rows } = admission();
  assert.equal(await service.accept({ ...request, message: 'stop' }), null);
  assert.equal(rows.size, 0);
});
function controller() {
  const rows = new Map();
  const storage = { get: async (_db, key) => structuredClone(rows.get(key) ?? null),
    put: async (_db, key, value) => { rows.set(key, structuredClone(value)); } };
  const { AideControllerService, aideTaskDefinitionSha256 } = load('aide-controller-service');
  const service = new AideControllerService(storage);
  const root = { id: 'root-task', name: 'Original outcome', status: 'active',
    description: 'Original outcome', sequence: { tool: { type: 'call-tool',
      config: { toolId: 'p1_chat', employeeId: 'employee',
        arguments: { action: 'send_message', message: 'Original outcome' } } } } };
  const review = { outcome: 'rework', feedback: 'Fix the missing result', inspectionReceipt: 'review-receipt',
    goalSha256: 'a'.repeat(64), runId: 'worker-run', sessionId: 'worker-chat', criteria: [], disqualified: false };
  const journal = { version: 1, rootTaskId: root.id, definitionSha256: aideTaskDefinitionSha256(root),
    root: { taskId: root.id, runId: 'root-run', sessionId: 'root-chat', employeeId: 'employee' },
    goal: 'Original outcome', goalSha256: 'a'.repeat(64), criteria: [], records: [
      { id: 'node', parentNodeId: null, mode: 'draft', taskId: 'worker-task',
        runId: 'worker-run', sessionId: 'worker-chat', startedAt: '2026-11-01T00:00:00Z', review } ],
    rework: { recordId: 'node', review } };
  rows.set('active:' + root.id, journal);
  return { service, root, journal, rows };
}
test('negative review continues exact original worker and preserves review history across recovery', async () => {
  const f = controller(), calls = [];
  const host = { task: async () => f.root, continueWorker: async (...args) => { calls.push(args); return true; },
    create: async () => { throw Error('must not create another worker'); } };
  const result = await f.service.step('root-run', f.root.id, host);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][0])), {
    taskId: 'worker-task', runId: 'worker-run', sessionId: 'worker-chat', employeeId: 'employee' });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].review, undefined);
  assert.equal(result.reviewHistory[0].review.feedback, 'Fix the missing result');
  assert.equal(result.rework, undefined);
  assert.equal(result.terminal, undefined);
});
test('held or stopped workers retain the pending negative review without accepting or creating work', async () => {
  const f = controller();
  const result = await f.service.step('root-run', f.root.id, {
    task: async () => f.root, continueWorker: async () => false });
  assert(result.rework);
  assert.equal(result.records[0].review.outcome, 'rework');
  assert.equal(result.terminal, undefined);
  f.root.status = 'paused';
  let called = false;
  await f.service.step('root-run', f.root.id, { task: async () => f.root,
    continueWorker: async () => { called = true; return true; } });
  assert.equal(called, false);
});

test('retained negative reviews recover in the original chat without a migration', async () => {
  const f = controller();
  const saved = f.rows.get('active:' + f.root.id);
  delete saved.rework;
  let continued = false;
  const result = await f.service.step('root-run', f.root.id, {
    task: async () => f.root, continueWorker: async occurrence => {
      continued = occurrence.sessionId === 'worker-chat'; return true;
    } });
  assert(continued);
  assert.equal(result.reviewHistory.length, 1);
});
function nativeContinuation() {
  const file = path.join(__dirname, 'task-scheduler-service.ts');
  const parsed = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  let callback;
  function visit(node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(parsed) === 'continueWorker')
      callback = node.initializer.getText(parsed);
    ts.forEachChild(node, visit);
  }
  visit(parsed); assert(callback);
  let occurrence = { id: 'worker-run', taskId: 'worker-task', sessionId: 'worker-chat', state: 'succeeded' };
  let task = { id: 'worker-task', status: 'completed', employeeId: 'employee' };
  let root = { id: 'root-task', status: 'active' }, stopped = false, owner = false;
  const queued = [], resumed = [];
  const context = { rootTask: root, wasSessionUserCancelled: () => stopped,
    getConfiguredTaskEmployeeId: value => value.employeeId,
    taskService: { getTaskForExecution: async id => id === root.id ? root : task,
      getIncompleteDependencyIds: async () => [] },
    durableRuntime: { get: async () => occurrence },
    hasActiveProviderForTask: async () => owner,
    pendingUserMessageService: { queue: (...args) => queued.push(args) },
    resumeTaskRun: async (value, runId, options) => {
      resumed.push({ taskId: value.id, runId, options });
      occurrence = { ...occurrence, state: 'waiting' }; return occurrence;
    } };
  vm.runInNewContext(ts.transpileModule('this.continueWorker = ' + callback,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return { context, queued, resumed, change: values => {
    if ('occurrence' in values) occurrence = values.occurrence;
    if ('task' in values) task = values.task;
    if ('root' in values) root = values.root;
    if ('stopped' in values) stopped = values.stopped;
    if ('owner' in values) owner = values.owner;
  } };
}
test('native scheduler resumes same successful occurrence once and preserves holds and ownership', async () => {
  const f = nativeContinuation();
  const producer = { taskId: 'worker-task', runId: 'worker-run', sessionId: 'worker-chat', employeeId: 'employee' };
  for (const change of [{ stopped: true }, { owner: true },
    { task: { id: 'worker-task', status: 'paused', employeeId: 'employee' } },
    { occurrence: { id: 'worker-run', taskId: 'worker-task', sessionId: 'worker-chat', state: 'failed' } },
    { occurrence: { id: 'worker-run', taskId: 'worker-task', sessionId: 'worker-chat',
      state: 'succeeded', waitCondition: { type: 'approval' } } }]) {
    const held = nativeContinuation(); held.change(change);
    assert.equal(await held.context.continueWorker(producer, 'fix result', 'review-key'), false);
    assert.equal(held.queued.length, 0); assert.equal(held.resumed.length, 0);
  }
  assert.equal(await f.context.continueWorker(producer, 'fix result', 'review-key'), true);
  assert.equal(f.resumed[0].taskId, 'worker-task');
  assert.equal(f.resumed[0].runId, 'worker-run');
  assert.equal(f.queued[0][0], 'worker-chat');
  assert.equal(f.queued[0][2].idempotencyKey, 'review-key');
  assert.equal(await f.context.continueWorker(producer, 'fix result', 'review-key'), true);
  assert.equal(f.resumed.length, 1); assert.equal(f.queued.length, 1);
});

