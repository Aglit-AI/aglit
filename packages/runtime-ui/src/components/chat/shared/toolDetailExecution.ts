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
  // Older persisted timelines encode the complete MCP response as JSON text.
  // Restore that response before selecting a renderer or reading proof metadata.
  let persistedResult = execution.result;
  if (typeof persistedResult === 'string') {
    try {
      const parsed = asRecord(JSON.parse(persistedResult));
      if (parsed) persistedResult = parsed;
    } catch { /* Ordinary text remains the result. */ }
  }
  if (!audit) {
    return persistedResult === execution.result ? execution : { ...execution, result: persistedResult };
  }
  const request = asRecord(audit.request);
  const args = asRecord(request?.arguments);
  let response = audit.response;
  if (typeof response === 'string') {
    try { response = asRecord(JSON.parse(response)) ?? response; } catch { /* Retain plain tool output. */ }
  }
  const responseRecord = asRecord(response);
  return {
    ...execution,
    arguments: args ? { ...execution.arguments, ...args } : execution.arguments,
    result: response ?? persistedResult,
    isError:
      typeof responseRecord?.isError === 'boolean' ? responseRecord.isError : execution.isError,
  };
}
