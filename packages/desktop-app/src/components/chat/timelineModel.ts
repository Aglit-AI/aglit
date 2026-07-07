import type { ToolExecutionRecord } from '@aglit-ai/types';

const MAX_TOOL_START_SKEW_MS = 2 * 60 * 1000;

export const toTimelineTimestampValue = (
  value: Date | string | number | null | undefined
): number | null => {
  if (value == null || value === '') {
    return null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    const ms = parsed.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

export const sortTimelineRecordsByTimestamp = <T extends { timestamp?: Date | string | number | null }>(
  records: readonly T[]
): T[] =>
  records
    .map((record, index) => ({ record, index }))
    .sort((left, right) => {
      const leftTimestamp = toTimelineTimestampValue(left.record.timestamp);
      const rightTimestamp = toTimelineTimestampValue(right.record.timestamp);
      if (leftTimestamp !== null && rightTimestamp !== null) {
        const delta = leftTimestamp - rightTimestamp;
        return delta !== 0 ? delta : left.index - right.index;
      }
      if (leftTimestamp !== null) {
        return -1;
      }
      if (rightTimestamp !== null) {
        return 1;
      }
      return left.index - right.index;
    })
    .map(entry => entry.record);

const parseToolTimestampFromFileName = (fileName: string | null | undefined): number | null => {
  if (!fileName) {
    return null;
  }
  const baseName = fileName.split('/').pop() ?? fileName;
  const stamp = baseName.split('_')[0];
  if (!stamp || !stamp.includes('T')) {
    return null;
  }
  const [datePart, timePartWithZone] = stamp.split('T');
  if (!datePart || !timePartWithZone) {
    return null;
  }
  const timePart = timePartWithZone.replace(/Z$/i, '');
  const bits = timePart.split('-');
  if (bits.length < 3) {
    return null;
  }
  const [hours, minutes, seconds, millis] = bits;
  if (!hours || !minutes || !seconds) {
    return null;
  }
  const iso =
    millis && millis.trim().length > 0
      ? `${datePart}T${hours}:${minutes}:${seconds}.${millis}Z`
      : `${datePart}T${hours}:${minutes}:${seconds}Z`;
  const parsed = new Date(iso);
  const ms = parsed.getTime();
  return Number.isFinite(ms) ? ms : null;
};

export const resolveToolTimelineTimestamp = (
  tool: ToolExecutionRecord | null | undefined
): number => {
  if (!tool) {
    return 0;
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : {};
  const candidate =
    metadata.startedAt ??
    metadata.startTime ??
    metadata.requestedAt ??
    metadata.createdAt ??
    (tool as Record<string, unknown>).startedAt;
  const candidateMs = toTimelineTimestampValue(candidate as Date | string | number | undefined);
  const fileNameMs = parseToolTimestampFromFileName(
    typeof metadata.toolUseFileName === 'string'
      ? metadata.toolUseFileName
      : typeof metadata.toolUseFilePath === 'string'
        ? metadata.toolUseFilePath
        : undefined
  );
  const completedMs = toTimelineTimestampValue(tool.timestamp);
  const startMs =
    typeof candidateMs === 'number'
      ? candidateMs
      : typeof fileNameMs === 'number'
        ? fileNameMs
        : null;
  if (typeof completedMs === 'number') {
    if (typeof startMs === 'number') {
      const skew = Math.abs(completedMs - startMs);
      if (skew <= MAX_TOOL_START_SKEW_MS) {
        return Math.min(startMs, completedMs);
      }
    }
    return completedMs;
  }
  if (typeof startMs === 'number') {
    return startMs;
  }
  return 0;
};

export const isToolHiddenFromConversation = (
  tool: ToolExecutionRecord | null | undefined
): boolean => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }
  if (tool.hiddenFromConversation === true) {
    return true;
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  return metadata?.hiddenFromConversation === true || metadata?.hidden_from_conversation === true;
};

const resolveToolTieBreaker = (tool: ToolExecutionRecord | null | undefined): string => {
  if (!tool) {
    return '';
  }
  if (typeof tool.id === 'string' && tool.id.trim().length > 0) {
    return tool.id.trim();
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : undefined;
  const candidates = [
    metadata?.executionId,
    metadata?.toolUseId,
    metadata?.toolUseFileName,
    metadata?.toolUseFilePath,
    tool.toolUseId,
    tool.filePath,
    tool.toolName,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return '';
};

export const compareToolsByTimelineAsc = (
  left: ToolExecutionRecord,
  right: ToolExecutionRecord
): number => {
  const timestampDiff = resolveToolTimelineTimestamp(left) - resolveToolTimelineTimestamp(right);
  if (timestampDiff !== 0) {
    return timestampDiff;
  }
  return resolveToolTieBreaker(left).localeCompare(resolveToolTieBreaker(right));
};

export const compareToolsByTimelineDesc = (
  left: ToolExecutionRecord,
  right: ToolExecutionRecord
): number => {
  const timestampDiff = resolveToolTimelineTimestamp(right) - resolveToolTimelineTimestamp(left);
  if (timestampDiff !== 0) {
    return timestampDiff;
  }
  return resolveToolTieBreaker(right).localeCompare(resolveToolTieBreaker(left));
};

export const dedupeTimelineTools = (tools: ToolExecutionRecord[]): ToolExecutionRecord[] => {
  const seen = new Set<string>();
  const deduped: ToolExecutionRecord[] = [];
  tools.forEach((tool, index) => {
    const metadata =
      tool.metadata && typeof tool.metadata === 'object'
        ? (tool.metadata as Record<string, unknown>)
        : null;
    if (metadata?.isSyntheticExecuteToolsChild === true) {
      return;
    }
    const key =
      typeof tool.id === 'string' && tool.id.trim().length > 0
        ? `id:${tool.id.trim()}`
        : typeof tool.toolUseId === 'string' && tool.toolUseId.trim().length > 0
          ? `toolUseId:${tool.toolUseId.trim()}`
          : `${tool.toolName ?? 'tool'}:${resolveToolTimelineTimestamp(tool)}:${index}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    deduped.push(tool);
  });
  return deduped;
};
