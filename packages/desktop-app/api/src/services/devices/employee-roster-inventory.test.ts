import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import {
  resolveEmployeeDeviceInventory,
  selectEmployeeDirectoryAssignments,
} from './registered-device-service';

// Exercise the actual roster function without starting runtime services or providers.
const source = ts.createSourceFile(
  'dispatch.ts',
  fs.readFileSync(
    path.resolve('packages/desktop-app/api/src/services/devices/employee-directory.ts'),
    'utf8'
  ),
  ts.ScriptTarget.Latest,
  true
);
const declaration = source.statements.find(
  node => ts.isFunctionDeclaration(node) && node.name?.text === 'listManagedEmployees'
);
const actorDeclaration = source.statements.find(
  node => ts.isFunctionDeclaration(node) && node.name?.text === 'resolveEmployeeActor'
);
assert.ok(declaration);
assert.ok(actorDeclaration);
const code = ts.transpileModule(
  `${actorDeclaration.getText(source)}\n${declaration.getText(source)}`,
  {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }
).outputText;
const assignments = [
  {
    employeeId: 'manager',
    agentId: 'manager-agent',
    primaryLaptopDeviceId: 'manager-laptop',
    additionalDeviceIds: [],
  },
  {
    employeeId: 'worker',
    agentId: 'worker-agent',
    primaryLaptopDeviceId: 'worker-laptop',
    additionalDeviceIds: ['phone'],
    managerEmployeeId: 'manager',
  },
  {
    employeeId: 'peer',
    agentId: 'peer-agent',
    primaryLaptopDeviceId: 'peer-laptop',
    additionalDeviceIds: [],
    managerEmployeeId: 'manager',
  },
];
const registeredDevices = {
  devices: ['manager-laptop', 'worker-laptop', 'peer-laptop', 'phone', 'unassigned', 'foreign'].map(
    deviceId => ({
      descriptor: {
        deviceId,
        displayName: deviceId,
        kind: deviceId.endsWith('laptop') ? 'laptop' : 'phone',
        platform: deviceId.endsWith('laptop') ? 'mac' : 'ios',
        capabilities: ['screen_view'],
      },
      workspaceIds: [deviceId === 'foreign' ? 'other' : 'workspace'],
    })
  ),
  runtimeRegistrations: [
    {
      deviceId: 'phone',
      availability: 'unknown',
      connection: {
        transport: 'ios_bridge',
        hostDeviceId: 'worker-laptop',
        udid: 'private-udid',
        bridgeUrl: 'http://private-host/',
      },
    },
  ],
};
function roster(
  deviceId: string,
  workspaceIdSource = 'device',
  overrides: Record<string, unknown> = {}
) {
  const module = { exports: {} as any };
  vm.runInNewContext(code, {
    exports: module.exports,
    module,
    process: { env: {} },
    path,
    console,
    container: {
      resolve: (token: string) =>
        token === 'remote'
          ? {
              getRegisteredDeviceId: async () => deviceId,
            }
          : {},
    },
    FileStorageManager: 'storage',
    RemoteAccessService: 'remote',
    resolveWorkspaceScope: async (_storage: unknown, input: any) => ({
      workspaceId: input.workspaceId || 'workspace',
      workspaceIdSource,
    }),
    getDeviceId: () => {
      throw new Error('Hardware identity must not resolve roster routing');
    },
    getManagedWorkspaceDeviceAssignments: async () => assignments,
    getManagedWorkspaceAgent: async (_storage: unknown, _workspace: string, agentId: string) => ({
      name: agentId,
      description: 'Code profile',
    }),
    resolveEmployeeDeviceInventory,
    selectEmployeeDirectoryAssignments,
    registeredDevices,
    referencePath: () => '/unused/receipts/task.json',
    fs: { readdir: async () => [] },
    fetchEmployeeCapacity: () => {
      throw new Error('Default roster must not poll or start devices');
    },
    ...overrides,
  });
  return module.exports.listManagedEmployees;
}
const normalize = (value: unknown) => JSON.parse(JSON.stringify(value));

test('saved registered identity wins over hardware and raw environment overrides', async () => {
  const result = normalize(
    await roster('worker-laptop', 'session', {
      process: {
        env: { AGLIT_REMOTE_ACCESS_DEVICE_ID: 'foreign', AGLIT_MANAGED_DEVICE_ID: 'unassigned' },
      },
    })({ agentId: 'worker-agent', sessionId: 'existing' })
  );
  assert.equal(result.self.employee_id, 'worker');
});

test('registered identity failure rejects roster access without hardware fallback', async () => {
  await assert.rejects(
    roster('worker-laptop', 'session', {
      container: {
        resolve: () => ({
          getRegisteredDeviceId: async () => {
            throw new Error('Identity unavailable');
          },
        }),
      },
    })({ agentId: 'worker-agent', sessionId: 'existing' }),
    /Identity unavailable/
  );
});

test('manager roster exposes only explicit assigned hardware without private transports', async () => {
  const result = normalize(
    await roster('manager-laptop')({ agentId: 'manager-agent', sessionId: 'existing' })
  );
  assert.deepEqual(
    result.self.registered_devices.map((d: any) => d.deviceId),
    ['manager-laptop']
  );
  assert.deepEqual(
    result.employees.map((e: any) => e.employee_id),
    ['worker', 'peer']
  );
  assert.deepEqual(result.teammates, []);
  assert.deepEqual(
    result.employees[0].registered_devices.map((d: any) => d.deviceId),
    ['worker-laptop', 'phone']
  );
  for (const forbidden of [
    'private-udid',
    'private-host',
    'unassigned',
    'foreign',
    'bridgeUrl',
    'connection',
  ])
    assert.equal(JSON.stringify(result).includes(forbidden), false);
});

test('manager persona on a direct-report laptop retains the actual device authority', async () => {
  const result = normalize(
    await roster('worker-laptop')({ agentId: 'manager-agent', sessionId: 'existing' })
  );
  assert.equal(result.self.employee_id, 'worker');
  assert.deepEqual(result.employees, []);
  assert.deepEqual(
    result.teammates.map((employee: any) => employee.employee_id),
    ['manager', 'peer']
  );
});

test('employee sees self, manager, and teammate hardware without report inventory', async () => {
  const result = normalize(
    await roster('worker-laptop')({ agentId: 'worker-agent', sessionId: 'existing' })
  );
  assert.deepEqual(result.employees, []);
  assert.equal(result.manager.employee_id, 'manager');
  assert.deepEqual(
    result.teammates.map((e: any) => e.employee_id),
    ['manager', 'peer']
  );
  assert.deepEqual(
    result.teammates
      .find((e: any) => e.employee_id === 'peer')
      .registered_devices.map((d: any) => d.deviceId),
    ['peer-laptop']
  );
  assert.deepEqual(
    result.self.registered_devices.map((d: any) => d.deviceId),
    ['worker-laptop', 'phone']
  );
});

test('sessionless directory resolves the team but still requires a registered roster actor', async () => {
  const result = normalize(await roster('worker-laptop', 'default')({ agentId: 'worker-agent' }));
  assert.equal(result.self.employee_id, 'worker');
  await assert.rejects(roster('foreign', 'default')({ agentId: 'worker-agent' }), /not assigned/);
});

test('missing agents and devices outside the team fail closed', async () => {
  await assert.rejects(roster('worker-laptop')(), /requires/);
  await assert.rejects(
    roster('worker-laptop')({ agentId: 'foreign-agent', sessionId: 'existing' }),
    /not assigned/
  );
  await assert.rejects(
    roster('foreign')({ agentId: 'worker-agent', sessionId: 'existing' }),
    /not assigned/
  );
});

test('fresh oversight reads only current capacity, without historical receipts or mutations', async () => {
  const observed: string[] = [];
  const result = normalize(
    await roster('manager-laptop', 'session', {
      fs: {
        readdir: () => {
          throw new Error('Fresh roster must not scan receipts');
        },
      },
      fetchEmployeeCapacity: async (
        _workspace: string,
        _manager: string,
        _device: string,
        employee: string
      ) => {
        observed.push(employee);
        return {
          status: 'available',
          active_count: 1,
          tasks: [{ task_id: 'current', name: 'Current work' }],
        };
      },
    })({ agentId: 'manager-agent', sessionId: 'existing' }, true)
  );
  assert.deepEqual(observed.sort(), ['peer', 'worker']);
  for (const employee of result.employees) {
    assert.equal('delegated_tasks' in employee, false);
    assert.deepEqual(employee.capacity.tasks, [{ task_id: 'current', name: 'Current work' }]);
  }
});

test('cached roster is a bounded recent summary and does not create or update tasks', async () => {
  const references = Array.from({ length: 35 }, (_, i) => ({
    delegation: {
      workspaceId: 'workspace',
      managerEmployeeId: 'manager',
      sourceDeviceId: 'manager-laptop',
      employeeId: 'worker',
      agentId: 'worker-agent',
      targetDeviceId: 'worker-laptop',
      employeeTaskId: `et-${String(i).padStart(40, '0')}`,
    },
    updatedAt: new Date(Date.UTC(2026, 8, 1, 0, i)).toISOString(),
    handoff: { task_name: `Outcome ${i}` },
    lastKnownStatus: { status: 'active', observedAt: '2026-09-01T00:00:00Z' },
  }));
  const result = normalize(
    await roster('manager-laptop', 'session', {
      fs: { readdir: async () => references.map(r => r.delegation.employeeTaskId + '.json') },
      readEmployeeTaskReference: async (_storage: unknown, _agent: string, id: string) =>
        references.find(r => r.delegation.employeeTaskId === id),
      ensureCanonicalManagerTask: () => {
        throw new Error('Roster must be read-only');
      },
      saveEmployeeTaskReference: () => {
        throw new Error('Roster must be read-only');
      },
    })({ agentId: 'manager-agent', sessionId: 'existing' })
  );
  const tasks = result.employees[0].delegated_tasks;
  assert.equal(tasks.length, 20);
  assert.equal(tasks[0].name, 'Outcome 34');
  assert.equal(tasks.at(-1).name, 'Outcome 15');
  assert.equal('parent_task_id' in tasks[0], false);
});
