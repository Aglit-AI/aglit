const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function compile(source, bindings = {}) {
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  });
  assert.equal(output.diagnostics.length, 0);
  const exports = {};
  vm.runInNewContext(output.outputText, { exports, Date, ...bindings });
  return exports;
}

const { cancelOrphanedDurableTaskRun } = compile(
  fs.readFileSync(path.join(__dirname, 'orphaned-task-run-cancellation.ts'), 'utf8')
);
const schedulerSource = ts.createSourceFile(
  'scheduler.ts',
  fs.readFileSync(path.join(__dirname, 'task-scheduler-service.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true
);
const scheduler = schedulerSource.statements.find(
  (node) => ts.isClassDeclaration(node) && node.name.text === 'TaskSchedulerService'
);
const method = scheduler.members.find(
  (node) => node.name?.getText(schedulerSource) === 'reconcileOrphanedRunningRunCancellation'
);
const { Subject } = compile(`export class Subject { ${method.getText(schedulerSource)} }`, {
  cancelOrphanedDurableTaskRun,
  appendTaskSchedulerDebugLog() {},
  DEFAULT_TASK_TICK_STALE_TIMEOUT_MS: 1000,
});

function fixture(overrides = {}) {
  const row = {
    id: 'orphan',
    taskId: 'standup',
    sessionId: 'old-foreign-chat',
    state: 'paused',
    ownerId: null,
    leaseExpiresAt: null,
    ...overrides,
  };
  const calls = [];
  const runtime = {
    async get() {
      return row;
    },
    async finish(input) {
      calls.push('durable');
      row.state = input.state;
      row.ownerId = null;
      return { changed: true, run: row };
    },
  };
  const subject = Object.assign(new Subject(), {
    durableRuntime: runtime,
    getTaskSingleFlightKey: () => 'standup',
    hasActiveRun: () => false,
    hasActiveRunForKey: () => false,
    isTaskRunProviderActive: async () => false,
    hasActiveProviderForTask: async () => false,
    getTaskRunProviderSessionIds: () => ['old-foreign-chat'],
    taskService: {
      async listTaskRuns() {
        return [
          {
            id: row.id,
            taskId: 'standup',
            status: 'running',
            startedAt: new Date(Date.now() - 60_000).toISOString(),
          },
        ];
      },
      async recordTaskRun(_id, run) {
        assert.equal(row.state, 'cancelled', 'release queue before projecting cancellation');
        assert.equal(run.status, 'cancelled');
        calls.push('history');
      },
      async updateTask() {
        calls.push('task');
      },
    },
  });
  return { row, calls, runtime, subject };
}

test('orphan cancellation releases the queue before writing cancelled history', async () => {
  const { row, calls, subject } = fixture();
  assert.equal(await subject.reconcileOrphanedRunningRunCancellation({ id: 'standup' }), true);
  assert.equal(row.state, 'cancelled');
  assert.deepEqual(calls, ['durable', 'history', 'task']);
});
test('active provider is preserved without side effects', async () => {
  const { calls, subject } = fixture();
  subject.isTaskRunProviderActive = async () => true;
  assert.equal(await subject.reconcileOrphanedRunningRunCancellation({ id: 'standup' }), false);
  assert.deepEqual(calls, []);
});
for (const overrides of [
  { taskId: 'another-task' },
  { state: 'succeeded' },
  { state: 'failed' },
  { ownerId: 'live-owner', leaseExpiresAt: Date.now() + 60_000 },
]) {
  test(`preserves mismatched, terminal or leased run ${JSON.stringify(overrides)}`, async () => {
    const { calls, subject } = fixture(overrides);
    assert.equal(await subject.reconcileOrphanedRunningRunCancellation({ id: 'standup' }), false);
    assert.deepEqual(calls, []);
  });
}
test('lost durable cancellation never claims a cancelled projection', async () => {
  const { calls, runtime, subject } = fixture();
  runtime.finish = async () => null;
  assert.equal(await subject.reconcileOrphanedRunningRunCancellation({ id: 'standup' }), false);
  assert.deepEqual(calls, []);
});
test('already cancelled durable row is idempotent', async () => {
  const { calls, runtime } = fixture({ state: 'cancelled' });
  assert.equal(await cancelOrphanedDurableTaskRun(runtime, 'standup', 'orphan'), true);
  assert.deepEqual(calls, []);
});
test('legacy history without a durable row remains cancellable', async () => {
  const runtime = { get: async () => null, finish: async () => assert.fail('no queue row') };
  assert.equal(await cancelOrphanedDurableTaskRun(runtime, 'standup', 'legacy'), true);
});

const startMethod = scheduler.members.find(
  (node) => node.name?.getText(schedulerSource) === 'startTaskExecution'
);
const repair = startMethod.body.statements.find(
  (node) => ts.isIfStatement(node) && node.getText(schedulerSource).includes('const priorRun =')
);
const { recover } = compile(
  `export async function recover(task, canonicalReportSessionId,
  initialRun, enqueueRequest) {
  const persistentChat = true; let durableRun = initialRun; let deduplicated = true;
  ${repair.getText(schedulerSource)}
  return { durableRun, deduplicated };
}`,
  { cancelOrphanedDurableTaskRun }
);

for (const [status, live, repaired] of [
  ['cancelled', false, true],
  ['cancelled', true, false],
  ['running', false, false],
]) {
  test(`persistent enqueue repairs only cancelled providerless history (${status}, ${live})`, async () => {
    const { row, runtime, calls } = fixture();
    const canonical = { id: 'new-run', taskId: 'standup', sessionId: 'original-chat' };
    const request = { taskId: 'standup', sessionId: 'original-chat' };
    const context = {
      durableRuntime: runtime,
      taskService: { getTaskRun: async () => ({ id: row.id, status }) },
      isTaskRunProviderActive: async () => live,
      taskRunEnqueue: {
        async enqueue(actual) {
          assert.equal(actual, request);
          assert.equal(row.state, 'cancelled');
          calls.push('enqueue');
          return { run: canonical, deduplicated: false };
        },
      },
    };
    const result = await recover.call(context, { id: 'standup' }, 'original-chat', row, request);
    assert.equal(result.durableRun, repaired ? canonical : row);
    assert.deepEqual(calls, repaired ? ['durable', 'enqueue'] : []);
  });
}
