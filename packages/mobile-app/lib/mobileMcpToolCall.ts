import type { ToolInput, TypedToolExecutionRequest, TypedToolId } from '@aglit-ai/types';

type MobileMcpToolCallInput<TToolName extends TypedToolId> = {
  toolName: TToolName;
  args?: (ToolInput<TToolName> & Record<string, unknown>) | null;
  reason: string;
  idPrefix: string;
};

const toPlainRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const createRequestId = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const buildMobileMcpToolCall = <TToolName extends TypedToolId>({
  toolName,
  args,
  reason,
  idPrefix,
}: MobileMcpToolCallInput<TToolName>): TypedToolExecutionRequest<TToolName> => {
  const argumentsWithReason = {
    ...toPlainRecord(args),
    x_aglit_ai_tool_reason: reason,
  } as ToolInput<TToolName> & Record<string, unknown> & { x_aglit_ai_tool_reason: string };

  return {
    jsonrpc: '2.0' as const,
    id: createRequestId(idPrefix),
    method: 'tools/call' as const,
    params: {
      name: toolName,
      arguments: argumentsWithReason,
    },
  };
};
