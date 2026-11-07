import type { ToolExecutionRecord } from '@aglit-ai/types';

type TaskPresentationIdentity = {
  taskId?: string;
  ticketId?: string;
  ticketNumber?: number;
};

const TASK_IDENTITY_ACTIONS = new Set(['create', 'update', 'run']);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const pickNonEmptyString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return undefined;
};

export const resolveTaskIdentityFromToolExecutions = (
  executions: ToolExecutionRecord[]
): TaskPresentationIdentity => {
  for (let index = executions.length - 1; index >= 0; index -= 1) {
    const execution = executions[index];
    const toolId = pickNonEmptyString(execution.toolId, execution.toolName) ?? '';
    if (!(toolId === 'p1_task' || toolId.endsWith('__p1_task')) || execution.isError === true) {
      continue;
    }
    const argumentsRecord = asRecord(execution.arguments);
    const action = pickNonEmptyString(argumentsRecord?.action)?.toLowerCase() ?? '';
    if (!TASK_IDENTITY_ACTIONS.has(action)) {
      continue;
    }

    const resultRecord = asRecord(execution.result);
    const resultMeta = asRecord(resultRecord?._meta);
    const fullToolData = asRecord(
      (execution as ToolExecutionRecord & { fullToolData?: unknown }).fullToolData
    );
    const fullResponse = asRecord(fullToolData?.response);
    const fullResponseMeta = asRecord(fullResponse?._meta);
    const metadata = asRecord(execution.metadata);
    const payloads = [
      asRecord(fullResponseMeta?.result),
      asRecord(resultMeta?.result),
      asRecord(metadata?.result),
      fullResponse,
      resultRecord,
    ];

    for (const payload of payloads) {
      if (!payload) {
        continue;
      }
      const data = asRecord(payload.data);
      const task = asRecord(payload.task) ?? asRecord(data?.task);
      const taskId = pickNonEmptyString(
        task?.id,
        task?.taskId,
        payload.taskId,
        argumentsRecord?.taskId,
        argumentsRecord?.task_id
      );
      const ticketId = pickNonEmptyString(task?.ticketId, task?.ticket_id, payload.ticketId);
      const ticketNumberCandidate = task?.ticketNumber ?? payload.ticketNumber;
      const ticketNumber =
        typeof ticketNumberCandidate === 'number' &&
        Number.isInteger(ticketNumberCandidate) &&
        ticketNumberCandidate > 0
          ? ticketNumberCandidate
          : undefined;
      if (taskId || ticketId) {
        return {
          ...(taskId ? { taskId } : {}),
          ...(ticketId ? { ticketId } : {}),
          ...(ticketNumber ? { ticketNumber } : {}),
        };
      }
    }
  }
  return {};
};