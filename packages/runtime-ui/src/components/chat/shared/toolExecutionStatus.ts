import type { ToolExecutionRecord } from '@aglit-ai/types';

const TERMINAL_EXECUTION_STATUSES = new Set([
  'completed',
  'complete',
  'succeeded',
  'success',
  'error',
  'failed',
  'cancelled',
  'canceled',
  'timed_out',
  'timeout',
]);

const ACTIVE_EXECUTION_STATUSES = new Set([
  'pending',
  'executing',
  'running',
  'in_progress',
  'in-progress',
]);

const normalizeExecutionStatus = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export const isToolExecutionPendingOrExecuting = (
  tool: ToolExecutionRecord | null | undefined
): boolean => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }

  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const statuses = [
    normalizeExecutionStatus(tool.toolExecutionContext?.status),
    normalizeExecutionStatus((tool as ToolExecutionRecord & { status?: unknown }).status),
    normalizeExecutionStatus(metadata?.status),
  ];

  // Completed records can retain stale metadata.isExecuting=true from an older snapshot.
  if (tool.isError === true || statuses.some(status => TERMINAL_EXECUTION_STATUSES.has(status))) {
    return false;
  }

  return (
    tool.approvalStatus === 'pending' ||
    metadata?.isExecuting === true ||
    statuses.some(status => ACTIVE_EXECUTION_STATUSES.has(status))
  );
};