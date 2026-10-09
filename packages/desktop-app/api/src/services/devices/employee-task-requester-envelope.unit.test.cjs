const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
function compile(file, dependencies) {
  const output = ts.transpileModule(fs.readFileSync(path.join(__dirname, file), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    reportDiagnostics: true,
  });
  assert.equal(output.diagnostics.length, 0);
  const exports = {};
  vm.runInNewContext(output.outputText, {
    exports,
    Buffer,
    Date,
    process,
    require: name => {
      if (name.startsWith('node:')) return require(name);
      return dependencies[name] || {};
    },
  });
  return exports;
}
async function envelope(config, extra = {}) {
  let captured;
  const manager = { employeeId: 'manager', agentId: 'source-agent' };
  const employee = {
    employeeId: 'employee',
    agentId: 'target-agent',
    primaryLaptopDeviceId: 'target-device',
    primaryLaptopPublicKey: 'key',
  };
  const storage = { userDataPath: '/unused' };
  class Storage {}
  class Remote {}
  const service = compile('employee-task-dispatch.ts', {
    './employee-task-receipts': {
      safeEmployeeReferenceId: value => typeof value === 'string' && !!value,
    },
    './employee-task-session-requester': compile('employee-task-session-requester.ts', {}),
    './employee-directory': { resolveEmployeeActor: () => manager },
    '@aglit-ai/types/employee-task-delegation': { isEmployeePeerCoordinationAction: () => true },
    '@aglit-ai/crypto/managed-device-request': {
      readManagedDeviceIdentity: () => ({ deviceId: 'source-device', privateKey: 'test-only' }),
      signedManagedDeviceRequest: async request => {
        captured = request.body;
        throw new Error('captured signed boundary');
      },
    },
    '../../config/remote-config': { getPublicApiBaseUrl: () => 'https://example.test' },
    '../core/file-storage-manager': { FileStorageManager: Storage },
    '../remote/remote-access-service': { RemoteAccessService: Remote },
    tsyringe: {
      container: {
        resolve: token =>
          token === Storage ? storage : { getRegisteredDeviceId: async () => 'source-device' },
      },
    },
    '../tool/first-party-providers/system/tools/workspace-scope': {
      resolveWorkspaceScope: async () => ({ workspaceId: 'team' }),
    },
    '../workspace/workspace-service': {
      getManagedWorkspaceDeviceAssignments: async () => [manager, employee],
      getManagedWorkspaceAgent: async () => ({ name: 'Employee' }),
    },
    '../chat/chat-history-service': { readSessionConfig: () => config },
  });
  await assert.rejects(
    service.executeEmployeeTaskOperation(
      {
        action: 'reject_pending_tool',
        employee_id: 'employee',
        task_id: 'task',
        session_id: 'chat',
        tool_execution_id: 'approval',
        reason: 'obsolete',
        ...extra,
      },
      { id: 'execution', agentId: 'source-agent', sessionId: 'source-chat' }
    ),
    /captured signed boundary|execution and approval settings/
  );
  return captured;
}
test('peer approval request signs authenticated session requester without placing it in tool arguments', async () => {
  const body = await envelope({ remoteAuth: { userEmail: ' Allen@Example.test ' } });
  assert.equal(body.delegation.requestedByEmail, 'allen@example.test');
  assert.equal(body.params.arguments.requestedByEmail, undefined);
  assert.equal(body.delegation.employeeTaskId, 'task');
});
test('missing session provenance stays absent at signed boundary', async () => {
  assert.equal((await envelope({})).delegation.requestedByEmail, undefined);
});
test('model supplied requester is rejected before signed dispatch', async () => {
  assert.equal(await envelope({}, { requestedByEmail: 'claimed@example.test' }), undefined);
});
