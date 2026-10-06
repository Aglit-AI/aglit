'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');
const createIndex = require('../core/sqlite-task-discovery-index.cjs');
const contract = require('../../../../../types/src/employee-task-delegation.ts');

function load(file, dependencies) {
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  vm.runInNewContext(
    output,
    {
      exports,
      Buffer,
      Date,
      AbortSignal,
      fetch,
      process: { env: {} },
      require: name => {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        if (name.startsWith('node:')) return require(name);
        throw new Error('Unmocked dependency ' + name);
      },
    },
    { filename: file }
  );
  return exports;
}

function harness() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE storage_entries(namespace TEXT,key TEXT,value TEXT,deleted INTEGER,updated_at INTEGER,PRIMARY KEY(namespace,key))'
  );
  const read = createIndex(db);
  const owners = [
    {
      employeeId: 'a-self',
      managerEmployeeId: 'manager',
      agentId: 'agle',
      primaryLaptopDeviceId: 'agle-device',
    },
    {
      employeeId: 'b-peer',
      managerEmployeeId: 'manager',
      agentId: 'peer',
      primaryLaptopDeviceId: 'peer-device',
    },
    { employeeId: 'manager', agentId: 'manager', primaryLaptopDeviceId: 'manager-device' },
  ];
  const catalog = {
    devices: owners.map(owner => ({
      descriptor: { deviceId: owner.primaryLaptopDeviceId, kind: 'laptop' },
      workspaceIds: ['squad'],
    })),
  };
  const state = { assignments: owners, remote: 'healthy', queries: 0, requests: [], resolved: 0 };
  const storage = {
    userDataPath: '/unused',
    queryTaskDiscovery: async request => {
      state.queries++;
      return read(request);
    },
  };
  let service;
  service = load(path.join(__dirname, 'employee-task-discovery.ts'), {
    tsyringe: {
      container: {
        resolve: token => {
          state.resolved++;
          if (token.name === 'RemoteAccessService') return {
            getRegisteredDeviceId: async () => {
              if (state.remote === 'identity-unavailable') throw new Error('Identity unavailable');
              return 'agle-device';
            },
          };
          return storage;
        },
      },
    },
    '@aglit-ai/types/employee-task-delegation': contract,
    '@aglit-ai/types/device-registration': { normalizeRegisteredDeviceCatalog: () => catalog },
    '@aglit-ai/crypto/managed-device-request': {
      readManagedDeviceIdentity: () => ({ deviceId: 'agle-device', privateKey: 'test-key' }),
      signedManagedDeviceRequest: async request => {
        state.requests.push(request);
        if (state.remote === 'offline') throw new Error('offline');
        const discovery = await service.readEmployeeTaskDiscovery(request.body);
        if (state.remote === 'stale')
          discovery.observed_at = new Date(Date.now() - 60000).toISOString();
        if (state.remote === 'wrong-owner')
          discovery.tasks = discovery.tasks.map(task => ({ ...task, agent_id: 'outside' }));
        if (state.remote === 'extra')
          discovery.tasks = discovery.tasks.map(task => ({
            ...task,
            private_notes: 'must not leave runtime',
          }));
        return { discovery };
      },
    },
    '../../../../../public-api/src/worker/registered-device-catalog.json': {},
    '../../config/remote-config': { getPublicApiBaseUrl: () => 'https://unused.invalid' },
    '../core/file-storage-manager': { FileStorageManager: class {} },
    '../remote/remote-access-service': { RemoteAccessService: class RemoteAccessService {} },
    '../workspace/workspace-service': {
      getManagedWorkspaceDeviceAssignments: async (_, workspaceId) =>
        workspaceId === 'squad' ? state.assignments : [],
      getManagedWorkspaceAgent: async (_, __, agentId) =>
        state.remote === 'missing-profile' && agentId === 'peer' ? null : { name: agentId },
    },
    '../tool/first-party-providers/system/tools/workspace-scope': {
      resolveWorkspaceScope: async (_, args) => ({
        workspaceId: args.workspaceId ?? 'squad',
        workspaceIdSource: args.workspaceId ? 'explicit' : 'session',
      }),
    },
    './employee-directory': {
      resolveEmployeeActor: (entries, agentId, deviceId) =>
        entries.find(
          owner => owner.agentId === agentId && owner.primaryLaptopDeviceId === deviceId
        ),
    },
  });
  const put = (id, agentId, ticket, title = id) =>
    db.prepare('INSERT INTO storage_entries VALUES(?,?,?,?,?)').run(
      'tasks',
      'task:' + id,
      JSON.stringify({
        id,
        ticketId: ticket,
        name: title,
        status: 'active',
        workspaceId: 'squad',
        chatSessionId: 'chat-' + id,
        sequence: { tool: { config: { agentId } } },
      }),
      0,
      1
    );
  const context = { agentId: 'agle', sessionId: 'original-chat', id: 'execution' };
  return { db, put, state, context, service };
}

test('one current-work read covers every owner fairly and exact detail reads have a usable receipt-free route', async () => {
  const { db, put, state, context, service } = harness();
  try {
    for (let i = 1; i <= 10; i++) put('own' + i, 'agle', 'AGLI-' + i);
    put('peer1', 'peer', 'AGLI-2605');
    const result = await service.listEmployeeTasks(
      { action: 'list_tasks', view: 'current_work' },
      context
    );
    assert.deepEqual(
      Array.from(result.employees, e => e.employee_id),
      ['a-self', 'b-peer', 'manager']
    );
    assert.equal(result.tasks.filter(t => t.employee_id === 'a-self').length, 3);
    assert.equal(result.tasks.filter(t => t.employee_id === 'b-peer').length, 1);
    assert.equal(result.employees.find(e => e.employee_id === 'manager').execution_status, 'idle');
    assert.equal(
      result.employees.find(e => e.employee_id === 'a-self').execution_status,
      'unknown'
    );
    assert.equal(result.employees.find(e => e.employee_id === 'a-self').has_more, true);
    assert.ok(result.tasks.every(t => !t.run_is_active));
    const route = result.tasks.find(t => t.employee_id === 'b-peer').next_read;
    assert.equal(route.read_task, true);
    const detail = await service.listEmployeeTasks(
      {
        action: route.action,
        employee_id: route.employee_id,
        search: route.search,
        read_task: true,
      },
      context
    );
    assert.equal(detail.tasks[0].task_details.id, 'peer1');
    state.remote = 'offline';
    const offline = await service.listEmployeeTasks(
      { action: 'list_tasks', view: 'current_work' },
      context
    );
    assert.equal(offline.partial, true);
    assert.equal(
      offline.employees.find(e => e.employee_id === 'b-peer').execution_status,
      'unavailable'
    );
    await assert.rejects(
      service.listEmployeeTasks({ action: 'list_tasks', view: 'current_work', limit: 1 }, context)
    );
    await assert.rejects(
      service.listEmployeeTasks(
        { action: 'list_tasks', read_task: true, search: 'AGLI-1' },
        context
      )
    );
  } finally {
    db.close();
  }
});

test('callable generated contract dispatches list_tasks and rejects unknown or malformed fields before effects', async () => {
  const types = require('../../../../../types/dist/index.js');
  const validation = load(path.join(__dirname, '../tool/tool-input-schema-validation.ts'), {
    '@aglit-ai/types': types,
  });
  let called = 0;
  const toolModule = load(
    path.join(__dirname, '../tool/first-party-providers/system/tools/employee-tool.ts'),
    {
      '../../base-tool': {
        BaseTool: class {
          createErrorResult(error) {
            return { isError: true, error };
          }
          createSuccessResult(result) {
            return { result };
          }
        },
      },
      '../../../../devices/employee-task-dispatch': {},
      '../../../../devices/employee-task-result': {},
      '../../../../devices/employee-task-discovery': {
        listEmployeeTasks: async args => {
          called++;
          return { success: true, action: args.action, tasks: [] };
        },
      },
      '../../../tool-input-schema-validation': validation,
      '../../../../task/task-service': {},
      '../../../../task/task-approval-oversight': { TASK_APPROVAL_ACTIONS: new Set() },
      tsyringe: {
        container: {
          resolve: () => {
            throw new Error('Unexpected mutation service');
          },
        },
      },
    }
  );
  const tool = new toolModule.EmployeeTool();
  const result = await tool.execute(
    { action: 'list_tasks', limit: 1, employee_id: 'b-peer' },
    { agentId: 'agle' }
  );
  assert.equal(result.result.action, 'list_tasks');
  assert.equal(called, 1);
  for (const args of [
    { action: 'list_tasks', hidden_control: true },
    { action: 'list_tasks', limit: '1' },
    { action: 'list_tasks', status: ['active'] },
    { action: 'list_tasks', limit: 101 },
  ]) {
    assert.equal((await tool.execute(args, { agentId: 'agle' })).isError, true);
  }
  assert.equal(called, 1);
});

test('local and delegated exact lookup return canonical owner and supported exact routes without receipts', async () => {
  const { db, put, state, context, service } = harness();
  try {
    put('local1', 'agle', 'AGLI-2632');
    put('remote1', 'peer', 'AGLI-2605');
    put('mention1', 'agle', 'AGLI-1', 'AGLI-2605');
    const remote = await service.listEmployeeTasks(
      { action: 'list_tasks', search: 'AGLI-2605' },
      context
    );
    assert.equal(remote.tasks.length, 1);
    assert.equal(remote.tasks[0].task_id, 'remote1');
    assert.equal(remote.tasks[0].employee_id, 'b-peer');
    assert.equal(remote.tasks[0].chat_session_id, 'chat-remote1');
    assert.equal(remote.tasks[0].next_read.search, 'remote1');
    assert.equal(remote.tasks[0].next_follow_up.arguments.task_id, 'remote1');
    assert.equal(remote.tasks[0].next_follow_up.arguments.session_id, 'chat-remote1');
    assert.ok(
      state.requests.every(
        request => request.body.method === 'employee/tasks' && request.timeoutMs === 8000
      )
    );
    const local = await service.listEmployeeTasks(
      { action: 'list_tasks', employee_id: 'a-self', search: 'local1' },
      context
    );
    assert.equal(local.tasks[0].task_id, 'local1');
    assert.equal(local.partial, false);
  } finally {
    db.close();
  }
});

test('owner-scoped pagination crosses runtimes without duplicate rows and rejects changed filters/roster', async () => {
  const { db, put, state, context, service } = harness();
  try {
    put('self1', 'agle', 'AGLI-1');
    put('self2', 'agle', 'AGLI-2');
    put('peer1', 'peer', 'AGLI-3');
    let cursor;
    const ids = [];
    do {
      const page = await service.listEmployeeTasks(
        { action: 'list_tasks', limit: 1, ...(cursor ? { cursor } : {}) },
        context
      );
      ids.push(...page.tasks.map(task => task.task_id));
      cursor = page.next_cursor;
    } while (cursor);
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, 3);
    const first = await service.listEmployeeTasks({ action: 'list_tasks', limit: 1 }, context);
    await assert.rejects(
      service.listEmployeeTasks(
        { action: 'list_tasks', status: 'paused', cursor: first.next_cursor },
        context
      ),
      /filters/
    );
    state.assignments = state.assignments.filter(owner => owner.agentId !== 'peer');
    await assert.rejects(
      service.listEmployeeTasks({ action: 'list_tasks', cursor: first.next_cursor }, context),
      /roster/
    );
  } finally {
    db.close();
  }
});

test('offline, stale and wrongly scoped owners are explicit partial results; extra response fields are excluded', async () => {
  const { db, put, state, context, service } = harness();
  try {
    put('peer1', 'peer', 'AGLI-3');
    for (const failure of ['offline', 'stale', 'wrong-owner', 'missing-profile']) {
      state.remote = failure;
      const result = await service.listEmployeeTasks(
        { action: 'list_tasks', employee_id: 'b-peer' },
        context
      );
      assert.equal(result.partial, true, failure);
      assert.equal(result.unavailable_owners[0].employee_id, 'b-peer');
      assert.equal(result.tasks.length, 0);
    }
    state.remote = 'extra';
    const result = await service.listEmployeeTasks(
      { action: 'list_tasks', employee_id: 'b-peer' },
      context
    );
    assert.equal(result.tasks.length, 1);
    assert.equal(Object.hasOwn(result.tasks[0], 'private_notes'), false);
  } finally {
    db.close();
  }
});

test('unknown inputs, forged workspace and revoked owner cannot issue SQL or remote reads', async () => {
  const { db, state, context, service } = harness();
  try {
    await assert.rejects(
      service.listEmployeeTasks({ action: 'list_tasks', role: 'manager' }, context),
      /Unknown/
    );
    assert.equal(state.resolved, 0);
    await assert.rejects(
      service.listEmployeeTasks({ action: 'list_tasks', workspace_id: 'outside' }, context)
    );
    await assert.rejects(
      service.listEmployeeTasks({ action: 'list_tasks', employee_id: 'outside' }, context)
    );
    await assert.rejects(service.listEmployeeTasks({ action: 'list_tasks', limit: '1' }, context));
    assert.equal(state.queries, 0);
    assert.equal(state.requests.length, 0);
    state.assignments = state.assignments.filter(owner => owner.agentId !== 'peer');
    await assert.rejects(
      service.readEmployeeTaskDiscovery({
        method: 'employee/tasks',
        delegation: {
          version: 1,
          managerEmployeeId: 'manager',
          employeeId: 'b-peer',
          sourceDeviceId: 'agle-device',
          targetDeviceId: 'peer-device',
          workspaceId: 'squad',
          agentId: 'peer',
          requestId: 'request1',
        },
        query: {},
      }),
      /revoked/
    );
    assert.equal(state.queries, 0);
  } finally {
    db.close();
  }
});
