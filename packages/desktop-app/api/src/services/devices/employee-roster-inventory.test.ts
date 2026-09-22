import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { resolveEmployeeDeviceInventory } from './registered-device-service';

// Exercise the actual roster function without starting runtime services or providers.
const source = ts.createSourceFile(
  'dispatch.ts',
  fs.readFileSync(
    path.resolve('packages/desktop-app/api/src/services/devices/employee-task-dispatch.ts'),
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
const code = ts.transpileModule(`${actorDeclaration.getText(source)}\n${declaration.getText(source)}`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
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
function roster(deviceId: string, workspaceIdSource = 'session') {
  const module = { exports: {} as any };
  vm.runInNewContext(code, {
    exports: module.exports,
    module,
    process: { env: {} },
    path,
    console,
    container: { resolve: () => ({}) },
    FileStorageManager: 'storage',
    resolveWorkspaceScope: async (_storage: unknown, input: any) => ({
      workspaceId: input.workspaceId || 'workspace',
      workspaceIdSource,
    }),
    getDeviceId: () => deviceId,
    getManagedWorkspaceDeviceAssignments: async () => assignments,
    getManagedWorkspaceAgent: async (_storage: unknown, _workspace: string, agentId: string) => ({
      name: agentId,
      description: 'Code profile',
    }),
    resolveEmployeeDeviceInventory,
    registeredDevices,
    referencePath: () => '/unused/receipts/task.json',
    fs: { readdir: async () => [] },
    fetchEmployeeCapacity: () => {
      throw new Error('Default roster must not poll or start devices');
    },
  });
  return module.exports.listManagedEmployees;
}
const normalize = (value: unknown) => JSON.parse(JSON.stringify(value));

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

test('manager session on a direct-report laptop retains the manager roster', async () => {
  const result = normalize(
    await roster('worker-laptop')({ agentId: 'manager-agent', sessionId: 'existing' })
  );
  assert.equal(result.self.employee_id, 'manager');
  assert.deepEqual(
    result.employees.map((employee: any) => employee.employee_id),
    ['worker', 'peer']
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
    ['peer']
  );
  assert.deepEqual(
    result.teammates[0].registered_devices.map((d: any) => d.deviceId),
    ['peer-laptop']
  );
  assert.deepEqual(
    result.self.registered_devices.map((d: any) => d.deviceId),
    ['worker-laptop', 'phone']
  );
});

test('missing, default, mismatched agent/device and cross-workspace scopes fail closed', async () => {
  await assert.rejects(roster('worker-laptop')(), /requires/);
  await assert.rejects(
    roster('worker-laptop', 'default')({ agentId: 'worker-agent', sessionId: 'existing' }),
    /explicit or session/
  );
  await assert.rejects(
    roster('worker-laptop')({ agentId: 'peer-agent', sessionId: 'existing' }),
    /not assigned/
  );
  await assert.rejects(
    roster('worker-laptop')({ agentId: 'worker-agent', sessionId: 'existing' }, 'other'),
    /primary laptop/
  );
});
