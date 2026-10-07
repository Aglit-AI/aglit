const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
const api = 'packages/desktop-app/api/src/';
function load(relative, mocks = {}) {
  const filename = path.join(root, relative);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true,
      esModuleInterop: true,
    },
  });
  assert.equal(
    compiled.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error).length,
    0
  );
  const exports = {};
  const module = { exports };
  vm.runInThisContext(
    '(function(require,module,exports,__filename,__dirname){' + compiled.outputText + '\n})',
    { filename }
  )(
    name => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith('.') || name.startsWith('@aglit-ai/'))
        throw new Error('Unexpected test dependency: ' + name);
      return require(name);
    },
    module,
    exports,
    filename,
    path.dirname(filename)
  );
  return module.exports;
}
const generated = load('packages/types/src/generated/tool-schemas.ts');
const validation = load(api + 'services/tool/tool-input-schema-validation.ts', {
  '@aglit-ai/types': generated,
});
const contract = load('packages/types/src/employee-task-delegation.ts');
const service = load(api + 'services/task/task-approval-oversight.ts');
const assignment = [
  { employeeId: 'manager', agentId: 'manager-agent', primaryLaptopDeviceId: 'manager-device' },
  {
    employeeId: 'engineer',
    agentId: 'engineer-agent',
    primaryLaptopDeviceId: 'engineer-device',
    managerEmployeeId: 'manager',
  },
];
const delegation = {
  version: 1,
  managerEmployeeId: 'manager',
  employeeId: 'engineer',
  sourceDeviceId: 'manager-device',
  targetDeviceId: 'engineer-device',
  workspaceId: 'workspace',
  agentId: 'engineer-agent',
  originSessionId: 'manager-session',
  employeeTaskId: 'task',
  requestId: 'decision-request',
  requestedByEmail: 'requester@example.test',
};
const task = {
  id: 'task',
  workspaceId: 'workspace',
  status: 'active',
  ticketId: 'AGLI-2600',
  requestedByEmail: 'requester@example.test',
  sequence: {
    tool: {
      config: { agentId: 'engineer-agent', metadata: { employeeTaskDelegation: delegation } },
    },
  },
};
const binding = load(api + 'services/devices/employee-task-binding.ts', {
  '@aglit-ai/types/employee-task-delegation': contract,
  '../task/task-definition-contract': {
    getTaskDefinitionAgentId: t => t.sequence.tool.config.agentId,
  },
});
const entry = () => ({
  id: 'approval',
  sessionId: 'engineer-session',
  agentId: 'engineer-agent',
  toolName: 'p1_file',
  presentation: { resolvedToolId: 'p1_file', displayName: 'Edit source' },
  arguments: {
    action: 'patch',
    patch: 'sensitive contents excluded',
    x_aglit_ai_tool_reason: 'Routine edit',
  },
  status: 'pending',
  riskScore: 45,
  requestedAt: new Date().toISOString(),
});
const input = (action = 'list_pending_approvals', extra = {}) => ({
  action,
  task_id: 'task',
  ...(action === 'list_pending_approvals'
    ? {}
    : {
        session_id: 'engineer-session',
        tool_execution_id: 'approval',
        reason: 'Reviewed routine edit',
      }),
  ...extra,
});

test('source management decision methods revalidate before any consumption', async () => {
  const filename = path.join(root, api + 'services/agent/agent-management-service.ts');
  const sf = ts.createSourceFile(
    filename,
    fs.readFileSync(filename, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const declaration = sf.statements.find(
    n => ts.isClassDeclaration(n) && n.name?.text === 'AgentManagementService'
  );
  const printer = ts.createPrinter();
  const methods = declaration.members.filter(
    n =>
      ts.isMethodDeclaration(n) &&
      ['approvePendingTool', 'rejectPendingTool'].includes(n.name.getText(sf))
  );
  assert.equal(methods.length, 2);
  const code =
    'class Harness {' +
    methods.map(m => printer.printNode(ts.EmitHint.Unspecified, m, sf)).join('\n') +
    '}\nmodule.exports=Harness;';
  const compiled = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext('(function(module){' + compiled + '})')(module);
  const Harness = module.exports;
  for (const action of ['approvePendingTool', 'rejectPendingTool']) {
    const instance = new Harness(),
      e = entry();
    let consumed = 0;
    instance.getToolApprovalService = () => ({
      ensureStorageLoaded: async () => {},
      getPendingApproval: () => e,
      consumePendingApproval: () => {
        consumed++;
      },
    });
    instance.isToolExecutionActive = () => true;
    const options = {
      decisionActor: { manager_employee_id: 'manager' },
      beforeDecision: async () => {},
      validate: () => {
        throw new Error('stale decision');
      },
    };
    const invoke = o =>
      action === 'approvePendingTool'
        ? instance[action](e.agentId, e.id, undefined, undefined, o)
        : instance[action](e.agentId, e.id, 'reason', o);
    await assert.rejects(invoke(options), /stale decision/);
    assert.equal(consumed, 0);
    await assert.rejects(
      invoke({
        ...options,
        beforeDecision: async () => {
          throw new Error('user hold');
        },
      }),
      /user hold/
    );
    assert.equal(consumed, 0);
    if (action === 'approvePendingTool') {
      await assert.rejects(invoke({ ...options, validate: () => {} }), /already running/);
      assert.equal(consumed, 0);
    }
  }
});
test('manager output projection preserves approval rows and decisions on the canonical task', () => {
  const projection = load(api + 'services/devices/employee-task-result.ts', {
    './canonical-employee-task': { delegatedTaskExecution: () => ({ role: 'manager' }) },
    '../task/task-approval-oversight': service,
  });
  const reference = { delegation };
  const managerTask = {
    ...task,
    delegatedExecution: { role: 'manager', sessionId: 'engineer-session' },
  };
  for (const action of ['list_pending_approvals', 'approve_pending_tool', 'reject_pending_tool']) {
    const outcome = {
      success: true,
      action,
      task_id: 'task',
      approvals: [{ tool_execution_id: 'approval' }],
      status: 'approved',
    };
    const r = projection.scopeEmployeeTaskResult(
      { content: [], _meta: { result: outcome } },
      reference,
      managerTask,
      'manager-agent'
    );
    assert.deepEqual(r._meta.result, outcome);
    assert.equal(r._meta.task.deviceId, 'manager-device');
    assert.equal(r._meta.employeeTask.employee.deviceId, 'engineer-device');
  }
});

test('actual EmployeeTool routes exact engineer/task/session independent of selected device', async () => {
  class BaseTool {
    createErrorResult(message) {
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
    createSuccessResult(result) {
      return { content: [], _meta: { result } };
    }
  }
  class TaskService {}
  const calls = [];
  const toolModule = load(
    api + 'services/tool/first-party-providers/system/tools/employee-tool.ts',
    {
      '../../base-tool': { BaseTool },
      '../../../../devices/employee-task-dispatch': {
        executeEmployeeTaskOperation: async (args, context) => {
          calls.push({ args, context });
          return {
            content: [],
            _meta: { employeeTask: { delegation }, result: { action: args.action } },
          };
        },
        listManagedEmployees: async () => {},
        getManagedEmployeeComputerLoad: async () => {},
      },
      '../../../../devices/employee-task-result': { scopeEmployeeTaskResult: r => r },
      '../../../../task/task-service': { TaskService },
      tsyringe: {
        container: { resolve: () => ({ getDelegatedTaskForExecution: async () => task }) },
      },
      '../../../../task/task-approval-oversight': service,
      '../../../tool-input-schema-validation': validation,
      './workspace-scope': { omitRetiredWorkspaceSelectors: args => args },
      '../../../../devices/employee-task-discovery': { listEmployeeTasks: async () => {} },
      '../../../../devices/employee-vm-restart': { requestEmployeeVmRestart: async () => {} },
    }
  );
  const tool = new toolModule.EmployeeTool();
  const context = {
    id: 'manager-execution',
    agentId: 'manager-agent',
    sessionId: 'manager-session',
    metadata: { selectedDeviceId: 'unrelated-device' },
  };
  for (const action of ['list_pending_approvals', 'approve_pending_tool', 'reject_pending_tool']) {
    const args = input(action, { employee_id: 'engineer' });
    assert.equal((await tool.execute(args, context)).isError, undefined);
    assert.deepEqual(calls.at(-1).args, args);
    assert.equal(calls.at(-1).context.sessionId, 'manager-session');
  }
  const count = calls.length;
  assert.equal(
    (
      await tool.execute(
        input('approve_pending_tool', { employee_id: 'engineer', device_id: 'forged' }),
        context
      )
    ).isError,
    true
  );
  assert.equal(calls.length, count);
});
function deps(overrides = {}) {
  const e = entry(),
    calls = [];
  const scope = {
    task,
    workspaceId: 'workspace',
    agentId: 'engineer-agent',
    deviceId: 'engineer-device',
    employeeId: 'engineer',
    delegation,
  };
  return {
    calls,
    e,
    scope,
    authorize: async () => scope,
    sessions: async () => [{ id: 'engineer-session', held: false }],
    pending: async () => [e],
    sanitize: v => v,
    approve: async (current, actor, validate) => {
      validate(current);
      calls.push({ status: 'approved', actor });
    },
    reject: async (current, reason, actor, validate) => {
      validate(current);
      calls.push({ status: 'rejected', reason, actor });
    },
    ...overrides,
  };
}

test('generated schemas reject unknown identity, aliases, missing exact IDs and invalid limits', () => {
  for (const tool of ['p1_task', 'p1_employee']) {
    const args = input(
      'approve_pending_tool',
      tool === 'p1_employee' ? { employee_id: 'engineer' } : {}
    );
    assert.equal(validation.validateGeneratedToolInput(tool, args).ok, true);
    for (const forged of [
      { role: 'manager' },
      { sessionId: 'other' },
      { requestedByEmail: 'fake' },
      { skipTouchId: true },
    ])
      assert.equal(validation.validateGeneratedToolInput(tool, { ...args, ...forged }).ok, false);
    assert.equal(
      validation.validateGeneratedToolInput(tool, { ...args, tool_execution_id: undefined }).ok,
      false
    );
  }
  assert.equal(
    validation.validateGeneratedToolInput('p1_task', input('list_pending_approvals', { limit: 51 }))
      .ok,
    false
  );
});
test('signed delegation parser binds approval actions to exact tasks while transport remains team scoped', () => {
  for (const action of ['list_pending_approvals', 'approve_pending_tool', 'reject_pending_tool']) {
    const request = {
      method: 'tools/call',
      params: { name: 'p1_task', arguments: input(action) },
      delegation,
    };
    assert.equal(contract.parseEmployeeTaskRequest(request).params.arguments.action, action);
    assert.throws(() =>
      contract.parseEmployeeTaskRequest({
        ...request,
        params: { ...request.params, arguments: input(action, { task_id: 'other' }) },
      })
    );
    // Transport admission does not grant manager decision eligibility.
    assert.equal(contract.isEmployeePeerCoordinationAction(action), true);
    assert.deepEqual(contract.resolveEmployeeDelegationAssignments(delegation, assignment), {
      manager: assignment[0],
      employee: assignment[1],
    });
    assert.deepEqual(
      contract.resolveEmployeeDelegationAssignments(
        { ...delegation, sourceDeviceId: 'engineer-device' },
        assignment
      ),
      { manager: assignment[1], employee: assignment[1] }
    );
    binding.assertEmployeeTaskBinding(task, delegation, action);
    assert.throws(() =>
      binding.assertEmployeeTaskBinding({ ...task, id: 'other-task' }, delegation, action)
    );
  }
});
test('bounded inventory excludes raw arguments, manual input, other sessions and resolved entries', async () => {
  const d = deps();
  d.pending = async () => [
    d.e,
    { ...entry(), id: 'foreign', agentId: 'other' },
    { ...entry(), id: 'resolved', status: 'rejected' },
    { ...entry(), id: 'manual', pausedType: 'manual' },
    { ...entry(), id: 'second' },
  ];
  const r = await service.executeTaskApprovalAction(
    input('list_pending_approvals', { limit: 1 }),
    d
  );
  assert.equal(r.approvals.length, 1);
  assert.equal(r.has_more, true);
  assert.equal(r.approvals[0].can_approve, true);
  assert.equal(JSON.stringify(r).includes('sensitive contents'), false);
  assert.equal(r.approvals[0].employee_id, 'engineer');
  d.scope.delegation = undefined;
  assert.equal(
    (await service.executeTaskApprovalAction(input(), d)).approvals[0].can_approve,
    false
  );
  await assert.rejects(
    service.executeTaskApprovalAction(input('approve_pending_tool'), d),
    /own pending/
  );
});
test('manager decisions retain original requester and exact employee target', async () => {
  for (const action of ['approve_pending_tool', 'reject_pending_tool']) {
    const d = deps();
    const r = await service.executeTaskApprovalAction(input(action), d);
    assert.equal(d.calls.length, 1);
    assert.equal(d.calls[0].actor.manager_employee_id, 'manager');
    assert.equal(d.calls[0].actor.original_requester_email, 'requester@example.test');
    assert.equal(d.calls[0].actor.target_device_id, 'engineer-device');
    assert.equal(d.calls[0].actor.target_session_id, 'engineer-session');
    assert.equal(r.status, action === 'approve_pending_tool' ? 'approved' : 'rejected');
  }
});
test('holds, risk gaps, releases and unsupported effects never reach the resolver', async () => {
  for (const mutate of [
    d => {
      d.scope.task = { ...task, status: 'paused' };
    },
    d => {
      d.sessions = async () => [{ id: 'engineer-session', held: true }];
    },
    d => {
      d.e.riskScore = undefined;
    },
    d => {
      d.e.riskScore = 90;
    },
    d => {
      d.e.toolName = 'p1_terminal';
      d.e.presentation.resolvedToolId = 'p1_terminal';
      d.e.arguments = { action: 'type', text: 'deploy' };
    },
    d => {
      d.scope.delegation = { ...delegation, requestedByEmail: undefined };
    },
  ]) {
    const d = deps();
    mutate(d);
    await assert.rejects(service.executeTaskApprovalAction(input('approve_pending_tool'), d));
    assert.equal(d.calls.length, 0);
  }
});
test('already-resolved, changed approval and unauthorized session do not replay a decision', async () => {
  const d = deps({ pending: async () => [] });
  assert.equal(
    (await service.executeTaskApprovalAction(input('approve_pending_tool'), d)).status,
    'already_resolved'
  );
  assert.equal(d.calls.length, 0);
  const changed = deps();
  changed.approve = async (e, actor, validate) => validate({ ...e, status: 'rejected' });
  await assert.rejects(
    service.executeTaskApprovalAction(input('approve_pending_tool'), changed),
    /changed/
  );
  await assert.rejects(
    service.executeTaskApprovalAction(
      input('approve_pending_tool', { session_id: 'foreign' }),
      deps()
    ),
    /exact authorized/
  );
});

test('actual runtime action enforces local owner, signed manager, workspace, run and stop boundaries', async () => {
  class Storage {}
  class Paused {}
  class Management {}
  class Remote {}
  const config = { taskId: 'task', agentId: 'engineer-agent', deviceId: 'engineer-device' };
  let activeTask = { ...task },
    localWorkspace = 'workspace',
    stopped = false,
    resolved = [];
  const d = deps();
  const tokens = new Map([
    [Remote, { getRegisteredDeviceId: async () => 'engineer-device' }],
    [Storage, { getFullFilePath: segments => '/fixture/' + segments.join('/') }],
    [
      Paused,
      {
        ensureStorageLoaded: async () => {},
        rehydratePendingApprovalsForSession: async () => [d.e],
      },
    ],
    [
      Management,
      {
        approvePendingTool: async (a, id, f, m, o) => {
          await o.beforeDecision(d.e);
          o.validate(d.e);
          resolved.push({ a, id, actor: o.decisionActor });
        },
        rejectPendingTool: async (a, id, reason, o) => {
          await o.beforeDecision(d.e);
          o.validate(d.e);
          resolved.push({ a, id, reason, actor: o.decisionActor });
        },
      },
    ],
  ]);
  const runtime = load(api + 'services/task/task-approval-runtime.ts', {
    tsyringe: {
      container: {
        resolve: t => {
          assert(tokens.has(t));
          return tokens.get(t);
        },
      },
    },
    '../tool/tool-input-schema-validation': validation,
    '../core/file-storage-manager': { FileStorageManager: Storage },
    './task-service': {},
    '../agent/paused-tool-service': { PausedToolService: Paused },
    '../agent/agent-management-service': { AgentManagementService: Management },
    '../chat/chat-history-service': { readSessionConfig: () => config },
    '../chat/chat-orchestrator-service': { wasSessionUserCancelled: () => stopped },
    '../chat/session-lifecycle-state-service': {
      readSessionTerminalReason: () => (stopped ? 'stopped' : null),
    },
    '../remote/remote-access-service': { RemoteAccessService: Remote },
    './task-definition-contract': { getTaskDefinitionAgentId: t => t.sequence.tool.config.agentId },
    '../devices/employee-task-binding': binding,
    '../devices/employee-directory': {
      resolveEmployeeActor: (as, agent, device) =>
        as.find(a => a.agentId === agent && a.primaryLaptopDeviceId === device),
    },
    '../workspace/workspace-service': {
      getManagedWorkspaceDeviceAssignments: async () =>
        localWorkspace === 'workspace' ? assignment : [],
    },
    '@aglit-ai/types/employee-task-delegation': contract,
    '../tool/first-party-providers/system/tools/workspace-scope': {
      resolveWorkspaceScope: async () => ({
        workspaceId: localWorkspace,
        workspaceIdSource: 'device',
      }),
    },
    '../../utils/sanitize-tool-response': { sanitizeToolResponseForStorage: v => v },
    './task-approval-oversight': service,
  });
  const tasks = {
    getTaskForExecution: async () => activeTask,
    getDelegatedTaskForExecution: async () => activeTask,
    listTaskRuns: async () => [{ chatSessionId: 'engineer-session' }],
  };
  const context = { id: 'execution', agentId: 'engineer-agent', sessionId: 'caller-session' };
  const old = [process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID, process.env.AGLIT_MANAGED_DEVICE_ID];
  delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  delete process.env.AGLIT_MANAGED_DEVICE_ID;
  try {
    assert.equal(
      (await runtime.handleTaskApprovalAction(input(), context, tasks)).approvals.length,
      1
    );
    await assert.rejects(
      runtime.handleTaskApprovalAction(input(), { ...context, agentId: 'manager-agent' }, tasks),
      /local task owner/
    );
    localWorkspace = 'other';
    await assert.rejects(
      runtime.handleTaskApprovalAction(input(), context, tasks),
      /local task owner/
    );
    localWorkspace = 'workspace';
    await assert.rejects(
      runtime.handleTaskApprovalAction(
        input('list_pending_approvals', { session_id: 'foreign' }),
        context,
        tasks
      ),
      /bound/
    );
    config.deviceId = 'other-device';
    await assert.rejects(
      runtime.handleTaskApprovalAction(input(), context, tasks),
      /binding mismatch/
    );
    config.deviceId = 'engineer-device';
    const manager = { ...context, employeeTaskDelegation: delegation };
    for (const changed of [
      { sourceDeviceId: 'engineer-device' },
      { managerEmployeeId: 'engineer' },
    ]) {
      await assert.rejects(
        runtime.handleTaskApprovalAction(
          input('approve_pending_tool'),
          { ...manager, employeeTaskDelegation: { ...delegation, ...changed } },
          tasks
        ),
        /ownership mismatch/
      );
      assert.equal(resolved.length, 0);
    }
    for (const action of ['approve_pending_tool', 'reject_pending_tool'])
      assert.equal(
        (await runtime.handleTaskApprovalAction(input(action), manager, tasks)).status,
        action === 'approve_pending_tool' ? 'approved' : 'rejected'
      );
    assert.equal(resolved.length, 2);
    assert.equal(resolved[0].actor.source_device_id, 'manager-device');
    await assert.rejects(
      runtime.handleTaskApprovalAction(
        input('approve_pending_tool'),
        { ...manager, employeeTaskDelegation: { ...delegation, targetDeviceId: 'other-device' } },
        tasks
      )
    );
    stopped = true;
    await assert.rejects(
      runtime.handleTaskApprovalAction(input('approve_pending_tool'), manager, tasks),
      /held or stopped/
    );
    const count = resolved.length;
    await assert.rejects(
      runtime.handleTaskApprovalAction(
        input('approve_pending_tool', { skipTouchId: true }),
        manager,
        tasks
      ),
      /Invalid scoped/
    );
    assert.equal(resolved.length, count);
  } finally {
    for (const [i, key] of ['AGLIT_REMOTE_ACCESS_DEVICE_ID', 'AGLIT_MANAGED_DEVICE_ID'].entries())
      if (old[i] === undefined) delete process.env[key];
      else process.env[key] = old[i];
  }
});
test('actual PausedToolService writes decision attribution on the original execution record', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agli-2600-'));
  const pausedModule = load(api + 'services/agent/paused-tool-service.ts', {
    tsyringe: { inject: () => () => {}, singleton: () => () => {} },
    '../chat/chat-orchestrator-service': {
      setSessionPendingApproval: () => {},
      wasSessionFinalized: () => false,
    },
    '../chat/session-path-resolver': { resolveSessionPath: () => null },
    '../chat/session-timeline-log': { readRecentSessionTimelineEntries: () => [] },
    '../core/file-storage-manager': { FileStorageManager: class {} },
  });
  const storage = { list: async () => [], put: async () => {}, delete: async () => {} };
  const paused = new pausedModule.PausedToolService(storage);
  await paused.ensureStorageLoaded();
  try {
    const e = { ...entry(), sessionPath: temp };
    fs.mkdirSync(path.join(temp, 'tool-use'));
    const file = path.join(temp, 'tool-use', 'timestamp_' + e.id + '.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        metadata: { ...e, approvalStatus: 'pending' },
        request: { toolName: e.toolName },
        response: { status: 'pending_approval' },
      })
    );
    paused.pendingApprovals.set(e.id, e);
    const actor = {
      manager_employee_id: 'manager',
      original_requester_email: 'requester@example.test',
      request_id: 'decision',
    };
    const consumed = paused.consumePendingApproval(e.id, {
      status: 'approved',
      decisionActor: actor,
    });
    assert.deepEqual(consumed.decisionActor, actor);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).metadata.approvalDecisionActor, actor);
    assert.equal(JSON.parse(fs.readFileSync(file)).metadata.approvalStatus, 'approved');
    assert.equal(paused.getPendingApproval(e.id), undefined);
    const missing = { ...entry(), id: 'missing-record', sessionPath: temp };
    paused.pendingApprovals.set(missing.id, missing);
    assert.throws(
      () => paused.consumePendingApproval(missing.id, { status: 'approved', decisionActor: actor }),
      /original approval execution/
    );
    assert.equal(paused.getPendingApproval(missing.id).status, 'pending');
    for (const status of ['completed', 'failed', 'approved', 'rejected', 'unknown']) {
      const stale = { ...entry(), id: 'stale-' + status, sessionPath: temp };
      const staleFile = path.join(temp, 'tool-use', 'timestamp_' + stale.id + '.json');
      fs.writeFileSync(
        staleFile,
        JSON.stringify({
          metadata: { ...stale, approvalStatus: 'pending' },
          request: { toolName: stale.toolName },
          response: { status },
        })
      );
      paused.pendingApprovals.set(stale.id, stale);
      assert.throws(
        () =>
          paused.consumePendingApproval(stale.id, {
            status: 'approved',
            decisionActor: actor,
          }),
        /resolved or has mismatched ownership/
      );
      assert.equal(paused.getPendingApproval(stale.id).status, 'pending');
      assert.equal(
        JSON.parse(fs.readFileSync(staleFile)).metadata.approvalDecisionActor,
        undefined
      );
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
