const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const source = readFileSync(path.join(__dirname, 'task-execution-service.ts'), 'utf8');
function section(first, last) {
  const start = source.indexOf(first);
  const end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
const body = stripTypeScriptTypes(`(class {
  ${section('  private getRecoveredProviderRetry(', '  private async restartRecoveredTaskProvider(')}
  ${section('  private updateDurableRecoveryProjection(', '  private async resolveEmailApprovalReply(')}
  async reconcile(run, providerRestartDispatched) {
    const recoveredProviderPid = null;
    for (let attempt = 0; attempt < 1; attempt++) {
      ${section('        if (!recoveredProviderPid) {\n          if (providerRestartDispatched)', '        const attached =')}
    }
  }
})`);

test('a recovery that did not dispatch cannot keep fencing new due tasks', async () => {
  let now = 100_000;
  const Service = new Function('Date', 'appendTaskSchedulerDebugLog', `return ${body}`)(
    { now: () => now }, () => {},
  );
  const requeued = [];
  const service = Object.assign(new Service(), {
    leaseOwnerId: 'owner',
    recoveryRestartHistory: new Map(),
    recoveryRestartHistoryWindowMs: 360_000,
    recoveryRestartBaseBackoffMs: 60_000,
    recoveryRestartMaxBackoffMs: 120_000,
    dependencyBlockedDurableRunIds: new Set(),
    durableRuntime: { requeueOwnedStartup: async (...args) => requeued.push(args) },
  });
  const run = { id: 'blocked', taskId: 'older-task', sessionId: 'older-chat', state: 'waiting', priority: 'p1' };
  service.updateDurableRecoveryProjection([run]);
  assert.equal(service.durableRecoveryPriorityBarrier, 'p1');
  await service.reconcile(run, false);
  assert.deepEqual(requeued, [[run.id, 'owner']]);
  service.updateDurableRecoveryProjection([run]);
  assert.equal(service.durableRecoveryPriorityBarrier, null);
  assert.ok(service.durableRecoveryTaskIds.has(run.taskId));

  now += 60_000;
  service.updateDurableRecoveryProjection([run]);
  assert.equal(service.durableRecoveryPriorityBarrier, 'p1');
});
