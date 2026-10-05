import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { registeredIdentityFixture } from '../remote/registered-device-identity.fixture';

// Execute each real caller with the real registration identity policy. Stop at the
// authorization boundary so no task, request, tunnel, or receipt is mutated.
const cases = [
  ['employee-directory.ts', 'listManagedEmployees', [{ agentId: 'manager-agent', sessionId: 'chat' }]],
  ['employee-directory.ts', 'getManagedEmployeeComputerLoad', ['report', { agentId: 'manager-agent', sessionId: 'chat' }]],
  ['employee-task-discovery.ts', 'listEmployeeTasks', [{ action: 'list_tasks' }, { agentId: 'manager-agent', sessionId: 'chat' }]],
  ['employee-task-dispatch.ts', 'authorizeEmployeeTaskControl', [{ action: 'pause', employee_id: 'report', task_id: 'task' }, { agentId: 'manager-agent', sessionId: 'chat' }]],
  ['employee-task-dispatch.ts', 'executeEmployeeTaskOperation', [{ action: 'get', employee_id: 'report' }, { id: 'execution', agentId: 'manager-agent', sessionId: 'chat' }]],
] as const;
const assignments = [
  { employeeId: 'manager', agentId: 'manager-agent', primaryLaptopDeviceId: 'registered-device' },
  { employeeId: 'report', agentId: 'report-agent', primaryLaptopDeviceId: 'report-device', managerEmployeeId: 'manager' },
];
const contextCode = (file: string, name: string) => {
  const source = ts.createSourceFile(file, fs.readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const fn = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(fn, name);
  return ts.transpileModule(fn.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
};
function runtime(file: string, name: string, failure = false) {
  const identity = registeredIdentityFixture({
    storedDeviceId: 'registered-device',
    configuredDeviceId: 'unmanaged-override',
    resolutionFails: failure,
  });
  const actorDevices: string[] = [];
  const directories: string[] = [];
  const storage = { userDataPath: '/unused' };
  const serviceToken = 'remote';
  const container = { resolve: (token: unknown) => token === serviceToken ? identity.runtime : storage };
  const dependencies = {
    tsyringe: { container },
    '../remote/remote-access-service': { RemoteAccessService: serviceToken },
    '../workspace/workspace-service': { getManagedWorkspaceDeviceAssignments: async () => assignments },
    './employee-task-dispatch': {},
  };
  const exports: Record<string, (...args: any[]) => Promise<any>> = {};
  vm.runInNewContext(contextCode(file, name), {
    exports, container, RemoteAccessService: serviceToken, FileStorageManager: 'storage',
    process: { env: { AGLIT_REMOTE_ACCESS_DEVICE_ID: 'raw-override', AGLIT_MANAGED_DEVICE_ID: 'other-override' } },
    getDeviceId: () => { throw new Error('Legacy hardware resolver used'); },
    resolveWorkspaceScope: async () => ({ workspaceId: 'workspace', workspaceIdSource: 'session' }),
    getManagedWorkspaceDeviceAssignments: async () => assignments,
    resolveEmployeeActor: (_entries: unknown, _agent: string, device: string) => {
      actorDevices.push(device);
      throw new Error('Observed registered actor');
    },
    safeId: () => true,
    snakeCaseActions: new Set(['pause']),
    allowedActions: new Set(['get']),
    resolveEmployeeTaskReceiptId: async () => 'receipt',
    requireOutboundEmployeeTaskReference: async () => ({ delegation: {} }),
    readEmployeeTaskReference: async () => ({ delegation: {} }),
    path,
    fs: { readdir: async (directory: string) => { directories.push(directory); return []; } },
    require: (dependency: keyof typeof dependencies) => {
      assert.ok(dependency in dependencies, dependency);
      return dependencies[dependency];
    },
  });
  return { fn: exports[name], actorDevices, directories, identity };
}
for (const [file, name, args] of cases) {
  test(name + ' uses saved registration instead of raw env or VM hardware', async () => {
    const h = runtime(file, name);
    await assert.rejects(h.fn(...args), /Observed registered actor/);
    assert.deepEqual(h.actorDevices, ['registered-device']);
    assert.equal(h.identity.detailReads, 0);
  });
  test(name + ' rejects identity failure before actor authorization', async () => {
    const h = runtime(file, name, true);
    await assert.rejects(h.fn(...args), /Identity settings unavailable/);
    assert.deepEqual(h.actorDevices, []);
  });
}
test('manager receipt migration selects the registered device owner', async () => {
  const h = runtime('canonical-employee-task.ts', 'migrateCanonicalManagerTaskReceipts');
  await h.fn({}, { userDataPath: '/unused' }, 'workspace');
  assert.deepEqual(h.directories, [path.join('/unused', 'employee-task-delegation', 'outbound', 'manager-agent')]);
});
test('manager receipt migration rejects identity failure before reading receipts', async () => {
  const h = runtime('canonical-employee-task.ts', 'migrateCanonicalManagerTaskReceipts', true);
  await assert.rejects(h.fn({}, {}, 'workspace'), /Identity settings unavailable/);
  assert.deepEqual(h.directories, []);
});

test('device metadata fallback uses registration while keeping hardware hash diagnostic', async () => {
  const file = '../tool/first-party-providers/system/tools/anywhere-access-tool.ts';
  const source = ts.createSourceFile(file, fs.readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'AnywhereAccessTool') as ts.ClassDeclaration;
  const method = declaration.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(source) === 'getDeviceMetadata');
  assert.ok(method);
  const code = ts.transpileModule('class Metadata { ' + method.getText(source) + ' }; Metadata', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const identity = registeredIdentityFixture({ storedDeviceId: 'registered-device' });
  const Runtime = vm.runInNewContext(code, {
    container: { resolve: () => identity.runtime }, RemoteAccessService: 'remote',
    getDeviceInfo: () => ({ deviceId: 'hardware-device', deviceName: 'Hardware name' }),
  });
  const metadata = new Runtime();
  metadata.requestJson = async () => ({ status: { deviceId: '  ' } });
  const result = await metadata.getDeviceMetadata();
  assert.equal(result.deviceId, 'registered-device');
  assert.equal(result.persistentDeviceIdHash, 'hardware-device');
  metadata.requestJson = async () => ({ status: { deviceId: 'active-device' } });
  assert.equal((await metadata.getDeviceMetadata()).deviceId, 'active-device');
  identity.runtime.resolveSystemSettingsService = async () => { throw new Error('Identity unavailable'); };
  metadata.requestJson = async () => ({ status: {} });
  await assert.rejects(metadata.getDeviceMetadata(), /Identity unavailable/);
});
