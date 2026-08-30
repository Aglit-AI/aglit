import type { SessionMessage } from '@aglit-ai/types';

import { getExplicitMessageId } from './dedupeSessionMessages';

type SequencedSessionMessage = SessionMessage & { sequence?: unknown };

const toTimestamp = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const resolveMessageTimelineSequence = (message: SessionMessage): number | null => {
  const metadata = message.metadata as Record<string, unknown> | undefined;
  const candidates = [
    (message as SequencedSessionMessage).sequence,
    metadata?.timelineSequence,
    metadata?.sequence,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return Math.trunc(candidate);
    }
  }
  const match = getExplicitMessageId(message).match(/:message:(\d+)$/);
  return match ? Number.parseInt(match[1]!, 10) : null;
};

/** Causal sequence is authoritative; timestamps are only the legacy fallback. */
export const sortMessagesByCausalOrder = (messages: SessionMessage[]): SessionMessage[] =>
  messages
    .map((message, index) => ({ message, index }))
    .sort((left, right) => {
      const leftSequence = resolveMessageTimelineSequence(left.message);
      const rightSequence = resolveMessageTimelineSequence(right.message);
      if (leftSequence !== null && rightSequence !== null && leftSequence !== rightSequence) {
        return leftSequence - rightSequence;
      }
      const timestampDelta =
        toTimestamp(left.message.timestamp) - toTimestamp(right.message.timestamp);
      return timestampDelta !== 0 ? timestampDelta : left.index - right.index;
    })
    .map(entry => entry.message);
