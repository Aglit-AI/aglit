'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const http = require('node:http');
const { once } = require('node:events');
const Module = require('node:module'), ts = require('typescript');
function fixture(t, status = 'active', useModelProxy) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'task-reassignment-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rows = new Map(), launches = new Map(), durableRuns = new Map(), events = [];
  let failActivation = false, interruptBeforeRun = false, authorized = true, providerAdmission;
  const groups = [], folders = [], records = [];
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true };
  const stateFile = require.resolve('./task-reassignment-state.ts');
  const stateModule = new Module(stateFile, module); stateModule.filename = stateFile;
  stateModule.require = name => name.startsWith('@aglit-ai/') ? {} : require(name);
  stateModule._compile(ts.transpileModule(fs.readFileSync(stateFile, 'utf8'), { compilerOptions }).outputText, stateFile);
  const projectFilename = require.resolve('./task-reassignment-project.ts');
  const projectModule = new Module(projectFilename, module); projectModule.filename = projectFilename;
  projectModule.require = name => {
    if (name === './folder-sync-service') return { folderSync: () => ({
      scope: async () => ({}), account: { snapshot: async () => ({ groups }) },
      engine: { records: async () => records, list: async () => folders }, list: async () => ({ folders }),
    }) };
    if (name === './folder-sync-management.cjs') return { identityRecords: values => values };
    if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'destination-device',
      parseSessionConfigPayload: raw => ({ value: JSON.parse(raw) }) };
    return require(name);
  };
  projectModule._compile(ts.transpileModule(fs.readFileSync(projectFilename, 'utf8'), { compilerOptions }).outputText, projectFilename);
  class TaskService {}
  class EmployeeManagementService {}
  class TaskExecutionService {}
  class DurableTaskRuntimeStore {}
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
      if (ctor === DurableTaskRuntimeStore) return { get: async id => durableRuns.get(id) ?? null };
      if (ctor === EmployeeManagementService) return { getInstalledEmployee: async () => ({ id: 'destination', name: 'Destination' }) };
      if (ctor === TaskExecutionService) return { runTaskNow: async (id, options) => {
        // Match the durable startup transaction: a staged paused definition cannot launch.
        assert.ok(['active', 'draft'].includes(rows.get(id)?.status),
          'Startup activation requires an active or draft definition');
        await providerAdmission?.(id, options.runtime.sessionId, options.runtime.runId);
        if (interruptBeforeRun) { interruptBeforeRun = false; throw Error('Stopped before run creation'); }
        // Simulate the durable runtime's exact-run idempotency, including a lost response.
        launches.set(options.runtime.runId, id);
        events.push('activate');
        if (failActivation) { failActivation = false; throw Error('Lost activation response'); }
        return options.runtime;
      } };
      throw Error('Unexpected dependency');
    } } };
    if (name === './task-reassignment-state') return stateModule.exports;
    if (name === '../../runtime/desktop-task-runtime') return { DurableTaskRuntimeStore };
    if (name === './task-reassignment-project') return projectModule.exports;
    if (name === '../task/task-service') return { TaskService };
    if (name === '../agent/employee-management-service') return { EmployeeManagementService };
    if (name === '../task/task-execution-service') return { TaskExecutionService };
    if (name === '../task/task-definition-contract') return { getTaskDefinitionEmployeeId: task => task.sequence.tool.config.employeeId };
    if (name === './employee-capacity') return { readLocalEmployeeCapacity: async () => ({
      incomplete: false, device: { load_status: 'nominal', disk_free_bytes: 2 ** 32 },
    }) };
    if (name.endsWith('/native-mcp-durable-json')) return { replaceJsonFileDurably: async (file, payload) => {
      assert.equal(typeof payload, 'string'); JSON.parse(payload); fs.writeFileSync(file, payload);
    } };
    if (name.endsWith('/session-config-utils')) return {
      getLocalSessionDeviceId: () => 'destination-device',
      patchSessionConfigFile: async (file, patch) => {
        if (!fs.existsSync(file)) return;
        const before = JSON.parse(fs.readFileSync(file));
        fs.writeFileSync(file, JSON.stringify({ ...before, ...patch(before) }));
      },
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
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions }).outputText, filename);
  const requestId = randomUUID(), taskId = randomUUID();
  const task = { id: taskId, name: 'Continue the original task', status, description: 'Original outcome',
    ticketId: 'AGLE-1', trigger: [], requiredResources: [{ kind: 'physical_iphone', id: 'original-phone' }], sequence: { tool: { config: { toolId: 'p1_chat', employeeId: 'source',
      arguments: { session_id: 'original-chat', employee_id: 'source' } } } } };
  const snapshot = { version: 1, requestId, task, sourceEmployeeId: 'source', sourceSessionId: 'original-chat',
    reason: 'Physical phone is attached to destination', history: null,
    ...(useModelProxy === undefined ? {} : { useModelProxy }),
    todos: { items: [{ id: 'original-todo', content: 'Verify physical phone', type: 'todo', status: 'pending' }] } };
  const input = { version: 1, request_id: requestId, task_id: taskId, employee_id: 'destination' };
  const stageWith = (project, snapshotProject = project) => {
    const zipped = gzipSync(Buffer.from(JSON.stringify({ ...snapshot, project: snapshotProject })));
    return { ...input, operation: 'stage', project, bundle: zipped.toString('base64'),
      sha256: createHash('sha256').update(zipped).digest('hex') };
  };
  const principal = { deviceId: 'source-device', assertCurrent: async () => { if (!authorized) throw Error('revoked'); } };
  const invoke = body => loaded.exports.receiveTaskReassignment({ userDataPath: root }, body, principal);
  return { invoke, input, stage: stageWith(), stageWith, rows, launches, durableRuns, events, root, principal,
    groups, folders, records, projectHelper: projectModule.exports,
    interruptBeforeRun: () => { interruptBeforeRun = true; },
    probeProvider: probe => { providerAdmission = probe; },
    admitProvider: (task, session, run) => stateModule.exports.assertIncomingTaskActivated(root, task, session, run),
    readReceipt: () => JSON.parse(fs.readFileSync(path.join(root, 'task-reassignments', 'incoming', requestId + '.json'))),
    config: () => JSON.parse(fs.readFileSync(path.join(root, 'agents', 'destination', 'sessions', requestId, 'session-config.json'))),
    loseActivation: () => { failActivation = true; }, revoke: () => { authorized = false; } };
}
test('chat setup waits for the first snapshot of the selected synced project', async t => {
  const f = fixture(t);
  const groupId = randomUUID();
  const folder = { id: randomUUID(), account_group_id: groupId, role: 'follow', enabled: true, path: f.root };
  f.groups.push({ id: groupId, enabled: true });
  f.records.push({ folder, scope: { employeeId: 'destination' } });
  const receipt = { ...folder, status: 'syncing', last_synced_at: '', revision: '' };
  f.folders.push(receipt);

  const select = () => f.projectHelper.findSyncedProjectForDirectory({}, 'destination', f.root);
  await assert.rejects(select(), /still receiving its first snapshot/);

  receipt.last_synced_at = '2026-11-17T22:24:10.000Z';
  receipt.revision = 'verified-snapshot';
  assert.deepEqual(await select(), { groupId, directory: '' });

  folder.role = 'share';
  f.folders.length = 0;
  assert.deepEqual(await select(), { groupId, directory: '' });
});

test('stage persists only the explicit model transport preference across devices', async t => {
  for (const preference of [true, false, undefined]) {
    const f = fixture(t, 'active', preference);
    assert.equal((await f.invoke(f.stage)).status, 'staged');
    assert.deepEqual(f.config().providerSettings,
      preference === undefined ? undefined : { useModelProxy: preference });
  }
  const invalid = fixture(t, 'active', 'true');
  await assert.rejects(invalid.invoke(invalid.stage), /Invalid employee chat task snapshot/);
});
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
test('the admitted exact task can launch through a new localhost HTTP request', async t => {
  const f = fixture(t);
  const server = http.createServer((req, res) => {
    try {
      const [task, session, run] = req.url.slice(1).split('/');
      f.admitProvider(task, session, run);
      res.end();
    } catch (error) {
      res.statusCode = 409;
      res.end(error.message);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const request = (task, session, run) => fetch(`http://127.0.0.1:${server.address().port}/${task}/${session}${run ? '/' + run : ''}`, { method: 'POST' });
  const { task_id: task, request_id: session } = f.input;
  await f.invoke(f.stage);
  assert.equal((await request(task, session)).status, 409);
  f.probeProvider(async (taskId, sessionId, runId) => {
    assert.deepEqual([taskId, sessionId, runId], [task, session, session]);
    assert.equal((await request(taskId, sessionId)).status, 409);
    assert.equal((await request(taskId, sessionId, 'unrelated-run')).status, 409);
    const admitted = await request(taskId, sessionId, runId);
    assert.equal(admitted.status, 200, await admitted.text());
    assert.equal((await request('unrelated-task', sessionId, runId)).status, 409);
  });
  assert.equal((await f.invoke({ ...f.input, operation: 'activate' })).status, 'activated');
  assert.deepEqual([...f.launches.keys()], [session]);
  assert.equal((await request(task, session)).status, 200);
});

test('activation recovers an interrupted start and its exact durable enqueue', async t => {
  const f = fixture(t);
  const { task_id: task, request_id: session } = f.input;
  await f.invoke(f.stage);
  f.interruptBeforeRun();
  const activation = { ...f.input, operation: 'activate' };
  await assert.rejects(f.invoke(activation), /Stopped before run creation/);
  assert.equal(f.readReceipt().status, 'activating');
  assert.equal(f.readReceipt().activationRunId, session);
  assert.equal((await f.invoke({ ...f.input, operation: 'status' })).status, 'staged');
  assert.equal((await f.invoke(f.stage)).status, 'staged');
  assert.equal(f.launches.size, 0);
  f.durableRuns.set(session, { taskId: task, sessionId: session, state: 'waiting' });
  assert.equal((await f.invoke(activation)).status, 'activated');
  assert.equal((await f.invoke(activation)).status, 'activated');
  assert.deepEqual([...f.launches.keys()], [session]);
});

test('activation retains an already finished run and refuses a foreign durable run', async t => {
  const f = fixture(t);
  const { task_id: task, request_id: session } = f.input;
  await f.invoke(f.stage);
  f.durableRuns.set(session, { taskId: 'different-task', sessionId: session, state: 'failed' });
  const activation = { ...f.input, operation: 'activate' };
  await assert.rejects(f.invoke(activation), /Activation run identity changed/);
  f.durableRuns.set(session, { taskId: task, sessionId: session, state: 'failed' });
  assert.equal((await f.invoke(activation)).status, 'activated');
  assert.equal(f.launches.size, 0);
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


test('a registered project is resolved to the destination path before activation', async t => {
  const f = fixture(t);
  const project = { groupId: randomUUID(), teamId: 'personal-team', directory: 'packages/app' };
  const local = path.join(f.root, 'destination-monorepo');
  const initial = path.join(local, ...project.directory.split('/'));
  fs.mkdirSync(initial, { recursive: true });
  const folder = { account_group_id: project.groupId, team_id: project.teamId, enabled: true, status: 'pending', local_path: local };
  f.groups.push({ id: project.groupId, team_id: project.teamId, enabled: true });
  f.folders.push(folder);
  const invoke = operation => f.invoke({ ...f.input, operation, project });
  await assert.rejects(invoke('preflight'), /synced project is unavailable/);
  assert.equal(f.rows.size, 0);
  folder.status = 'current';
  assert.equal((await invoke('preflight')).status, 'ready');
  assert.equal((await f.invoke(f.stageWith(project))).status, 'staged');
  assert.equal(f.config().workingDirectory, initial);
  assert.equal(f.config().workingDirectorySource, 'user');
  assert.deepEqual(f.config().reassignedProject, project);
  folder.status = 'conflict';
  await assert.rejects(invoke('activate'), /synced project is unavailable/);
  assert.equal(f.rows.get(f.input.task_id).status, 'paused');
  assert.equal(f.launches.size, 0);
  folder.local_path = path.join(f.root, 'rebound-monorepo');
  const rebound = path.join(folder.local_path, ...project.directory.split('/'));
  fs.mkdirSync(rebound, { recursive: true });
  folder.status = 'current';
  assert.equal((await invoke('activate')).status, 'activated');
  assert.equal(f.config().project, rebound);
  assert.equal(f.config().workingDirectory, rebound);
  assert.deepEqual(f.config().reassignedProject, project);
  assert.deepEqual([...f.launches.keys()], [f.input.request_id]);
  await invoke('activate');
  assert.equal(f.launches.size, 1);
});

test('project lookup ignores retired source bindings and refuses escape paths and project substitution', async t => {
  const f = fixture(t);
  const project = { groupId: randomUUID(), directory: 'app' };
  const local = path.join(f.root, 'monorepo');
  const selected = path.join(local, 'app');
  fs.mkdirSync(selected, { recursive: true });
  const retired = randomUUID();
  f.groups.push({ id: retired, enabled: false, deleted: true }, { id: project.groupId, enabled: true });
  for (const id of [retired, project.groupId]) f.records.push({ folder: { account_group_id: id, enabled: true, path: local } });
  fs.writeFileSync(path.join(f.root, 'session-config.json'), JSON.stringify({ workingDirectory: selected }));
  assert.deepEqual(await f.projectHelper.readReassignmentProject({}, 'source', f.root), project);

  const folder = { account_group_id: project.groupId, enabled: true, status: 'current', local_path: local };
  f.folders.push(folder);
  await assert.rejects(f.invoke({ ...f.input, operation: 'preflight', project: { ...project, directory: '../outside' } }), /Invalid reassignment project/);
  fs.symlinkSync(f.root, path.join(local, 'outside'), 'junction');
  await assert.rejects(f.invoke({ ...f.input, operation: 'preflight', project: { ...project, directory: 'outside' } }), /synced project is unavailable/);
  await assert.rejects(f.invoke(f.stageWith(project, { ...project, groupId: retired })), /snapshot project differs/);
  assert.equal(f.rows.size, 0);
});
