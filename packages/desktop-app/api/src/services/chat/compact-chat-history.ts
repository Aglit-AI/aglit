import type { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

const boundedText = (value: unknown, limit: number): string | undefined =>
  typeof value === 'string' && !value.startsWith('data:')
    ? value.slice(0, limit).trim() || undefined
    : undefined;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

function projectToolPreview(tool: ToolExecutionRecord, conversation: SessionConversation): ToolExecutionRecord {
  const result = record(tool.result);
  const resultMeta = record(result?._meta);
  const output = record(result?.structuredContent) ?? result;
  const firstText = Array.isArray(result?.content)
    ? result.content.find(item => item?.type === 'text')
    : undefined;
  const reason = [resultMeta?.toolReason, tool.metadata?.toolReason, tool.arguments?.x_aglit_ai_tool_reason]
    .map(value => boundedText(value, 360))
    .find(Boolean);
  const preview = [output?.preview, output?.summary, output?.text, output?.stdout, firstText?.text, tool.result]
    .map(value => boundedText(value, 600))
    .find(Boolean);
  const frame = record(resultMeta?.latestFrame ?? tool.metadata?.latestFrame ?? output?.latestFrame);
  const framePath = [frame?.sessionAssetUri, frame?.path, resultMeta?.latestFrameSessionAssetUri,
    tool.metadata?.latestFrameSessionAssetUri, output?.screenshotPath]
    .map(value => boundedText(value, 768))
    .find(Boolean);
  const { resolvedToolId, displayName, actionLabel, appId, previewKind } = tool.presentation ?? {};
  return {
    id: tool.id,
    toolName: tool.toolName,
    toolId: tool.toolId,
    timestamp: tool.timestamp,
    isError: tool.isError,
    requiresApproval: tool.requiresApproval,
    approvalStatus: tool.approvalStatus,
    provider: tool.provider,
    filePath: '',
    arguments: {},
    result: preview ?? null,
    presentation: {
      resolvedToolId: boundedText(resolvedToolId, 128) ?? tool.toolName,
      displayName: boundedText(displayName, 128) ?? tool.toolName,
      actionLabel: boundedText(actionLabel, 180),
      appId: boundedText(appId, 128),
      previewKind,
    },
    metadata: {
      projectionTruncated: true,
      compactHistoryPreview: true,
      employeeId: conversation.employeeId,
      deviceId: conversation.sessionContext?.deviceId,
      ...(tool.metadata?.timedOut === true ? { timedOut: true } : {}),
      ...(reason ? { toolReason: reason } : {}),
      ...(framePath ? { latestFrame: {
        path: framePath,
        timestamp: typeof frame?.timestamp === 'number' ? frame.timestamp : undefined,
      } } : {}),
    },
  };
}

export function projectCompactChatHistory(conversation: SessionConversation): SessionConversation {
  const { liveStreamSnapshots, toolExecutions, ...rest } = conversation;
  return { ...rest, toolExecutions: toolExecutions.map(tool => projectToolPreview(tool, conversation)) };
}
