import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Task } from '@aglit-ai/types';
import type { TaskService } from '../task/task-service';
import type { EmployeeTaskReference } from './employee-task-dispatch';
import {
  ensureCanonicalManagerTask,
  syncCanonicalManagerTaskResult,
} from './canonical-employee-task';
import { validateTaskDefinition } from '../task/task-definition-contract';

function setup() {
  const rows = new Map<string, any>([
    [
      'parent',
      {
        id: 'parent',
        workspaceId: 'workspace',
        sequence: { tool: { config: { agentId: 'manager-agent' } } },
      },
    ],
  ]);
  let nextTicket = 10;
  let allocations = 0;
  const tasks = {
    getTaskForExecution: async (id: string) => rows.get(id) ?? null,
    createTask: async (payload: any, identity: any) => {
      allocations++;
      const row = {
        ...payload,
        id: identity.taskId,
        delegatedExecution: identity.delegatedExecution,
        schemaVersion: 1,
        createdAt: '2026-09-09T00:00:00.000Z',
        updatedAt: '2026-09-09T00:00:00.000Z',
        ticketNumber: identity.ticketNumber ?? nextTicket,
        ticketId: identity.ticketId ?? `AGLE-${nextTicket}`,
      };
      nextTicket++;
      const admission = validateTaskDefinition(row, { persisted: true });
      assert.equal(admission.accepted, true, JSON.stringify(admission));
      rows.set(row.id, row);
      return row;
    },
    linkDelegatedTaskExecution: async (id: string, execution: any) => {
      const row = {
        ...rows.get(id),
        delegatedExecution: { ...rows.get(id).delegatedExecution, ...execution },
      };
      rows.set(id, row);
      return row;
    },
    updateTask: async (id: string, update: any) => {
      const row = { ...rows.get(id), ...update };
      rows.set(id, row);
      return row;
    },
  } as unknown as TaskService;
  const reference: EmployeeTaskReference = {
    parentTaskId: 'parent',
    employeeDisplayName: 'Brian',
    updatedAt: '2026-09-09',
    delegation: {
      version: 1,
      managerEmployeeId: 'manager',
      employeeId: 'employee',
      sourceDeviceId: 'manager-device',
      targetDeviceId: 'employee-device',
      workspaceId: 'workspace',
      agentId: 'employee-agent',
      originSessionId: 'manager-session',
      employeeTaskId: 'et-child',
      requestId: 'request',
    },
  };
  return { tasks, rows, reference, allocated: () => allocations };
}

test('concurrent retries allocate one manager ticket and retain canonical ID', async () => {
  const s = setup();
  const second = structuredClone(s.reference);
  const [a, b] = await Promise.all([
    ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent', { name: 'Fix task routing' }),
    ensureCanonicalManagerTask(s.tasks, second, 'manager-agent', { name: 'Fix task routing' }),
  ]);
  assert.equal(s.allocated(), 1);
  assert.equal(a.id, 'et-child');
  assert.equal(a.ticketId, b.ticketId);
  assert.equal(s.reference.delegation.canonicalTicketId, 'AGLE-10');
  assert.equal(second.delegation.canonicalTicketId, 'AGLE-10');
  assert.equal(a.parentTaskId, 'parent');
  assert.equal(a.delegatedExecution!.employeeDeviceId, 'employee-device');
});

test('canonical task retains the signed original requester separately from the employee', async () => {
  const s = setup();
  s.reference.delegation.requestedByEmail = 'requester@example.com';
  const task = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  assert.equal(task.requestedByEmail, 'requester@example.com');
  assert.equal(task.delegatedExecution?.managerAgentId, 'manager-agent');
  assert.equal(task.delegatedExecution?.employeeAgentId, 'employee-agent');
});

test('Project reassignment keeps manager execution identity and run provenance', async () => {
  const scope = setup();
  delete scope.reference.parentTaskId;
  scope.rows.set('project', {
    id: 'project',
    kind: 'project',
    workspaceId: 'workspace',
    sequence: { tool: { config: { agentId: 'manager-agent' } } },
  });
  const original = await ensureCanonicalManagerTask(scope.tasks, scope.reference, 'manager-agent');
  scope.rows.set(original.id, {
    ...original,
    status: 'paused',
    chatSessionId: 'manager-chat',
    lastRunAt: '2026-09-10T00:00:00.000Z',
    latestRunStatus: 'succeeded',
    latestRunChatSessionId: 'original-session',
    delegatedExecution: {
      ...original.delegatedExecution,
      runId: 'original-run',
      sessionId: 'original-session',
    },
  });
  await scope.tasks.updateTask(original.id, { parentTaskId: 'project' });
  scope.reference.projectTaskId = 'project';
  scope.reference.latestResult = {
    success: true,
    action: 'update',
    task: {
      id: original.id,
      workspaceId: 'workspace',
      parentTaskId: 'project',
      status: 'paused',
      delegatedExecution: { role: 'employee' },
    },
  };
  const task = await syncCanonicalManagerTaskResult(scope.tasks, scope.reference, 'manager-agent');
  assert.equal(task.parentTaskId, 'project');
  assert.equal(task.status, 'paused');
  assert.equal(task.chatSessionId, 'manager-chat');
  assert.equal(task.lastRunAt, '2026-09-10T00:00:00.000Z');
  assert.equal(task.latestRunStatus, 'succeeded');
  assert.equal(task.latestRunChatSessionId, 'original-session');
  assert.equal(task.delegatedExecution?.role, 'manager');
  assert.equal(task.delegatedExecution?.runId, 'original-run');
  assert.equal(task.delegatedExecution?.sessionId, 'original-session');
  assert.deepEqual(task.sequence, original.sequence);
});

test('historical handoff reads preserve the current authorized Project association', async () => {
  const s = setup();
  const original = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  s.rows.set('project', {
    id: 'project', kind: 'project', workspaceId: 'workspace',
    sequence: { tool: { config: { agentId: 'manager-agent' } } },
  });
  await s.tasks.updateTask(original.id, { parentTaskId: 'project', status: 'completed' });
  // The dispatch receipt still names the original parent, which may since have been retired.
  s.rows.delete('parent');
  const task = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  assert.equal(task.parentTaskId, 'project');
  assert.equal(task.status, 'completed');
  assert.deepEqual(task.delegatedExecution, original.delegatedExecution);
  assert.equal(s.reference.parentTaskId, 'parent');
  assert.equal(s.allocated(), 1);
});

test('a changed Project cannot bypass manager or workspace ownership', async () => {
  for (const [workspaceId, agentId] of [['other', 'manager-agent'], ['workspace', 'other-agent']]) {
    const s = setup();
    const original = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
    s.rows.set('project', {
      id: 'project', kind: 'project', workspaceId,
      sequence: { tool: { config: { agentId } } },
    });
    await s.tasks.updateTask(original.id, { parentTaskId: 'project', status: 'paused' });
    await assert.rejects(
      ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent'), /does not belong/
    );
    assert.equal(s.rows.get(original.id).status, 'paused');
    assert.deepEqual(s.rows.get(original.id).delegatedExecution, original.delegatedExecution);
    assert.equal(s.allocated(), 1);
  }
});

test('completed manager receipt preserves actual run metadata on historical employee update', async () => {
  const scope = setup();
  const original = await ensureCanonicalManagerTask(scope.tasks, scope.reference, 'manager-agent');
  scope.rows.set(original.id, {
    ...original,
    status: 'completed',
    lastRunAt: '2026-09-10T00:00:00.000Z',
    latestRunStatus: 'succeeded',
    latestRunChatSessionId: 'original-session',
    latestRunSummary: 'Reviewed original run',
    delegatedExecution: {
      ...original.delegatedExecution,
      runId: 'original-run',
      sessionId: 'original-session',
    },
  });
  scope.reference.latestResult = {
    success: true,
    action: 'update',
    task: { id: original.id, workspaceId: 'workspace', status: 'active' },
  };
  const task = await syncCanonicalManagerTaskResult(scope.tasks, scope.reference, 'manager-agent');
  assert.equal(task.status, 'completed');
  assert.equal(task.lastRunAt, '2026-09-10T00:00:00.000Z');
  assert.equal(task.latestRunStatus, 'succeeded');
  assert.equal(task.latestRunChatSessionId, 'original-session');
  assert.equal(task.latestRunSummary, 'Reviewed original run');
  assert.equal(task.delegatedExecution?.runId, 'original-run');
  assert.equal(task.delegatedExecution?.sessionId, 'original-session');
});

test('manager inbox delegation allocates a top-level employee task without a manager task', async () => {
  const s = setup();
  delete s.reference.parentTaskId;
  s.rows.delete('parent');
  const task = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent', {
    name: 'Verify inbox delegation',
  });
  assert.equal(task.id, 'et-child');
  assert.equal(task.parentTaskId, undefined);
  assert.equal(task.delegatedExecution?.originSessionId, 'manager-session');
});

test('manager adopts the ticket allocated by the employee task', async () => {
  const s = setup();
  delete s.reference.parentTaskId;
  s.reference.delegation.canonicalTicketId = 'AGLE-77';
  s.reference.delegation.canonicalTicketNumber = 77;
  const task = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent', {
    name: 'Adopt employee task',
  });
  assert.equal(task.ticketId, 'AGLE-77');
  assert.equal(task.ticketNumber, 77);
});

test('legacy completed receipt links without restarting or recreating worker state', async () => {
  const s = setup();
  s.reference.latestResult = {
    runId: 'original-run',
    sessionId: 'original-session',
    task: {
      id: 'et-child',
      workspaceId: 'workspace',
      name: 'Completed work',
      status: 'completed',
      ticketId: 'AGLE-1',
    },
  };
  const task = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  assert.equal(task.status, 'active');
  assert.equal(task.ticketId, 'AGLE-10');
  assert.equal(task.delegatedExecution!.runId, 'original-run');
  assert.equal(task.delegatedExecution!.sessionId, 'original-session');
  assert.equal((s.reference.latestResult.task as Task).ticketId, 'AGLE-1');
  assert.equal((s.reference.latestResult.task as Task).status, 'completed');
  await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  assert.equal(s.allocated(), 1);
});

test('same ID on unrelated manager record is rejected without replacement', async () => {
  const s = setup();
  s.rows.set('et-child', { id: 'et-child', workspaceId: 'other', status: 'completed' });
  await assert.rejects(
    ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent'),
    /collides/
  );
  assert.equal(s.rows.get('et-child').status, 'completed');
  assert.equal(s.allocated(), 0);
});

test('employee run scope stays explicit and reported completion does not finalize manager task', async () => {
  const s = setup();
  s.reference.latestResult = {
    status: 'started',
    runId: 'employee-run',
    chatSessionId: 'employee-session',
  };
  const task = await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent');
  assert.equal(task.status, 'active');
  assert.equal(task.delegatedExecution!.runId, 'employee-run');
  assert.equal(task.delegatedExecution!.sessionId, 'employee-session');
  s.reference.latestResult = { status: 'completed', message: 'Employee says finished' };
  assert.equal(
    (await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent')).status,
    'active'
  );
});

test('successful current employee execution permits manager review without completing the manager task', async () => {
  const s = setup();
  s.reference.latestResult = {
    action: 'run',
    status: 'started',
    runId: 'current-run',
    sessionId: 'current-session',
  };
  await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent');
  for (const [runId, status, expected] of [
    ['old-run', 'succeeded', 'progress'],
    ['current-run', 'running', 'progress'],
    ['current-run', 'succeeded', 'completed'],
    ['current-run', 'running', 'progress'],
    ['current-run', 'succeeded', 'completed'],
  ]) {
    s.reference.latestResult = {
      action: 'get_run',
      run: {
        taskId: 'et-child',
        id: runId,
        chatSessionId: `${runId === 'old-run' ? 'old' : 'current'}-session`,
        status,
      },
    };
    const task = await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent');
    assert.equal(task.delegatedExecution?.runId, 'current-run');
    assert.equal(task.delegatedExecution?.reportedStatus, expected);
    assert.equal(task.status, 'active');
  }
  s.reference.latestResult = {
    action: 'run',
    status: 'started',
    runId: 'next-run',
    sessionId: 'next-session',
  };
  const next = await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent');
  assert.equal(next.delegatedExecution?.reportedStatus, 'progress');
});

test('live get_run envelope retains matching employee run and rejects a foreign task run', async () => {
  const s = setup();
  s.reference.latestResult = {
    run: {
      success: true,
      taskId: 'et-child',
      run: { id: 'existing-run', taskId: 'et-child', chatSessionId: 'existing-session' },
    },
  };
  const task = await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent');
  assert.equal(task.delegatedExecution!.runId, 'existing-run');
  assert.equal(task.delegatedExecution!.sessionId, 'existing-session');
  s.reference.latestResult = {
    run: {
      success: true,
      taskId: 'other-task',
      run: { id: 'foreign-run', taskId: 'other-task', chatSessionId: 'foreign-session' },
    },
  };
  const retained = await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent');
  assert.equal(retained.delegatedExecution!.runId, 'existing-run');
  assert.equal(retained.delegatedExecution!.sessionId, 'existing-session');
});

test('continuation receipts retain exact execution identity and await manager completion review', async () => {
  const s = setup();
  s.reference.lastKnownStatus = { status: 'active', observedAt: '2026-09-09T00:00:00Z' };
  s.reference.latestResult = {
    execution: { taskId: 'et-child', runId: 'continued-run', sessionId: 'continued-session' },
  };
  let task = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  assert.equal(task.status, 'active');
  assert.equal(task.delegatedExecution!.runId, 'continued-run');
  assert.equal(task.delegatedExecution!.sessionId, 'continued-session');
  s.reference.latestResult = {
    task: { id: 'et-child', workspaceId: 'workspace', status: 'completed' },
  };
  task = await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent');
  assert.equal(task.status, 'active');
  await s.tasks.updateTask(task.id, { status: 'completed' });
  s.reference.latestResult = {
    task: { id: 'et-child', workspaceId: 'workspace', status: 'active' },
  };
  assert.equal(
    (await syncCanonicalManagerTaskResult(s.tasks, s.reference, 'manager-agent')).status,
    'completed'
  );
});

test('persisted ticket migration refreshes the receipt without replacing the delegated task or run', async () => {
  const s = setup();
  s.reference.latestResult = { runId: 'original-run', sessionId: 'original-session' };
  const original = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  s.rows.set(original.id, {
    ...original,
    ticketId: 'AGLI-6',
    ticketNumber: 6,
    previousTicketIds: [original.ticketId],
  });
  const migrated = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  assert.equal(migrated.id, original.id);
  assert.equal(migrated.delegatedExecution?.runId, 'original-run');
  assert.equal(s.reference.delegation.canonicalTicketId, 'AGLI-6');
  assert.equal(s.reference.delegation.canonicalTicketNumber, 6);
  assert.equal(s.allocated(), 1);
});

test('a changed label without a persisted alias still rejects the receipt', async () => {
  const s = setup();
  const original = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
  s.rows.set(original.id, { ...original, ticketId: 'AGLI-6', ticketNumber: 6 });
  await assert.rejects(
    ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent'),
    /does not match/
  );
  assert.equal(s.reference.delegation.canonicalTicketId, original.ticketId);
});

test('a migrated ticket never permits rebinding an unrelated employee or source session', async () => {
  for (const field of [
    'employeeDeviceId',
    'employeeAgentId',
    'originSessionId',
    'managerAgentId',
  ]) {
    const s = setup();
    const original = await ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent');
    s.rows.set(original.id, {
      ...original,
      ticketId: 'AGLI-6',
      ticketNumber: 6,
      previousTicketIds: [original.ticketId],
      delegatedExecution: { ...original.delegatedExecution, [field]: 'unrelated' },
    });
    await assert.rejects(
      ensureCanonicalManagerTask(s.tasks, s.reference, 'manager-agent'),
      /collides/
    );
    assert.equal(s.rows.get(original.id).delegatedExecution[field], 'unrelated');
  }
});
