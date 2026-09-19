import type { ToolExecutionRecord } from '@aglit-ai/types';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { normalizeToolIdentifier } from '../toolIdentifiers';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Attention from an authenticated manager receipt; child navigation retains normal authorization. */
export function taskAssignmentAttention(
  tool: ToolExecutionRecord,
  workspaceId: string,
  now = Date.now()
) {
  if (
    normalizeToolIdentifier(tool.toolId ?? tool.toolName) !== 'p1_task' ||
    !['create', 'run'].includes(String(tool.arguments?.action)) ||
    typeof tool.arguments.employee_id !== 'string' ||
    tool.isError ||
    tool.result == null ||
    tool.metadata?.isExecuting === true
  )
    return null;
  const occurredAt = new Date(tool.timestamp).getTime();
  if (
    !Number.isFinite(occurredAt) ||
    occurredAt < now - 10 * 60 * 1000 ||
    occurredAt > now + 60 * 1000
  )
    return null;
  const receipt = record(resolveToolPreviewMetadata(tool)?.employeeTask);
  const employee = record(receipt.employee),
    handoff = record(receipt.handoff);
  const agentId = text(employee.agentId),
    deviceId = text(employee.deviceId);
  const sessionId = text(employee.sessionId),
    childWorkspaceId = text(employee.workspaceId);
  const taskId = text(handoff.task_id);
  if (
    !agentId ||
    !deviceId ||
    !sessionId ||
    !taskId ||
    !workspaceId ||
    childWorkspaceId !== workspaceId
  )
    return null;
  return {
    type: 'task_chat_ready',
    data: {
      eventId: `task_assignment:${taskId}:${sessionId}`,
      createdAt: new Date(occurredAt).toISOString(),
      agentId,
      deviceId,
      sessionId,
      workspaceId: childWorkspaceId,
      taskId,
      agentName: text(handoff.employee_name),
      taskName: text(handoff.task_name),
      ticketId: text(record(receipt.manager).ticketId),
    },
  };
}
