import type { CallToolResult } from '@aglit-ai/types';
import type { EmployeeTaskReference } from './employee-task-dispatch';

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export function needsCreationIdentityReconciliation(reference: EmployeeTaskReference): boolean {
  const previous = reference.latestResult;
  return Boolean(
    reference.creationIntent?.confirmedAt &&
    previous?.action === 'create' &&
    (record(previous.task)?.id ?? previous.taskId) !== reference.delegation.employeeTaskId
  );
}

/** Called only with the result of the existing signed canonical get operation. */
export function reconcileCreationIdentity(
  reference: EmployeeTaskReference,
  result: CallToolResult,
  managerAgentId: string,
  readRequestId: string,
  reconciledAt: string
): EmployeeTaskReference {
  if (!needsCreationIdentityReconciliation(reference)) return reference;
  const outcome = record(result._meta?.result);
  const task = record(outcome?.task);
  const binding = record(task?.delegatedExecution);
  const scope = reference.delegation;
  const expected = {
    role: 'employee',
    managerEmployeeId: scope.managerEmployeeId,
    managerDeviceId: scope.sourceDeviceId,
    managerAgentId,
    employeeId: scope.employeeId,
    employeeDeviceId: scope.targetDeviceId,
    employeeAgentId: scope.agentId,
    taskId: scope.employeeTaskId,
    originSessionId: scope.originSessionId,
  };
  if (
    result.isError ||
    outcome?.success !== true ||
    outcome.action !== 'get' ||
    !task ||
    task.id !== scope.employeeTaskId ||
    (outcome.taskId !== undefined && outcome.taskId !== scope.employeeTaskId) ||
    task.workspaceId !== scope.workspaceId ||
    (task.parentTaskId ?? undefined) !== reference.parentTaskId ||
    !scope.canonicalTicketId ||
    !scope.canonicalTicketNumber ||
    task.ticketId !== scope.canonicalTicketId ||
    task.ticketNumber !== scope.canonicalTicketNumber ||
    !binding ||
    Object.entries(expected).some(([key, value]) => binding[key] !== value)
  ) {
    throw new Error('The signed employee read did not verify the original creation identity');
  }
  return {
    ...reference,
    creationIdentityRecovery: {
      reconciledAt,
      readRequestId,
      originalConfirmedAt: reference.creationIntent!.confirmedAt!,
      originalResult: reference.latestResult!,
    },
    creationIntent: { ...reference.creationIntent!, confirmedAt: reconciledAt },
    latestResult: outcome,
    updatedAt: reconciledAt,
  };
}
