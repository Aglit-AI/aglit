import type { ToolExecutionRecord } from '@aglit-ai/types';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function taskMessageSignature(value: unknown, navigation?: unknown): string {
  const receipt = record(value);
  const target = record(navigation);
  return JSON.stringify(
    [
      ...['senderName', 'destinationLabel', 'message'].map(key => receipt[key]),
      ...['path', 'sessionId', 'agentId', 'deviceId', 'workspaceId'].map(key => target[key]),
    ].map(value => (typeof value === 'string' ? value.slice(0, 8000) : ''))
  );
}

/** Read only bounded presentation fields; legacy receipts can contain large or cyclic results. */
export function taskAssignmentSignature(value: unknown): string {
  const assignment = record(value);
  const handoff = record(assignment.handoff),
    manager = record(assignment.manager),
    employee = record(assignment.employee);
  return JSON.stringify(
    [
      ...['task_id', 'task_name', 'manager_name', 'employee_name'].map(key => handoff[key]),
      assignment.employeeDisplayName,
      manager.ticketId,
      ...['chatPath', 'agentId', 'deviceId', 'workspaceId', 'sessionId'].map(key => employee[key]),
    ].map(value => (typeof value === 'string' ? value.slice(0, 8000) : ''))
  );
}

export function enrichTaskAssignmentSnapshot(
  existing: ToolExecutionRecord,
  incoming: ToolExecutionRecord
): ToolExecutionRecord {
  if (
    existing.id !== incoming.id ||
    (!incoming.metadata?.employeeTask && !incoming.metadata?.taskMessage) ||
    (taskAssignmentSignature(existing.metadata?.employeeTask) ===
      taskAssignmentSignature(incoming.metadata?.employeeTask) &&
      taskMessageSignature(existing.metadata?.taskMessage, existing.metadata?.navigation) ===
        taskMessageSignature(incoming.metadata?.taskMessage, incoming.metadata?.navigation))
  )
    return existing;
  return {
    ...existing,
    metadata: {
      ...existing.metadata,
      ...(incoming.metadata?.employeeTask ? { employeeTask: incoming.metadata.employeeTask } : {}),
      ...(incoming.metadata?.taskMessage ? { taskMessage: incoming.metadata.taskMessage } : {}),
      ...(incoming.metadata?.navigation ? { navigation: incoming.metadata.navigation } : {}),
    },
  };
}
