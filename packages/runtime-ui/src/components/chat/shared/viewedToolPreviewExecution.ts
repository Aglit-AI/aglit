import { createToolPresentation, type ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { extractTypedOutput } from '../tools/shared';
import { resolveToolDetailExecution } from './toolDetailExecution';

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const readString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const parseRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value !== 'string') return asRecord(value);
  try {
    // MCP replies can append an execution reference after the serialized result.
    return asRecord(JSON.parse(value.replace(/\s*\[Tool Execution ID: [^\]]+\]\s*$/u, '')));
  } catch {
    return undefined;
  }
};

/** Use the inspected execution's response and scope for the shared native preview. */
export function resolveViewedToolPreviewExecution(
  execution: ToolExecutionRecord
): ToolExecutionRecord | null {
  const name = normalizeToolIdentifier(execution.toolName);
  const args = execution.arguments;
  if (
    execution.isError ||
    (name !== 'p1_system_view_tool_result' &&
      (name !== 'p1_system' || args?.action !== 'view_tool_result'))
  ) {
    return null;
  }

  const result = parseRecord(resolveToolDetailExecution(execution)?.result);
  const meta = asRecord(result?._meta);
  const audit = asRecord(meta?.result);
  const blocks: unknown[] = Array.isArray(result?.content) ? result.content : [];
  const candidates = [
    asRecord(result?.structuredContent),
    result,
    ...blocks.map(block => parseRecord(asRecord(block)?.text)),
    audit,
  ];
  const viewed = candidates.find(
    entry => entry?.action === 'view_tool_result' && entry.response != null
  );
  const id = readString(viewed?.toolExecutionId);
  const toolName = readString(viewed?.toolName);
  if (!viewed || !id || id === execution.id || !toolName || viewed.isExecuting === true) {
    return null;
  }

  const response = parseRecord(viewed.response) ?? viewed.response;
  const responseMeta = asRecord(asRecord(response)?._meta);
  const responseData = extractTypedOutput<{ action?: string; sessionId?: string }>(response);
  const action =
    readString(audit?.viewedToolAction) ??
    readString(responseData?.action) ??
    readString(responseMeta?.action);
  // An inspected wrapper can contain another inspection. Render it as an ordinary
  // tool result instead of repeatedly expanding wrapper envelopes.
  if (
    normalizeToolIdentifier(toolName) === 'p1_system_view_tool_result' ||
    (normalizeToolIdentifier(toolName) === 'p1_system' && action === 'view_tool_result')
  ) {
    return null;
  }

  const sessionId =
    readString(args?.sessionId ?? args?.session_id) ??
    readString(responseData?.sessionId ?? responseMeta?.sessionId) ??
    readString(execution.metadata?.sessionId);
  const agentId =
    readString(args?.agentId ?? args?.employeeId ?? args?.employee_id) ??
    readString(execution.metadata?.agentId ?? execution.metadata?.employeeId);
  return {
    id,
    toolName,
    arguments: action ? { action } : {},
    result: response,
    isError: viewed.isError === true,
    timestamp: execution.timestamp,
    filePath: '',
    presentation: createToolPresentation({
      toolName,
      displayName: responseMeta?.displayName,
      actionLabel: responseMeta?.actionLabel,
    }),
    metadata: { agentId, sessionId },
  };
}
