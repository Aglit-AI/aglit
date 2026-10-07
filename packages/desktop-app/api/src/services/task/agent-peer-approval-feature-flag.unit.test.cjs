const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
function compile(name, bindings = {}) {
  const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics.length, 0);
  const exports = {};
  vm.runInNewContext(result.outputText, { exports, process, Set, ...bindings });
  return exports;
}
const flag = compile('agent-peer-approval-feature-flag.ts');
const policy = compile('task-approval-oversight.ts');
const task = { id: 'task', status: 'active', requestedByEmail: 'requester@example.test' };
const delegation = {
  managerEmployeeId: 'source',
  employeeId: 'target',
  sourceDeviceId: 'source-device',
  targetDeviceId: 'target-device',
  agentId: 'target-agent',
  originSessionId: 'source-chat',
  requestedByEmail: task.requestedByEmail,
  requestId: 'signed-request',
};
function fixture(changes = {}) {
  return {
    scope: {
      task: { ...task },
      agentId: 'target-agent',
      deviceId: 'target-device',
      delegation: { ...delegation },
      peerApprovalsEnabled: true,
    },
    session: { id: 'target-chat', held: false },
    entry: {
      id: 'approval',
      status: 'pending',
      requestedAt: 'now',
      agentId: 'target-agent',
      sessionId: 'target-chat',
      toolName: 'p1_terminal',
      presentation: { resolvedToolId: 'p1_terminal' },
      arguments: { action: 'type' },
      riskScore: 85,
    },
    ...changes,
  };
}
const denial = (f) => policy.managerApprovalDenial(f.scope, f.session, f.entry);
test('backend flag defaults on, explicit opt-out and unknown values fail closed', () => {
  assert.equal(flag.areAgentPeerApprovalsEnabled({}), true);
  assert.equal(
    flag.areAgentPeerApprovalsEnabled({ AGLIT_AGENT_PEER_APPROVALS_ENABLED: '1' }),
    true
  );
  for (const value of ['0', 'true', '', 'yes'])
    assert.equal(
      flag.areAgentPeerApprovalsEnabled({ AGLIT_AGENT_PEER_APPROVALS_ENABLED: value }),
      false
    );
});
test('authorized peer can approve classified deployment', () =>
  assert.equal(denial(fixture()), ''));
test('disabled flag retains manager-only high-risk denial', () => {
  const f = fixture();
  f.scope.peerApprovalsEnabled = false;
  assert.match(denial(f), /High risk/);
});
test('disabled flag retains routine-file approval', () => {
  const f = fixture();
  f.scope.peerApprovalsEnabled = false;
  f.entry.riskScore = 25;
  f.entry.toolName = 'p1_file';
  f.entry.presentation.resolvedToolId = 'p1_file';
  f.entry.arguments.action = 'patch';
  assert.equal(denial(f), '');
});
for (const [name, mutate, expected] of [
  ['local self-approval', (f) => delete f.scope.delegation, /different authorized agent/],
  [
    'same signed device',
    (f) => (f.scope.delegation.sourceDeviceId = 'target-device'),
    /different authorized agent/,
  ],
  [
    'same employee',
    (f) => (f.scope.delegation.managerEmployeeId = 'target'),
    /different authorized agent/,
  ],
  ['missing original requester', (f) => delete f.scope.delegation.requestedByEmail, /requester/],
  ['user task hold', (f) => (f.scope.task.status = 'paused'), /held or stopped/],
  ['user chat stop', (f) => (f.session.held = true), /held or stopped/],
  ['completed task', (f) => (f.scope.task.status = 'completed'), /held or stopped/],
  ['manual user question', (f) => (f.entry.pausedType = 'manual'), /original user/],
  ['wrong owner', (f) => (f.entry.agentId = 'other'), /ownership/],
  ['wrong chat', (f) => (f.entry.sessionId = 'other'), /ownership/],
  ['resolved approval', (f) => (f.entry.status = 'approved'), /already resolved/],
  ['missing risk', (f) => delete f.entry.riskScore, /Unknown risk/],
  ['invalid risk', (f) => (f.entry.riskScore = 101), /Unknown risk/],
])
  test(name, () => {
    const f = fixture();
    mutate(f);
    assert.match(denial(f), expected);
  });
test('exact approval decision records signed source actor and revalidates ownership', async () => {
  const f = fixture();
  let actor;
  let decisions = 0;
  const args = {
    action: 'approve_pending_tool',
    task_id: 'task',
    session_id: 'target-chat',
    tool_execution_id: 'approval',
    reason: 'Authorized deployment',
  };
  const deps = {
    authorize: async () => f.scope,
    sessions: async () => [f.session],
    pending: async () => [f.entry],
    sanitize: (s) => s,
    approve: async (entry, a, validate) => {
      validate(entry);
      actor = a;
      decisions++;
    },
    reject: async () => assert.fail(),
  };
  const result = await policy.executeTaskApprovalAction(args, deps);
  assert.equal(result.status, 'approved');
  assert.equal(decisions, 1);
  assert.equal(actor.source_device_id, 'source-device');
  assert.equal(actor.manager_employee_id, 'source');
  assert.equal(actor.target_agent_id, 'target-agent');
  deps.approve = async (entry, a, validate) => validate({ ...entry, requestedAt: 'changed' });
  await assert.rejects(
    () => policy.executeTaskApprovalAction(args, deps),
    /exact pending approval changed/
  );
});
function runtimeFixture({
  enabled = true,
  self = false,
  wrongDevice = false,
  wrongRequester = false,
  held = false,
  wrongSession = false,
  unauthenticated = false,
  wrongSource = false,
  explicitWorkspace = false,
} = {}) {
  const f = fixture();
  if (self) f.scope.delegation.sourceDeviceId = 'target-device';
  if (wrongRequester) f.scope.task.requestedByEmail = 'other@example.test';
  const source = {
    employeeId: wrongSource ? 'wrong-source' : 'source',
    primaryLaptopDeviceId: f.scope.delegation.sourceDeviceId,
  };
  const target = {
    employeeId: 'target',
    primaryLaptopDeviceId: 'target-device',
    agentId: 'target-agent',
    managerEmployeeId: 'someone-else',
  };
  const tokens = {};
  const token = (n) => tokens[n] || (tokens[n] = class {});
  const services = {
    FileStorageManager: { getFullFilePath: () => '/session' },
    TaskService: {},
    PausedToolService: {
      ensureStorageLoaded: async () => {},
      rehydratePendingApprovalsForSession: async () => [f.entry],
    },
    AgentManagementService: {
      approvePendingTool: async (a, id, x, y, decision) => {
        await decision.beforeDecision(f.entry);
        decision.validate(f.entry);
      },
    },
    RemoteAccessService: {
      getRegisteredDeviceId: async () => (wrongDevice ? 'foreign-device' : 'target-device'),
    },
  };
  const require = (name) => {
    if (name === 'tsyringe')
      return {
        container: { resolve: (t) => services[Object.keys(tokens).find((k) => tokens[k] === t)] },
      };
    if (name === './agent-peer-approval-feature-flag')
      return { areAgentPeerApprovalsEnabled: () => enabled };
    if (name === './task-approval-oversight') return policy;
    if (name.endsWith('tool-input-schema-validation'))
      return { validateGeneratedToolInput: () => ({ ok: true }) };
    if (name.endsWith('chat-history-service'))
      return {
        readSessionConfig: () => ({
          taskId: 'task',
          agentId: 'target-agent',
          deviceId: wrongSession ? 'foreign-device' : 'target-device',
        }),
      };
    if (name.endsWith('chat-orchestrator-service')) return { wasSessionUserCancelled: () => held };
    if (name.endsWith('session-lifecycle-state-service'))
      return { readSessionTerminalReason: () => null };
    if (name.endsWith('task-definition-contract'))
      return { getTaskDefinitionAgentId: () => 'target-agent' };
    if (name.endsWith('employee-task-binding')) return { assertEmployeeTaskBinding: () => {} };
    if (name.endsWith('employee-directory')) return { resolveEmployeeActor: () => source };
    if (name.endsWith('workspace-service'))
      return { getManagedWorkspaceDeviceAssignments: async () => [source, target] };
    if (name.endsWith('employee-task-delegation'))
      return {
        resolveEmployeeDelegationAssignments: () => ({ manager: source, employee: target }),
        isEmployeeDelegationId: (s) => typeof s === 'string' && s.length > 0,
      };
    if (name.endsWith('workspace-scope'))
      return {
        resolveWorkspaceScope: async () => ({
          workspaceId: 'team',
          workspaceIdSource: explicitWorkspace ? 'explicit' : 'device',
        }),
      };
    if (name.endsWith('sanitize-tool-response'))
      return { sanitizeToolResponseForStorage: (s) => s };
    const className = {
      '../core/file-storage-manager': 'FileStorageManager',
      './task-service': 'TaskService',
      '../agent/paused-tool-service': 'PausedToolService',
      '../agent/agent-management-service': 'AgentManagementService',
      '../remote/remote-access-service': 'RemoteAccessService',
    }[name];
    if (className) return { [className]: token(className) };
    throw new Error('Unexpected import ' + name);
  };
  const runtime = compile('task-approval-runtime.ts', { require });
  const context = unauthenticated
    ? undefined
    : {
        id: 'authenticated-call',
        agentId: 'target-agent',
        sessionId: 'source-chat',
        employeeTaskDelegation: f.scope.delegation,
      };
  const tasks = {
    getDelegatedTaskForExecution: async () => f.scope.task,
    listTaskRuns: async () => [{ chatSessionId: 'target-chat' }],
  };
  return () =>
    runtime.handleTaskApprovalAction(
      {
        action: 'approve_pending_tool',
        task_id: 'task',
        session_id: 'target-chat',
        tool_execution_id: 'approval',
        reason: 'Authorized deployment',
      },
      context,
      tasks
    );
}
test('runtime accepts verified peer without manager relationship only when enabled', async () => {
  assert.equal((await runtimeFixture()()).status, 'approved');
  await assert.rejects(runtimeFixture({ enabled: false }), /ownership mismatch/);
});
for (const [name, options, expected] of [
  ['runtime self-approval', { self: true }, /ownership mismatch/],
  ['runtime wrong target device', { wrongDevice: true }, /ownership mismatch/],
  ['runtime wrong original requester', { wrongRequester: true }, /ownership mismatch/],
  ['runtime wrong signed source', { wrongSource: true }, /ownership mismatch/],
  ['runtime foreign session binding', { wrongSession: true }, /binding mismatch/],
  ['runtime user stop', { held: true }, /held or stopped/],
  ['runtime unauthenticated source', { unauthenticated: true }, /authenticated originating/],
  ['runtime claimed workspace', { explicitWorkspace: true }, /configured team membership/],
])
  test(name, () => assert.rejects(runtimeFixture(options), expected));
