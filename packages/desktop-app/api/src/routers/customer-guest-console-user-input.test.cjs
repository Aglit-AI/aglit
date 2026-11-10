const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { validateCodexUserInputResponse } = require('@aglit-ai/runtime-api/provider/codex-adapter');

function originalHandler(overrides = {}) {
  const file = path.join(__dirname, 'customer-guest-console-router.ts');
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'answerSourceOperatorQuestion');
  const code = ts.transpileModule(fn.getText() + '\nmodule.exports = answerSourceOperatorQuestion;', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const request = { threadId: 'native-thread', turnId: 'native-turn', itemId: 'native-item', isBlocking: false,
    questions: [{ id: 'choice', header: 'Choice', question: 'Choose' }] };
  const entry = { id: 'original', employeeId: 'agent', sessionId: 'chat', requestedAt: 'original-time', status: 'pending', userInputRequest: request };
  const state = { sdk: true, token: true, operator: true, owner: true, stopped: false,
    pending: entry, delivered: 0, taskReads: 0, ...overrides };
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  const req = { headers: {}, params: { toolExecutionId: 'original' }, socket: { remoteAddress: '127.0.0.1' },
    body: { employeeId: 'agent', targetSessionId: 'chat', userInputAnswers: { choice: { answers: ['First'] } } } };
  const storage = { userDataPath: 'original-private-profile' };
  const paused = { ensureStorageLoaded: async () => {}, getPendingApproval: () => state.pending,
    hasExecutionOwner: () => state.owner };
  const management = { async approvePendingTool(employeeId, id, manual, options, guard, answers) {
    if (state.rotateToken) state.token = false;
    if (state.rotateEntry) state.pending = { ...entry };
    await options.beforeDecision(entry); await guard();
    validateCodexUserInputResponse(request, { answers });
    state.delivered++; state.answers = answers; state.pending = undefined;
    return { isError: false };
  }, async rejectPendingTool(_agent, _id, _reason, options) { await options.decisionGuard(); state.delivered++; state.pending = undefined; } };
  class TaskService {}
  const context = { module: { exports: {} },
    isAuthenticatedLocalSdkRequest: () => state.sdk,
    hasValidLocalSdkHttpAuthorization: () => state.token,
    isSourceDevelopmentSdkOperator: () => state.operator,
    container: { resolve(token) {
      if (token === 'StorageManager') return storage;
      if (token === 'PausedToolService') return paused;
      if (token === 'EmployeeManagementService') return management;
      if (token === TaskService) return { getTask: async () => { state.taskReads++; return { status: state.taskStatus || 'active' }; } };
      throw Error('Unexpected service or global task catalogue');
    } }, TaskService,
    wasSessionUserCancelled: () => state.stopped,
    readSessionTerminalReason: () => state.terminal ? 'stopped' : null,
    readSessionConfig: () => state.taskId ? { taskId: state.taskId } : {},
    resolveSessionPath: () => 'original-private-profile/agent/chat',
  };
  vm.runInNewContext(code, context);
  return { state, req, response, run: () => context.module.exports(req, response, 'approve') };
}

test('source question adapter admits only the existing authenticated operator', async () => {
  for (const overrides of [{ sdk: false }, { token: false }, { operator: false }]) {
    const h = originalHandler(overrides);
    h.req.headers['x-claimed-source-operator'] = 'true';
    assert.equal(await h.run(), false);
    assert.equal(h.state.delivered, 0);
  }
});

test('source question adapter rejects foreign, stale, stopped and non-question requests', async () => {
  const cases = [h => { h.req.body.employeeId = 'foreign'; }, h => { h.req.body.targetSessionId = 'foreign'; },
    h => { h.state.owner = false; }, h => { h.state.stopped = true; }, h => { h.state.terminal = true; },
    h => { h.req.body.unexpected = true; }, h => { h.state.pending = { ...h.state.pending, userInputRequest: undefined }; },
    h => { h.state.rotateToken = true; }, h => { h.state.rotateEntry = true; },
    h => { h.state.taskId = 'linked'; h.state.taskStatus = 'paused'; }];
  for (const change of cases) {
    const h = originalHandler(); change(h);
    assert.equal(await h.run(), true);
    assert.equal(h.response.statusCode, 403);
    assert.equal(h.state.delivered, 0);
  }
});

test('source question answers resolve once, never require a task catalogue or echo answers', async () => {
  const h = originalHandler();
  assert.equal(await h.run(), true);
  assert.equal(h.response.statusCode, 200);
  assert.equal(h.state.delivered, 1);
  assert.equal(h.state.taskReads, 0);
  assert.equal(h.state.answers.choice.answers[0], 'First');
  assert.equal(JSON.stringify(h.response.body), '{"success":true}');
  assert.equal(await h.run(), true);
  assert.equal(h.response.statusCode, 403);
  assert.equal(h.state.delivered, 1);
});

function continuationApproval(overrides = {}) {
  const file = path.join(__dirname, 'customer-guest-console-router.ts');
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createCustomerGuestConsoleRouter');
  const code = ts.transpileModule(fn.getText(), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const { createSessionLifecycleService } = require('../../../../runtime-api/provider/session-lifecycle.cjs');
  const state = { terminalReason: 'completed', terminalAt: 100, live: true, stopped: false,
    biometric: true, decisionCount: 0, taskStatus: 'active', ...overrides };
  const entry = { id: 'approval', employeeId: 'employee', sessionId: 'chat', status: 'pending',
    toolName: 'p1_chat', requestedAt: new Date(200).toISOString(),
    arguments: { action: 'send_message', employee_id: 'employee', session_id: 'chat' }, ...state.entry };
  const lifecycle = createSessionLifecycleService({ configPaths: () => ['chat-config'], read: () => state });
  const routes = new Map();
  const req = { params: { toolExecutionId: 'approval' }, body: { employeeId: 'employee', targetSessionId: 'chat' } };
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
  class PausedToolService {}
  class FileStorageManager {}
  class SystemSettingsService {}
  class TaskService {}
  class EmployeeManagementService {}
  const services = new Map([
    [PausedToolService, { ensureStorageLoaded: async () => {}, rehydratePendingApprovalsForSession: async () => {},
      getPendingApproval: () => entry, hasExecutionOwner: () => state.live }],
    [FileStorageManager, {}], [SystemSettingsService, {}],
    [TaskService, { getTask: async () => ({ status: state.taskStatus }) }],
    [EmployeeManagementService, { async approvePendingTool(_employee, _id, _manual, options, guard) {
      await options.beforeDecision(entry);
      await guard();
      state.decisionCount++;
      return { isError: false };
    } }],
  ]);
  const principal = { employeeId: 'employee', deviceId: 'device', assertCurrent: async () => {},
    canReadSession: () => !state.foreign, canReadTask: () => true };
  const context = { exports: {}, console: { warn() {} },
    Router: () => ({ post: (route, handler) => routes.set(route, handler), get() {} }),
    customerGuestConsoleReceipt: () => principal, container: { resolve: token => services.get(token) },
    PausedToolService, FileStorageManager, SystemSettingsService, TaskService, EmployeeManagementService,
    wasSessionUserCancelled: () => state.stopped, readSessionTerminalReason: lifecycle.readSessionTerminalReason,
    resolveSessionPath: () => 'chat', readSessionConfig: () => state.taskId ? { taskId: state.taskId } : {},
    requireBiometricToolApproval: async () => ({ success: state.biometric }),
  };
  vm.runInNewContext(code, context);
  context.exports.createCustomerGuestConsoleRouter();
  return { res, state, run: () => routes.get('/tools/approval/:toolExecutionId/approve')(req, res, () => {}) };
}

test('local owner can approve a live follow-up created after the previous turn completed', async () => {
  const h = continuationApproval();
  await h.run();
  assert.equal(h.res.statusCode, 200);
  assert.equal(h.res.body.success, true);
  assert.equal(h.state.decisionCount, 1);
});

test('completed chat exception cannot resume stopped, old, disconnected or unrelated actions', async () => {
  for (const overrides of [
    { terminalReason: 'stopped' }, { terminalReason: 'cancelled' }, { stopped: true },
    { terminalAt: 250 }, { live: false }, { foreign: true }, { biometric: false },
    { taskId: 'held-task', taskStatus: 'paused' }, { entry: { toolName: 'p1_terminal' } },
    { entry: { arguments: { action: 'send_message', employee_id: 'employee', session_id: 'another-chat' } } },
    { entry: { arguments: { action: 'get', employee_id: 'employee', session_id: 'chat' } } },
  ]) {
    const h = continuationApproval(overrides);
    await h.run();
    assert.equal(h.res.statusCode, 403, JSON.stringify(overrides));
    assert.equal(h.state.decisionCount, 0, JSON.stringify(overrides));
  }
});
