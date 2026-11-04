import type { ToolExecutionRecord } from '@aglit-ai/types';

const toTimestampValue = (value: unknown): number | null => {
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const timestamp = new Date(value).getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  return null;
};

const ACTIVITY_TIMESTAMP_FIELDS = [
  'updatedAt',
  'completedAt',
  'finishedAt',
  'endedAt',
  'endTime',
] as const;

const resolveToolActivityTimestamp = (tool: ToolExecutionRecord): number | null => {
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const executionContext =
    tool.toolExecutionContext && typeof tool.toolExecutionContext === 'object'
      ? (tool.toolExecutionContext as unknown as Record<string, unknown>)
      : null;
  const candidates = [toTimestampValue(tool.timestamp)];

  for (const field of ACTIVITY_TIMESTAMP_FIELDS) {
    candidates.push(
      toTimestampValue((tool as unknown as Record<string, unknown>)[field]),
      toTimestampValue(metadata?.[field]),
      toTimestampValue(executionContext?.[field])
    );
  }

  const startedAt =
    toTimestampValue((tool as unknown as Record<string, unknown>).startedAt) ??
    toTimestampValue(metadata?.startedAt) ??
    toTimestampValue(metadata?.startTime) ??
    toTimestampValue(tool.timestamp);
  if (startedAt !== null && typeof tool.duration === 'number' && Number.isFinite(tool.duration)) {
    candidates.push(startedAt + Math.max(0, tool.duration));
  }

  const validCandidates = candidates.filter((value): value is number => value !== null);
  return validCandidates.length > 0 ? Math.max(...validCandidates) : null;
};

export const resolveAssistantCardTimestamp = (
  messageTimestamp: Date,
  tools: ToolExecutionRecord[],
  trackToolActivity = false
): Date => {
  const messageTimestampValue = toTimestampValue(messageTimestamp);
  // A reply's timestamp identifies when its text was sent. Later tool updates belong to
  // activity indicators; moving this clock makes an old reply appear newly delivered. Thought
  // cards are different: they represent the whole active reasoning chain, including tool use.
  if (messageTimestampValue !== null && !trackToolActivity) {
    return messageTimestamp;
  }
  const activityTimestamps = tools
    .map(resolveToolActivityTimestamp)
    .filter((value): value is number => value !== null);

  if (activityTimestamps.length === 0) {
    return messageTimestamp;
  }

  const latestTimestamp = Math.max(
    messageTimestampValue ?? Number.NEGATIVE_INFINITY,
    ...activityTimestamps
  );
  return Number.isFinite(latestTimestamp) ? new Date(latestTimestamp) : messageTimestamp;
};
