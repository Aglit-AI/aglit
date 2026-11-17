'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
function fixture(failure) {
  const events = [];
  class TaskService {}
  class EmployeeManagementService {}
  class SystemSettingsService {}
  class ChatHistoryService {}
  class DurableTaskRuntimeStore {
    async fenceUnstartedAdmission(input) {
      events.push(input);
      return failure === 'existing-run' ? null : { ...input, createdAt: 1 };
    }
  }
  class TaskRunEnqueueService {
    async enqueue(input) {
      events.push('enqueue');
      if (failure === 'enqueue') throw Error('enqueue failed');
      return { run: { id: input.runId, state: 'waiting', sessionId: input.sessionId } };
    }
  }
  const tasks = {
    async createTask(input) {
      events.push('create');
      assert.deepEqual(Array.from(input.trigger), []);
      if (failure === 'create') throw Error('metadata failed');
      return { id: 'task' };
    },
    async getTaskForExecution() { events.push('session'); return { chatSessionId: failure === 'session' ? null : 'session' }; },
  };
  const dependencies = { resolve(token) {
    if (token === TaskService) return tasks;
    if (token === EmployeeManagementService) return { getAgent: async () => ({ id: 'employee' }) };
    if (token === SystemSettingsService) return { getSettings: async () => ({ providerSettings: { chatProvider: 'codex' } }) };
    if (token === ChatHistoryService) return {};
    if (token === 'StorageManager') return { userDataPath: '/fixture' };
    throw Error('Unexpected dependency');
  } };
  const mocks = {
    'node:crypto': require('node:crypto'),
    tsyringe: { container: dependencies },
    '../task/task-service': { TaskService },
    '../task/task-run-enqueue-service': { TaskRunEnqueueService },
    '../../runtime/desktop-task-runtime': { DurableTaskRuntimeStore },
    './file-storage-manager': {},
    '../agent/employee-management-service': { EmployeeManagementService },
    '@aglit-ai/runtime-api/node/identity/installed-employee-identity': {
      readInstalledEmployeeIdentity: () => ({ employeeId: 'employee' }), assertInstalledEmployeeOwner() {},
    },
    '../remote/remote-device-identity': { readRemoteDeviceIdentity: async () => ({ fingerprint: 'fingerprint' }) },
    '../../config/app-scheme': { APP_SCHEME: 'fixture' },
    '@aglit-ai/types/root-agent-contexts': { ROOT_EMPLOYEE_ID: 'root' },
    '../remote/notification-session-scope': { resolveLocalAttentionOwner: async () => 'owner@example.invalid' },
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': { getLocalSessionDeviceId: () => 'device' },
    '../chat/chat-history-service': { ChatHistoryService },
    '../chat/chat-orchestrator-service': {},
    '../task/task-run-activity': {},
    '../system-settings-service': { SystemSettingsService },
    '@aglit-ai/types': { normalizeProviderInput: value => value, normalizeProviderReasoningEffort: value => value, PROVIDER_DEFAULT_MODEL_SELECTION: 'default' },
    './device-pipeline-qa-evidence': {},
  };
  const filename = path.resolve(__dirname, '../../api/src/services/core/device-pipeline-agent-adapter.ts');
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
  assert.deepEqual(compiled.diagnostics, []);
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputText, { Error, module, exports: module.exports, require(name) {
    assert.ok(Object.hasOwn(mocks, name), 'Unexpected module: ' + name);
    return mocks[name];
  } }, { filename });
  const input = { instruction: 'test', admissionKey: 'admission', pipelineId: 'pipeline', runId: 'run', commandId: 'qa', sourceCommit: 'a'.repeat(40), configRevision: 'b'.repeat(64), cwd: '/fixture', beforeSubmit() { events.push('submit'); } };
  return { adapter: module.exports.createDevicePipelineAgentAdapter(dependencies), input, events };
}
for (const failure of ['create', 'session']) test(failure + ' failure is positively pre-submission', async () => {
  const f = fixture(failure);
  await assert.rejects(f.adapter.start(f.input), error => error.pipelineAdmissionNotStarted === true);
  assert.ok(!f.events.includes('submit'));
  assert.ok(!f.events.includes('enqueue'));
});
test('enqueue failure retains uncertainty after submission boundary', async () => {
  const f = fixture('enqueue');
  await assert.rejects(f.adapter.start(f.input), error => error.message === 'enqueue failed' && error.pipelineAdmissionNotStarted !== true);
  assert.deepEqual(f.events, ['create', 'session', 'submit', 'enqueue']);
});
test('one deterministic enqueue follows metadata and session preparation', async () => {
  const f = fixture();
  const result = await f.adapter.start(f.input);
  assert.equal(result.runId, 'admission');
  assert.equal(result.sessionId, 'session');
  assert.deepEqual(f.events, ['create', 'session', 'submit', 'enqueue']);
});

test('cancellation fences the exact source and local account without creating a task', async () => {
  const f = fixture();
  const result = await f.adapter.cancelUnstartedAdmission(f.input);
  assert.equal(result.closureConfirmed, true);
  assert.equal(result.status, 'cancelled');
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].runId, f.input.admissionKey);
  assert.deepEqual(JSON.parse(f.events[0].binding), ['pipeline', 'run', 'qa', 'a'.repeat(40), 'b'.repeat(64), 'device', 'employee', 'owner@example.invalid']);
});
test('an existing admitted run cannot receive absent-run closure', async () => {
  const f = fixture('existing-run');
  assert.equal(await f.adapter.cancelUnstartedAdmission(f.input), null);
});
