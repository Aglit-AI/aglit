import type { ToolExecutionRecord } from '@aglit-ai/types';

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Restore persisted audit data before choosing a detail renderer. Timeline rows
 * may contain only a reason and summary, even after fullToolData was loaded. */
export function resolveToolDetailExecution(
  execution: ToolExecutionRecord | null | undefined
): ToolExecutionRecord | null {
  if (!execution) return null;
  const audit = asRecord(execution.fullToolData);
  if (!audit) return execution;
  const request = asRecord(audit.request);
  const args = asRecord(request?.arguments);
  const response = audit.response;
  const responseRecord = asRecord(response);
  return {
    ...execution,
    arguments: args ? { ...execution.arguments, ...args } : execution.arguments,
    result: response ?? execution.result,
    isError:
      typeof responseRecord?.isError === 'boolean' ? responseRecord.isError : execution.isError,
  };
}
