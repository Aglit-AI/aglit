import type { ToolExecutionRecord } from '@aglit-ai/types';
import { normalizeToolIdentifier } from './toolIdentifiers';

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

const resolveTimelineCausalSequence = (record: unknown): number | null => {
  if (!record || typeof record !== 'object') {
    return null;
  }
  const value = record as Record<string, unknown>;
  const metadata =
    value.metadata && typeof value.metadata === 'object'
      ? (value.metadata as Record<string, unknown>)
      : undefined;
  const candidates = [value.sequence, metadata?.timelineSequence, metadata?.sequence];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return Math.trunc(candidate);
    }
  }
  return null;
};

const MIN_GAPPED_ORIGINAL_ASK_MS = 30_000;

export const splitGappedOriginalAsk = <
  T extends { role?: string; timestamp?: Date | string | number | null },
>(
  messages: readonly T[],
  hasOlderHistory: boolean
): { pinnedOriginalAsk: T | null; timelineMessages: T[] } => {
  if (!hasOlderHistory || messages.length < 2) {
    return { pinnedOriginalAsk: null, timelineMessages: [...messages] };
  }
  const ordered = sortTimelineRecordsByTimestamp(messages);
  const first = ordered[0];
  if (!first || first.role !== 'user') {
    return { pinnedOriginalAsk: null, timelineMessages: ordered };
  }
  const rest = ordered.slice(1);
  const firstTs = toTimelineTimestampValue(first.timestamp);
  const restStart = toTimelineTimestampValue(rest[0]?.timestamp);
  const restEnd = toTimelineTimestampValue(rest[rest.length - 1]?.timestamp);
  if (firstTs === null || restStart === null || restEnd === null) {
    return { pinnedOriginalAsk: null, timelineMessages: ordered };
  }
  const firstGap = restStart - firstTs;
  const restSpan = Math.max(0, restEnd - restStart);
  if (firstGap > Math.max(restSpan, MIN_GAPPED_ORIGINAL_ASK_MS)) {
    return { pinnedOriginalAsk: first, timelineMessages: rest };
  }
  return { pinnedOriginalAsk: null, timelineMessages: ordered };
};

export const sortTimelineRecordsByTimestamp = <
  T extends { timestamp?: Date | string | number | null },
>(
  records: readonly T[]
): T[] => {
  const timestampOrdered = records
    .map((record, index) => ({ record, index }))
    .sort((left, right) => {
      const leftTimestamp = toTimelineTimestampValue(left.record.timestamp);
      const rightTimestamp = toTimelineTimestampValue(right.record.timestamp);
      if (leftTimestamp !== null && rightTimestamp !== null) {
        const delta = leftTimestamp - rightTimestamp;
        if (delta !== 0) {
          return delta;
        }
        return left.index - right.index;
      }
      if (leftTimestamp !== null) {
        return -1;
      }
      if (rightTimestamp !== null) {
        return 1;
      }
      return left.index - right.index;
    });
  const readRole = (record: T): string | null => {
    const role = (record as T & { role?: unknown }).role;
    return typeof role === 'string' ? role : null;
  };
  const compareWithinTurn = (
    left: (typeof timestampOrdered)[number],
    right: (typeof timestampOrdered)[number]
  ): number => {
    const leftTimestamp = toTimelineTimestampValue(left.record.timestamp);
    const rightTimestamp = toTimelineTimestampValue(right.record.timestamp);
    const leftSequence = resolveTimelineCausalSequence(left.record);
    const rightSequence = resolveTimelineCausalSequence(right.record);
    if (
      leftSequence !== null &&
      rightSequence !== null &&
      leftSequence !== rightSequence &&
      leftTimestamp !== null &&
      rightTimestamp !== null &&
      Math.abs(leftTimestamp - rightTimestamp) <= 5_000
    ) {
      return leftSequence - rightSequence;
    }
    if (leftTimestamp !== null && rightTimestamp !== null) {
      const delta = leftTimestamp - rightTimestamp;
      return delta !== 0 ? delta : left.index - right.index;
    }
    if (leftTimestamp !== null) return -1;
    if (rightTimestamp !== null) return 1;
    return left.index - right.index;
  };
  const originalEntries = records.map((record, index) => ({ record, index }));
  const users = timestampOrdered.filter(entry => readRole(entry.record) === 'user');
  if (users.length === 0) {
    return timestampOrdered.sort(compareWithinTurn).map(entry => entry.record);
  }

  const turnEntries = new Map<number, typeof originalEntries>();
  users.forEach(user => turnEntries.set(user.index, []));
  const prefix: typeof originalEntries = [];
  let precedingUser: (typeof users)[number] | null = null;
  for (const entry of originalEntries) {
    if (readRole(entry.record) === 'user') {
      precedingUser = entry;
      continue;
    }
    const eventTimestamp = toTimelineTimestampValue(entry.record.timestamp);
    const precedingTimestamp = precedingUser
      ? toTimelineTimestampValue(precedingUser.record.timestamp)
      : null;
    const eventSequence = resolveTimelineCausalSequence(entry.record);
    const precedingSequence = precedingUser
      ? resolveTimelineCausalSequence(precedingUser.record)
      : null;
    const causallyFollowsSkewedUser =
      precedingUser !== null &&
      eventTimestamp !== null &&
      precedingTimestamp !== null &&
      eventTimestamp < precedingTimestamp &&
      precedingTimestamp - eventTimestamp <= 60_000 &&
      eventSequence !== null &&
      precedingSequence !== null &&
      eventSequence > precedingSequence;
    let owner = causallyFollowsSkewedUser || eventTimestamp === null ? precedingUser : null;
    if (!owner && eventTimestamp !== null) {
      owner =
        [...users].reverse().find(user => {
          const timestamp = toTimelineTimestampValue(user.record.timestamp);
          return timestamp !== null && timestamp <= eventTimestamp;
        }) ??
        users.find(user => {
          const timestamp = toTimelineTimestampValue(user.record.timestamp);
          return timestamp !== null && timestamp - eventTimestamp <= 60_000;
        }) ??
        null;
    }
    if (!owner) {
      prefix.push(entry);
      continue;
    }
    turnEntries.get(owner.index)?.push(entry);
  }

  return [
    ...prefix.sort(compareWithinTurn).map(entry => entry.record),
    ...users.flatMap(user => [
      user.record,
      ...(turnEntries.get(user.index) ?? []).sort(compareWithinTurn).map(entry => entry.record),
    ]),
  ];
};

const parseToolTimestampFromFileName = (
  fileName: string | null | undefined
): { ms: number; hasMilliseconds: boolean } | null => {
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
  const hasMilliseconds = Boolean(millis && millis.trim().length > 0);
  const iso = hasMilliseconds
    ? `${datePart}T${hours}:${minutes}:${seconds}.${millis}Z`
    : `${datePart}T${hours}:${minutes}:${seconds}Z`;
  const parsed = new Date(iso);
  const ms = parsed.getTime();
  return Number.isFinite(ms) ? { ms, hasMilliseconds } : null;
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
  const fileNameTimestamp = parseToolTimestampFromFileName(
    typeof metadata.toolUseFileName === 'string'
      ? metadata.toolUseFileName
      : typeof metadata.toolUseFilePath === 'string'
        ? metadata.toolUseFilePath
        : undefined
  );
  const completedMs = toTimelineTimestampValue(tool.timestamp);
  if (typeof candidateMs === 'number') {
    return candidateMs;
  }
  if (fileNameTimestamp?.hasMilliseconds) {
    return fileNameTimestamp.ms;
  }
  if (typeof completedMs === 'number') {
    return completedMs;
  }
  if (typeof fileNameTimestamp?.ms === 'number') {
    return fileNameTimestamp.ms;
  }
  return 0;
};

export const isComposerDeliveryExecution = (
  tool: ToolExecutionRecord | null | undefined
): boolean => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const args =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const toolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const action = typeof args?.action === 'string' ? args.action : metadata?.action;
  // Composer delivery is transport bookkeeping, not an assistant action. Keep the
  // audit record but hide its chrome even when an older runtime drops the hidden flag.
  if (
    ((toolId === 'p1_chat' && action === 'queue_message') || toolId === 'p1_chat_queue_message') &&
    (args?.__userInitiated === true || metadata?.source === 'user')
  ) {
    return true;
  }
  return false;
};

const compareToolsByCausalSequence = (
  left: ToolExecutionRecord,
  right: ToolExecutionRecord
): number => {
  const leftSequence = resolveTimelineCausalSequence(left);
  const rightSequence = resolveTimelineCausalSequence(right);
  if (leftSequence !== null && rightSequence !== null && leftSequence !== rightSequence) {
    return leftSequence - rightSequence;
  }
  return 0;
};

export const compareToolsByTimelineAsc = (
  left: ToolExecutionRecord,
  right: ToolExecutionRecord
): number => {
  const timestampDiff = resolveToolTimelineTimestamp(left) - resolveToolTimelineTimestamp(right);
  if (timestampDiff !== 0) {
    return timestampDiff;
  }
  return compareToolsByCausalSequence(left, right);
};

export const compareToolsByTimelineDesc = (
  left: ToolExecutionRecord,
  right: ToolExecutionRecord
): number => {
  const timestampDiff = resolveToolTimelineTimestamp(right) - resolveToolTimelineTimestamp(left);
  if (timestampDiff !== 0) {
    return timestampDiff;
  }
  return compareToolsByCausalSequence(right, left);
};

const hasAuthoritativeValue = (value: unknown): boolean => {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
};

const mergeToolRecordObject = (
  current: unknown,
  incoming: unknown
): Record<string, unknown> | undefined => {
  const currentRecord =
    current && typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : undefined;
  const incomingRecord =
    incoming && typeof incoming === 'object' && !Array.isArray(incoming)
      ? (incoming as Record<string, unknown>)
      : undefined;
  if (!currentRecord && !incomingRecord) return undefined;
  const merged = { ...(currentRecord ?? {}) };
  for (const [key, value] of Object.entries(incomingRecord ?? {})) {
    const nested =
      value && typeof value === 'object' && !Array.isArray(value)
        ? mergeToolRecordObject(merged[key], value)
        : undefined;
    if (nested) {
      merged[key] = nested;
    } else if (hasAuthoritativeValue(value)) {
      merged[key] = value;
    }
  }
  return merged;
};

/** Preserve rich backend execution data when a later session snapshot is sparse. */
export const mergeTimelineToolExecutions = (
  current: ToolExecutionRecord,
  incoming: ToolExecutionRecord
): ToolExecutionRecord => {
  const merged = { ...current } as ToolExecutionRecord & Record<string, unknown>;
  for (const [key, value] of Object.entries(incoming as Record<string, unknown>)) {
    if (hasAuthoritativeValue(value)) merged[key] = value;
  }
  merged.metadata = mergeToolRecordObject(current.metadata, incoming.metadata);
  merged.presentation = (mergeToolRecordObject(current.presentation, incoming.presentation) ??
    current.presentation ??
    incoming.presentation) as ToolExecutionRecord['presentation'];
  merged.toolExecutionContext = mergeToolRecordObject(
    current.toolExecutionContext,
    incoming.toolExecutionContext
  ) as ToolExecutionRecord['toolExecutionContext'];
  if (!hasAuthoritativeValue(incoming.arguments)) merged.arguments = current.arguments;
  merged.result = (mergeToolRecordObject(current.result, incoming.result) ??
    (hasAuthoritativeValue(incoming.result)
      ? incoming.result
      : current.result)) as typeof merged.result;
  return merged;
};

export const dedupeTimelineTools = (tools: ToolExecutionRecord[]): ToolExecutionRecord[] => {
  const indexByKey = new Map<string, number>();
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
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined) {
      deduped[existingIndex] = mergeTimelineToolExecutions(deduped[existingIndex], tool);
      return;
    }
    indexByKey.set(key, deduped.length);
    deduped.push(tool);
  });
  return deduped;
};
