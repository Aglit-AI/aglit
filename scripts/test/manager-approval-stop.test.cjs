'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { test } = require('node:test');
const vm = require('node:vm');

// Exercise the real method without loading the unrelated application service graph.
const filename = path.resolve(
  __dirname,
  '../../packages/desktop-app/api/src/services/agent/agent-management-service.ts'
);
const source = fs.readFileSync(filename, 'utf8');
const start = source.indexOf('  async approvePendingTool(');
const end = source.indexOf('\n  private reactivateChatTaskAfterApproval(', start);
assert(start >= 0 && end > start, 'Approval method must be available to the behavioral harness');
const compiled = stripTypeScriptTypes(`class Harness {${source.slice(start, end)}\n}\nHarness`);

function fixture({ stopped = false, afterWrite = () => {} } = {}) {
  const state = { stopped, held: false, terminal: stopped ? 'stopped' : null, reactivated: 0 };
  const cleared = [];
  const entry = {
    id: 'approval',
    agentId: 'engineer',
    sessionId: 'task-session',
    status: 'pending',
    toolName: 'p1_file',
    arguments: { action: 'patch' },
    presentation: { resolvedToolId: 'p1_file' },
  };
  const Harness = vm.runInNewContext(compiled, {
    console,
    verboseLog: () => {},
    clearUserCancelledFlag: () => {
      cleared.push('cancelled');
      state.stopped = false;
    },
    clearFinalizedFlag: () => cleared.push('finalized'),
    clearSessionTerminalState: async () => {
      cleared.push('terminal');
      state.terminal = null;
    },
  });
  const service = new Harness();
  service.getToolApprovalService = () => ({
    ensureStorageLoaded: async () => {},
    getPendingApproval: () => entry,
    hasExecutionOwnerPoller: () => true,
    consumePendingApproval: () => ({ ...entry, status: 'approved' }),
  });
  service.isToolExecutionActive = () => false;
  service.logApprovedToolExecutionStart = async () => {
    await Promise.resolve();
    afterWrite(state);
  };
  service.reactivateChatTaskAfterApproval = () => state.reactivated++;
  service.throwIfSessionStopped = () => {
    if (state.stopped) throw new Error('Session stopped');
  };
  service.requireToolsProviderService = () => ({});
  service.getAgent = async () => null;
  service.resolveToolTimeoutMillis = () => 1000;
  service.sseResponseRegistry = new Map();
  const manager = {
    decisionActor: { manager_employee_id: 'manager' },
    validate: () => {},
    beforeDecision: async () => {
      if (state.stopped || state.held || state.terminal)
        throw new Error('User stop or hold must be preserved');
    },
  };
  return {
    state,
    cleared,
    approve: (options = manager) =>
      service.approvePendingTool('engineer', entry.id, undefined, undefined, options),
  };
}

test('manager approval preserves a user Stop arriving during the durable write', async () => {
  const f = fixture({
    afterWrite: state => {
      state.stopped = true;
      state.terminal = 'stopped';
    },
  });
  await assert.rejects(f.approve(), /stop or hold/);
  assert.equal(f.state.stopped, true);
  assert.equal(f.state.terminal, 'stopped');
  assert.equal(f.state.reactivated, 0);
  assert.deepEqual(f.cleared, []);
});

test('manager approval rechecks a task pause arriving during the durable write', async () => {
  const f = fixture({ afterWrite: state => { state.held = true; } });
  await assert.rejects(f.approve(), /stop or hold/);
  assert.equal(f.state.held, true);
  assert.equal(f.state.reactivated, 0);
  assert.deepEqual(f.cleared, []);
});

test('routine manager approval leaves user lifecycle gates untouched', async () => {
  const f = fixture();
  assert.equal((await f.approve()).isError, false);
  assert.equal(f.state.reactivated, 0);
  assert.deepEqual(f.cleared, []);
});

test('explicit human approval retains the existing stopped-session resume behavior', async () => {
  const f = fixture({ stopped: true });
  assert.equal((await f.approve(null)).isError, false);
  assert.equal(f.state.stopped, false);
  assert.equal(f.state.terminal, null);
  assert.equal(f.state.reactivated, 1);
  assert.deepEqual(f.cleared, ['cancelled', 'finalized', 'terminal']);
});
