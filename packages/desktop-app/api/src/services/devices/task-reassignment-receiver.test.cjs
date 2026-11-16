'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const Module = require('node:module'), ts = require('typescript');
function fixture(t, status = 'active') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'task-reassignment-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rows = new Map(), launches = new Map(), events = [];
  let failActivation = false, authorized = true;
  class TaskService {}
  class EmployeeManagementService {}
  class TaskSchedulerService {}
  const service = {
    getTaskForExecution: async id => rows.get(id) ?? null,
    listTaskRuns: async id => [...launches].filter(([, task]) => task === id).map(([runId]) => ({ id: runId, chatSessionId: runId })),
    createTask: async (payload, identity) => {
      assert(!rows.has(identity.taskId));
      const task = { ...payload, id: identity.taskId, ticketId: identity.ticketId };
      rows.set(identity.taskId, task); events.push('created'); return task;
    },
    updateTask: async (id, patch) => { const task = { ...rows.get(id), ...patch }; rows.set(id, task); return task; },
  };
  const filename = require.resolve('./task-reassignment-receiver.ts');
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
  loaded.require = name => {
    if (name === 'tsyringe') return { container: { resolve: ctor => {
      if (ctor === TaskService) return service;
      if (ctor === EmployeeManagementService) return { getInstalledEmployee: async () => ({ id: 'destination', name: 'Destination' }) };
      if (ctor === TaskSchedulerService) return { runTaskNow: async (id, options) => {
        // Match the durable startup transaction: a staged paused definition cannot launch.
        assert.ok(['active', 'draft'].includes(rows.get(id)?.status),
          'Startup activation requires an active or draft definition');
        // Simulate the durable runtime's exact-run idempotency, including a lost response.
        launches.set(options.runtime.runId, id);
        events.push('activate');
        if (failActivation) { failActivation = false; throw Error('Lost activation response'); }
      } };
      throw Error('Unexpected dependency');
    } } };
    if (name === './task-reassignment-state') return { withTaskReassignmentActivation: (_root, _task, _session, work) => work() };
    if (name === '../task/task-service') return { TaskService };
    if (name === '../agent/employee-management-service') return { EmployeeManagementService };
    if (name === '../task/task-scheduler-service') return { TaskSchedulerService };
    if (name === '../task/task-definition-contract') return { getTaskDefinitionEmployeeId: task => task.sequence.tool.config.employeeId };
    if (name === './employee-capacity') return { readLocalEmployeeCapacity: async () => ({
      incomplete: false, device: { load_status: 'nominal', disk_free_bytes: 2 ** 32 },
    }) };
    if (name.endsWith('/native-mcp-durable-json')) return { replaceJsonFileDurably: async (file, payload) => {
      assert.equal(typeof payload, 'string'); JSON.parse(payload); fs.writeFileSync(file, payload);
    } };
    if (name.endsWith('/session-config-utils')) return {
      getLocalSessionDeviceId: () => 'destination-device',
      writeSessionConfigFile: async (file, config) => {
        let before = {}; try { before = JSON.parse(fs.readFileSync(file)); } catch {}
        fs.writeFileSync(file, JSON.stringify({ ...before, ...config }));
      },
    };
    if (name.endsWith('/session-path-resolver')) return { getAgentSessionPath: (_storage, employee, session) => {
      const directory = path.join(root, 'agents', employee, 'sessions', session); fs.mkdirSync(directory, { recursive: true }); return directory;
    } };
    if (name === '../provider/codex-session-history') return {
      admitNativeSessionHistory: async (_storage, employee, session) => ({
        originalDeviceId: 'destination-device', employeeId: employee, accountNamespace: 'destination-owner',
        originalCodexHome: path.join(root, 'agents', employee, 'sessions', session, '.codex-home', '.codex'),
        assertCurrent: async () => {},
      }),
      persistNativeSessionHistory: async () => {}, withNativeSessionHistory: async () => { throw Error('Unexpected history'); },
    };
    if (name.includes('codex-history-transfer')) return require('../../../../../runtime-api/provider/codex-history-transfer.cjs');
    return require(name);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  const requestId = randomUUID(), taskId = randomUUID();
  const task = { id: taskId, name: 'Continue the original task', status, description: 'Original outcome',
    ticketId: 'AGLE-1', trigger: [], requiredResources: [{ kind: 'physical_iphone', id: 'original-phone' }], sequence: { tool: { config: { toolId: 'p1_chat', employeeId: 'source',
      arguments: { session_id: 'original-chat', employee_id: 'source' } } } } };
  const snapshot = { version: 1, requestId, task, sourceEmployeeId: 'source', sourceSessionId: 'original-chat',
    reason: 'Physical phone is attached to destination', history: null,
    todos: { items: [{ id: 'original-todo', content: 'Verify physical phone', type: 'todo', status: 'pending' }] } };
  const zipped = gzipSync(Buffer.from(JSON.stringify(snapshot)));
  const input = { version: 1, request_id: requestId, task_id: taskId, employee_id: 'destination' };
  const stage = { ...input, operation: 'stage', bundle: zipped.toString('base64'),
    sha256: createHash('sha256').update(zipped).digest('hex') };
  const principal = { deviceId: 'source-device', assertCurrent: async () => { if (!authorized) throw Error('revoked'); } };
  const invoke = body => loaded.exports.receiveTaskReassignment({ userDataPath: root }, body, principal);
  return { invoke, input, stage, rows, launches, events, root, principal,
    loseActivation: () => { failActivation = true; }, revoke: () => { authorized = false; } };
}
test('stage persists the original identity and open todos without starting a provider', async t => {
  const f = fixture(t);
  assert.equal((await f.invoke({ ...f.input, operation: 'preflight' })).status, 'ready');
  assert.equal((await f.invoke(f.stage)).status, 'staged');
  assert.equal(f.launches.size, 0); assert.equal(f.rows.get(f.input.task_id).status, 'paused');
  assert.equal(f.rows.get(f.input.task_id).ticketId, 'AGLE-1');
  assert.deepEqual(f.rows.get(f.input.task_id).requiredResources, [{ kind: 'physical_iphone', id: 'original-phone' }]);
  assert.equal(f.rows.get(f.input.task_id).sequence.tool.config.employeeId, 'destination');
  const todos = JSON.parse(fs.readFileSync(path.join(f.root, 'agents', 'destination', 'sessions', f.input.request_id, 'todo-list.json')));
  assert.equal(todos.items[0].id, 'original-todo');
  await f.invoke(f.stage); assert.equal(f.events.filter(x => x === 'created').length, 1);
});
test('active work is paused while staged and admitted only after ownership cutover', async t => {
  const f = fixture(t); await f.invoke(f.stage);
  assert.equal(f.rows.get(f.input.task_id).status, 'paused');
  assert.equal(f.launches.size, 0);
  assert.equal((await f.invoke({ ...f.input, operation: 'activate' })).status, 'activated');
  assert.equal(f.rows.get(f.input.task_id).status, 'active');
  assert.deepEqual([...f.launches.keys()], [f.input.request_id]);
});
test('draft transfers remain drafts without launching a provider', async t => {
  const f = fixture(t, 'draft'); await f.invoke(f.stage);
  await f.invoke({ ...f.input, operation: 'activate' });
  assert.equal(f.rows.get(f.input.task_id).status, 'draft');
  assert.equal(f.launches.size, 0);
});
test('a lost activation response retries the exact preallocated run without duplicate execution', async t => {
  const f = fixture(t); await f.invoke(f.stage); f.loseActivation();
  await assert.rejects(f.invoke({ ...f.input, operation: 'activate' }), /Lost activation/);
  assert.equal((await f.invoke({ ...f.input, operation: 'activate' })).status, 'activated');
  await f.invoke({ ...f.input, operation: 'activate' }); assert.equal(f.launches.size, 1);
});
test('paused work stays paused and activation requires the original enrolled source', async t => {
  const f = fixture(t, 'paused'); await f.invoke(f.stage);
  await assert.rejects(f.invoke({ ...f.input, operation: 'activate', bundle: 'extra' }), /only during staging/);
  await f.invoke({ ...f.input, operation: 'activate' });
  assert.equal(f.launches.size, 0); assert.equal(f.rows.get(f.input.task_id).status, 'paused');
  f.revoke(); await assert.rejects(f.invoke({ ...f.input, operation: 'status' }), /revoked/);
});
test('conflicting payloads and pre-existing unrelated tasks are rejected', async t => {
  const f = fixture(t); await f.invoke(f.stage);
  await assert.rejects(f.invoke({ ...f.stage, sha256: '0'.repeat(64) }), /integrity/);
  const other = fixture(t); other.rows.set(other.input.task_id, { id: other.input.task_id });
  await assert.rejects(other.invoke(other.stage), /Unrelated/);
});
