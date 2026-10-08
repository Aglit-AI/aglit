import type { Task, CreateTaskRequest } from '@aglit-ai/types';
import type { EmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { TaskService } from '../task/task-service';
import type { EmployeeTaskReference } from './employee-task-dispatch';
import type { FileStorageManager } from '../core/file-storage-manager';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export function delegatedTaskExecution(
  scope: EmployeeTaskDelegation,
  managerAgentId: string,
  role: 'manager' | 'employee'
): NonNullable<Task['delegatedExecution']> {
  return {
    role,
    managerEmployeeId: scope.managerEmployeeId,
    managerDeviceId: scope.sourceDeviceId,
    managerAgentId,
    employeeId: scope.employeeId,
    employeeDeviceId: scope.targetDeviceId,
    employeeAgentId: scope.agentId,
    taskId: scope.employeeTaskId,
    originSessionId: scope.originSessionId,
  };
}

/** Ticket labels may migrate; only persisted aliases on this verified task admit old receipts. */
function assertCanonicalTicketReceipt(task: Task, scope: EmployeeTaskDelegation): void {
  if (!task.ticketId || !task.ticketNumber)
    throw new Error('Canonical manager ticket was not persisted');
  if (!scope.canonicalTicketId) return;
  if (
    scope.canonicalTicketId === task.ticketId &&
    scope.canonicalTicketNumber === task.ticketNumber
  )
    return;
  const aliases = (task as Task & { previousTicketIds?: unknown }).previousTicketIds;
  const previousNumber = /-(\d+)$/.exec(scope.canonicalTicketId)?.[1];
  if (
    Array.isArray(aliases) &&
    aliases.includes(scope.canonicalTicketId) &&
    previousNumber &&
    Number(previousNumber) === scope.canonicalTicketNumber
  )
    return;
  throw new Error('Persisted canonical manager ticket does not match its receipt');
}

const allocations = new Map<string, Promise<Task>>();

function employeeOutcomeRunScope(
  taskId: string,
  outcome: Record<string, unknown>
): {
  runId?: string;
  sessionId?: string;
} {
  const execution =
    outcome.execution && typeof outcome.execution === 'object'
      ? (outcome.execution as Record<string, unknown>)
      : {};
  const runEnvelope =
    outcome.run && typeof outcome.run === 'object' ? (outcome.run as Record<string, unknown>) : {};
  // get_run preserves the TaskService response envelope inside the tool result.
  const run =
    runEnvelope.taskId === taskId && runEnvelope.run && typeof runEnvelope.run === 'object'
      ? (runEnvelope.run as Record<string, unknown>)
      : runEnvelope;
  const runId =
    typeof outcome.runId === 'string'
      ? outcome.runId
      : execution.taskId === taskId && typeof execution.runId === 'string'
        ? execution.runId
        : run.taskId === taskId && typeof run.id === 'string'
          ? run.id
          : undefined;
  const sessionId =
    typeof outcome.chatSessionId === 'string'
      ? outcome.chatSessionId
      : typeof outcome.sessionId === 'string'
        ? outcome.sessionId
        : execution.taskId === taskId && typeof execution.sessionId === 'string'
          ? execution.sessionId
          : run.taskId === taskId && typeof run.chatSessionId === 'string'
            ? run.chatSessionId
            : undefined;
  return { ...(runId ? { runId } : {}), ...(sessionId ? { sessionId } : {}) };
}

/** Allocate once before dispatch, or link a legacy receipt without recreating its employee task/run. */
export async function ensureCanonicalManagerTask(
  tasks: TaskService,
  reference: EmployeeTaskReference,
  managerAgentId: string,
  input: Record<string, unknown> = {}
): Promise<Task> {
  const scope = reference.delegation;
  const parentTaskId = reference.projectTaskId === undefined
    ? reference.parentTaskId
    : reference.projectTaskId ?? undefined;
  const key = JSON.stringify([
    scope.sourceDeviceId,
    scope.employeeTaskId,
    parentTaskId,
    managerAgentId,
    scope.managerEmployeeId,
    scope.employeeId,
    scope.targetDeviceId,
    scope.agentId,
    scope.originSessionId,
  ]);
  const pending = allocations.get(key);
  if (pending) {
    const task = await pending;
    assertCanonicalTicketReceipt(task, scope);
    reference.delegation = {
      ...scope,
      canonicalTicketId: task.ticketId!,
      canonicalTicketNumber: task.ticketNumber!,
    };
    return task;
  }
  const operation = (async () => {
    const validateManagerParent = async (id: string | undefined) => {
      if (!id) return;
      const parent = await tasks.getTaskForExecution(id);
      if (
        !parent ||
        (parent.sequence.tool.config as { agentId?: string }).agentId !== managerAgentId
      ) {
        throw new Error('Canonical delegation parent does not belong to the manager');
      }
    };
    const execution = {
      ...delegatedTaskExecution(scope, managerAgentId, 'manager'),
      ...employeeOutcomeRunScope(scope.employeeTaskId, reference.latestResult ?? {}),
    };
    let task = await tasks.getTaskForExecution(scope.employeeTaskId);
    if (task) {
      if (
        !task.delegatedExecution ||
        Object.entries(delegatedTaskExecution(scope, managerAgentId, 'manager')).some(
          ([field, value]) =>
            task!.delegatedExecution![field as keyof NonNullable<Task['delegatedExecution']>] !==
            value
        )
      ) {
        throw new Error('Canonical delegated task collides with an unrelated task');
      }
      // Project membership is editable planning state, not delegation identity. A historical
      // handoff must not reject or overwrite an authorized reassignment on the canonical task.
      await validateManagerParent(task.parentTaskId ?? undefined);
      assertCanonicalTicketReceipt(task, scope);
      task = await tasks.linkDelegatedTaskExecution(task.id, {
        ...execution,
        ...task.delegatedExecution,
        ...delegatedTaskExecution(scope, managerAgentId, 'manager'),
      });
      if (task.status === 'draft' && reference.lastKnownStatus?.status === 'active') {
        task = await tasks.updateTask(task.id, { status: 'active' });
      }
    } else {
      await validateManagerParent(parentTaskId);
      const snapshot = reference.latestResult?.task as Partial<Task> | undefined;
      const payload: CreateTaskRequest = {
        name: String(
          input.name ?? snapshot?.name ?? reference.handoff?.task_name ?? 'Delegated task'
        ),
        description: String(input.description ?? snapshot?.description ?? ''),
        ...(parentTaskId ? { parentTaskId } : {}),
        requestedByEmail: scope.requestedByEmail,
        categories: Array.isArray(input.categories)
          ? input.categories.map(String)
          : snapshot?.categories,
        priority: (input.priority ?? snapshot?.priority) as Task['priority'],
        complexity: (input.complexity ?? snapshot?.complexity ?? 'low') as Task['complexity'],
        // Employee completion does not replace the manager's proof review.
        status:
          snapshot?.status === 'completed'
            ? 'active'
            : (snapshot?.status ??
              (reference.lastKnownStatus?.status === 'active' ? 'active' : 'draft')),
        trigger: [],
        sequence: {
          tool: {
            id: `delegate-${scope.employeeTaskId}`,
            type: 'call-tool',
            label: 'Run delegated task',
            description: 'Run the existing execution on the assigned employee.',
            config: {
              toolId: 'p1_employee',
              agentId: managerAgentId,
              arguments: {
                action: 'run',
                employee_id: scope.employeeId,
                taskId: scope.employeeTaskId,
              },
              metadata: { delegatedTaskOwner: true },
            },
          },
        },
      };
      task = await tasks.createTask(payload, {
        taskId: scope.employeeTaskId,
        ...(scope.canonicalTicketId && scope.canonicalTicketNumber
          ? {
              ticketId: scope.canonicalTicketId,
              ticketNumber: scope.canonicalTicketNumber,
            }
          : {}),
        delegatedExecution: execution,
      });
    }
    assertCanonicalTicketReceipt(task, scope);
    reference.delegation = {
      ...scope,
      canonicalTicketId: task.ticketId,
      canonicalTicketNumber: task.ticketNumber,
    };
    return task;
  })();
  allocations.set(key, operation);
  try {
    return await operation;
  } finally {
    if (allocations.get(key) === operation) allocations.delete(key);
  }
}

/** Copy only authenticated employee outcome fields; report prose never completes a task. */
export async function syncCanonicalManagerTaskResult(
  tasks: TaskService,
  reference: EmployeeTaskReference,
  managerAgentId: string
): Promise<Task> {
  const evidenceSnapshot = reference.latestResult?.task as Partial<Task> | undefined;
  if (evidenceSnapshot?.acceptanceEvidence !== undefined) {
    // Reject the whole evidence response before ensure/link/update can mutate the manager.
    const current = await tasks.getTaskForLifecycle(reference.delegation.employeeTaskId);
    if (!current || reference.latestResult?.success !== true || reference.latestResult?.action !== 'get' ||
        evidenceSnapshot.id !== current.id ||
        (evidenceSnapshot.sequence?.tool?.config as { agentId?: string } | undefined)?.agentId !== reference.delegation.agentId ||
        !evidenceSnapshot.delegatedExecution ||
        Object.entries(delegatedTaskExecution(reference.delegation, managerAgentId, 'employee'))
          .some(([field, value]) => evidenceSnapshot.delegatedExecution![field as keyof NonNullable<Task['delegatedExecution']>] !== value) ||
        !current.delegatedExecution ||
        Object.entries(delegatedTaskExecution(reference.delegation, managerAgentId, 'manager'))
          .some(([field, value]) => current.delegatedExecution![field as keyof NonNullable<Task['delegatedExecution']>] !== value))
      throw new Error('Acceptance evidence requires an existing authenticated canonical delegation');
    const runScope = employeeOutcomeRunScope(current.id, reference.latestResult ?? {});
    await tasks.recordDelegatedAcceptanceEvidence(current, evidenceSnapshot.acceptanceEvidence,
      runScope.runId, runScope.sessionId);
  }
  let task = await ensureCanonicalManagerTask(tasks, reference, managerAgentId);
  const outcome = reference.latestResult ?? {};
  const observedScope = employeeOutcomeRunScope(task.id, outcome);
  const currentRunId = task.delegatedExecution?.runId;
  const isHistoricalRead =
    outcome.action === 'get_run' && currentRunId && observedScope.runId !== currentRunId;
  const runEnvelope =
    outcome.run && typeof outcome.run === 'object' ? (outcome.run as Record<string, unknown>) : {};
  const run =
    runEnvelope.taskId === task.id && runEnvelope.run && typeof runEnvelope.run === 'object'
      ? (runEnvelope.run as Record<string, unknown>)
      : runEnvelope;
  const completedCurrentRun =
    !isHistoricalRead &&
    run.taskId === task.id &&
    run.id === observedScope.runId &&
    run.status === 'succeeded' &&
    typeof run.chatSessionId === 'string' &&
    run.chatSessionId === observedScope.sessionId;
  const executionResumed =
    !isHistoricalRead &&
    (['started', 'queued', 'waiting'].includes(String(outcome.status)) ||
      (run.taskId === task.id &&
        run.id === currentRunId &&
        ['pending', 'running'].includes(String(run.status))) ||
      (observedScope.runId && observedScope.runId !== currentRunId));
  task = await tasks.linkDelegatedTaskExecution(task.id, {
    ...task.delegatedExecution!,
    ...(isHistoricalRead ? {} : observedScope),
    // A successful authenticated run makes the employee result ready for review;
    // the manager task itself remains open until the manager accepts the work.
    ...(completedCurrentRun
      ? { reportedStatus: 'completed' as const }
      : executionResumed
        ? { reportedStatus: 'progress' as const }
        : {}),
  });
  const snapshot = outcome.task as Partial<Task> | undefined;
  // The employee's authenticated response is authoritative for editable task
  // details. Updating the manager projection alone must never hide a failed
  // dispatch or replace the original creation receipt.
  if (
    outcome.success === true &&
    snapshot?.id === task.id
  ) {
    task = await tasks.updateTask(task.id, {
      ...(typeof snapshot.name === 'string' ? { name: snapshot.name } : {}),
      ...(typeof snapshot.description === 'string' ? { description: snapshot.description } : {}),
      ...(snapshot.priority !== undefined ? { priority: snapshot.priority } : {}),
      ...(snapshot.complexity !== undefined ? { complexity: snapshot.complexity } : {}),
    });
  }
  if (
    snapshot?.id === task.id &&
    ['draft', 'active', 'paused'].includes(String(snapshot.status)) &&
    task.status !== 'completed'
  ) {
    task = await tasks.updateTask(task.id, { status: snapshot.status });
  } else if ((task.status === 'draft' || task.status === 'paused') && executionResumed) {
    task = await tasks.updateTask(task.id, { status: 'active' });
  }
  return task;
}

/** Scoped collection migration reads manager receipts only; it never fans out to employees. */
export async function migrateCanonicalManagerTaskReceipts(
  tasks: TaskService,
  storage: FileStorageManager,
  workspaceId: string
): Promise<void> {
  const { getManagedWorkspaceDeviceAssignments } = await import('../workspace/workspace-service');
  const { container } = await import('tsyringe');
  const { RemoteAccessService } = await import('../remote/remote-access-service');
  const { readEmployeeTaskReference, saveEmployeeTaskReference } =
    await import('./employee-task-dispatch');
  const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspaceId);
  for (const manager of assignments.filter(entry => entry.primaryLaptopDeviceId === deviceId)) {
    const reports = assignments.filter(entry => entry.managerEmployeeId === manager.employeeId);
    if (!reports.length) continue;
    const directory = path.join(
      storage.userDataPath,
      'employee-task-delegation',
      'outbound',
      manager.agentId
    );
    let names: string[];
    try {
      names = await fs.readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    for (const name of names.filter(value => /^et-[a-f0-9]{40}\.json$/.test(value))) {
      try {
        const reference = await readEmployeeTaskReference(
          storage,
          manager.agentId,
          name.slice(0, -5)
        );
        const scope = reference.delegation;
        if (
          scope.managerEmployeeId !== manager.employeeId ||
          scope.sourceDeviceId !== deviceId ||
          !reports.some(
            employee =>
              employee.employeeId === scope.employeeId &&
              employee.agentId === scope.agentId &&
              employee.primaryLaptopDeviceId === scope.targetDeviceId
          )
        )
          continue;
        const before = reference.delegation.canonicalTicketId;
        await ensureCanonicalManagerTask(tasks, reference, manager.agentId);
        if (!before) await saveEmployeeTaskReference(storage, manager.agentId, reference);
      } catch (error) {
        console.warn('[CanonicalEmployeeTask] Receipt migration rejected', {
          managerAgentId: manager.agentId,
          workspaceId,
          taskId: name.slice(0, -5),
          reason: error instanceof Error ? error.message : 'Invalid receipt',
        });
      }
    }
  }
}
