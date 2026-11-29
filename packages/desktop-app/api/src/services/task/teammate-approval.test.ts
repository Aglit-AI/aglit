// Regression test for EFTO-421: a teammate agent (a manager on device A) must be able to
// approve or reject another employee's pending tool approvals on device B in the same
// owner account, including high-risk terminal calls, while self-approval, native
// questions, held sessions and saved-credential fills stay with the user.
// Run: node --import tsx --test packages/desktop-app/api/src/services/task/teammate-approval.test.ts
// CommonJS form because packages/desktop-app is "type": "commonjs".
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { executeTaskApprovalAction, managerApprovalDenial } = require('./task-approval-oversight.ts');
const {
  parseTeammateApprovalClaim,
  readTeammateApprovalAuthority,
  teammateApprovalDelegation,
} = require('./teammate-approval-authority.ts');

const DEVICE_A = 'device-a';
const DEVICE_B = 'device-b';
const MANAGER = 'agent-manager-a';
const EMPLOYEE_B = 'agent-employee-b';
const SESSION_B = 'session-b';
const TASK_B = 'task-b';
const OWNER = 'owner@example.com';

const authority = {
  sourceDeviceId: DEVICE_A,
  managerEmployeeId: MANAGER,
  originSessionId: 'manager-session',
  accountEmail: OWNER,
};

const pendingEntry = (over: Record<string, unknown> = {}) => ({
  id: 'exec-1',
  employeeId: EMPLOYEE_B,
  toolName: 'p1_terminal',
  presentation: { resolvedToolId: 'p1_terminal', displayName: 'Terminal' },
  arguments: { action: 'type', text: 'git commit -m fix', x_aglit_ai_tool_reason: 'Committing' },
  sessionId: SESSION_B,
  requestedAt: '2026-11-29T22:57:00.000Z',
  status: 'pending',
  riskScore: 90,
  ...over,
});

function harness(opts: { entry?: Record<string, unknown>; teammate?: typeof authority | null;
  held?: boolean; taskStatus?: string } = {}) {
  const task = { id: TASK_B, status: opts.taskStatus ?? 'active', ticketId: 'EFTO-414' };
  const teammate = opts.teammate === undefined ? authority : opts.teammate;
  const entry = pendingEntry(opts.entry);
  const decisions: { kind: string; actor: Record<string, unknown>; reason?: string }[] = [];
  const deps = {
    authorize: async (taskId: string) => {
      assert.equal(taskId, TASK_B);
      return {
        task,
        employeeId: EMPLOYEE_B,
        deviceId: DEVICE_B,
        ...(teammate
          ? { delegation: teammateApprovalDelegation(teammate, task, EMPLOYEE_B, DEVICE_B, 'request-1') }
          : {}),
      };
    },
    sessions: async () => [{ id: SESSION_B, held: opts.held === true }],
    pending: async () => [entry],
    approve: async (e: unknown, actor: Record<string, unknown>, validate: (e: unknown) => void) => {
      validate(e);
      decisions.push({ kind: 'approve', actor });
    },
    reject: async (e: unknown, reason: string, actor: Record<string, unknown>, validate: (e: unknown) => void) => {
      validate(e);
      decisions.push({ kind: 'reject', actor, reason });
    },
  };
  return { deps, decisions, entry, task };
}

const approveArgs = { action: 'approve_pending_tool', task_id: TASK_B, session_id: SESSION_B,
  tool_execution_id: 'exec-1' };

test('a manager on device A approves a high-risk p1_terminal approval of employee B on device B', async () => {
  const { deps, decisions } = harness();
  const listed = await executeTaskApprovalAction(
    { action: 'list_pending_approvals', task_id: TASK_B }, deps);
  assert.equal(listed.approvals.length, 1);
  assert.equal(listed.approvals[0].tool_name, 'p1_terminal');
  assert.equal(listed.approvals[0].risk_score, 90);
  assert.equal(listed.approvals[0].can_approve, true);
  assert.equal(listed.approvals[0].denial_reason, '');

  const result = await executeTaskApprovalAction(approveArgs, deps);
  assert.equal(result.status, 'approved');
  assert.equal(decisions.length, 1);
  const actor = decisions[0].actor;
  // The deciding agent and the original requester are recorded on the approval.
  assert.equal(actor.manager_employee_id, MANAGER);
  assert.equal(actor.source_device_id, DEVICE_A);
  assert.equal(actor.origin_session_id, 'manager-session');
  assert.equal(actor.original_requester_email, OWNER);
  assert.equal(actor.target_device_id, DEVICE_B);
  assert.equal(actor.target_employee_id, EMPLOYEE_B);
  assert.equal(actor.target_session_id, SESSION_B);
  assert.equal(actor.task_id, TASK_B);
  assert.equal(result.decision_actor.manager_employee_id, MANAGER);
});

test('a teammate can also reject, and browser calls are not restricted', async () => {
  const { deps, decisions } = harness({ entry: { toolName: 'p1_browser_use',
    presentation: { resolvedToolId: 'p1_browser_use', displayName: 'Browser' },
    arguments: { action: 'execute', code: 'await tab.click()' }, riskScore: 60 } });
  const result = await executeTaskApprovalAction(
    { ...approveArgs, action: 'reject_pending_tool', reason: 'Wrong tab' }, deps);
  assert.equal(result.status, 'rejected');
  assert.equal(decisions[0].reason, 'Wrong tab');
});

test('the saved task requester is recorded as the original requester when present', () => {
  const delegation = teammateApprovalDelegation(authority,
    { id: TASK_B, requestedByEmail: 'requester@example.com' }, EMPLOYEE_B, DEVICE_B, 'request-1');
  assert.equal(delegation.requestedByEmail, 'requester@example.com');
});

test('self-approval is refused', async () => {
  // The owning agent itself (no verified teammate) can list but not decide.
  const own = harness({ teammate: null });
  const listed = await executeTaskApprovalAction({ action: 'list_pending_approvals', task_id: TASK_B }, own.deps);
  assert.equal(listed.approvals[0].can_approve, false);
  await assert.rejects(executeTaskApprovalAction(approveArgs, own.deps), /own pending approvals/);
  assert.equal(own.decisions.length, 0);

  // A teammate claim naming the same agent as the task owner is refused too.
  const same = harness({ teammate: { ...authority, managerEmployeeId: EMPLOYEE_B } });
  await assert.rejects(executeTaskApprovalAction(approveArgs, same.deps), /cannot resolve their own approvals/);
  assert.equal(same.decisions.length, 0);

  // And a request signed by this same computer.
  const local = harness({ teammate: { ...authority, sourceDeviceId: DEVICE_B } });
  await assert.rejects(executeTaskApprovalAction(approveArgs, local.deps), /cannot resolve their own approvals/);
});

test('a native question for the user (pausedType manual) is refused', async () => {
  const { deps, decisions, entry, task } = harness({ entry: { pausedType: 'manual' } });
  const result = await executeTaskApprovalAction(approveArgs, deps);
  assert.notEqual(result.status, 'approved');
  assert.equal(decisions.length, 0);
  const scope = { task, employeeId: EMPLOYEE_B, deviceId: DEVICE_B,
    delegation: teammateApprovalDelegation(authority, task, EMPLOYEE_B, DEVICE_B, 'request-1') };
  assert.equal(managerApprovalDenial(scope, { id: SESSION_B, held: false }, entry),
    'User input requires the original user.');
});

test('a saved-credential fill is refused', async () => {
  const { deps, decisions } = harness({ entry: { toolName: 'p1_browser_use',
    presentation: { resolvedToolId: 'p1_browser_use', displayName: 'Browser' },
    arguments: { action: 'fill_saved_password', credential_id: '6f1c2b0e-0000-4000-8000-000000000000' } } });
  const listed = await executeTaskApprovalAction({ action: 'list_pending_approvals', task_id: TASK_B }, deps);
  assert.equal(listed.approvals[0].can_approve, false);
  await assert.rejects(executeTaskApprovalAction(approveArgs, deps), /approved by a person/);
  assert.equal(decisions.length, 0);
});

test('native user input stays person-only even without a manual pause marker', async () => {
  const { deps, decisions, entry, task } = harness({ entry: { userInputRequest: { questions: [] } } });
  const scope = { task, employeeId: EMPLOYEE_B, deviceId: DEVICE_B,
    delegation: teammateApprovalDelegation(authority, task, EMPLOYEE_B, DEVICE_B, 'request-1') };
  assert.equal(managerApprovalDenial(scope, { id: SESSION_B, held: false }, entry),
    'User input requires the original user.');
  const listed = await executeTaskApprovalAction({ action: 'list_pending_approvals', task_id: TASK_B }, deps);
  assert.deepEqual(listed.approvals, []);
  const rejected = await executeTaskApprovalAction({ ...approveArgs, action: 'reject_pending_tool' }, deps);
  assert.notEqual(rejected.status, 'rejected');
  assert.equal(decisions.length, 0);
});

test('held or stopped work stays with the user', async () => {
  const held = harness({ held: true });
  await assert.rejects(executeTaskApprovalAction(approveArgs, held.deps), /held or stopped/);
  const paused = harness({ taskStatus: 'paused' });
  await assert.rejects(executeTaskApprovalAction(approveArgs, paused.deps), /held or stopped/);
  assert.equal(held.decisions.length + paused.decisions.length, 0);
});

test('the signed claim is only accepted on a sessionless p1_task approval action', () => {
  const meta = { privateEmployeeTaskApproval: { employeeId: MANAGER, sessionId: 'manager-session' } };
  const args = { action: 'approve_pending_tool' };
  assert.deepEqual(parseTeammateApprovalClaim(meta, 'p1_task', args, false),
    { employeeId: MANAGER, sessionId: 'manager-session' });
  assert.equal(parseTeammateApprovalClaim({}, 'p1_task', args, false), null);
  assert.equal(parseTeammateApprovalClaim(meta, 'p1_terminal', args, false), 'invalid');
  assert.equal(parseTeammateApprovalClaim(meta, 'p1_task', { action: 'update' }, false), 'invalid');
  assert.equal(parseTeammateApprovalClaim(meta, 'p1_task', args, true), 'invalid');
  assert.equal(parseTeammateApprovalClaim({ privateEmployeeTaskApproval:
    { employeeId: MANAGER, sessionId: 'manager-session', sourceDeviceId: DEVICE_A } }, 'p1_task', args, false), 'invalid');
  assert.equal(parseTeammateApprovalClaim({ privateEmployeeTaskApproval:
    { employeeId: 'bad id', sessionId: 'x' } }, 'p1_task', args, false), 'invalid');
});

test('verified authority must be complete', () => {
  assert.deepEqual(readTeammateApprovalAuthority(authority), authority);
  assert.equal(readTeammateApprovalAuthority({ ...authority, sourceDeviceId: undefined }), undefined);
  assert.equal(readTeammateApprovalAuthority({ ...authority, accountEmail: 'nope' }), undefined);
  assert.equal(readTeammateApprovalAuthority(undefined), undefined);
});
