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

// Provider-native sequence numbers are only monotonic within one invocation. Resuming a chat
// starts a new sequence epoch, and synthetic todo messages can have their own short sequence.
// Use sequence to repair only small timestamp inversions inside one user turn; timestamps anchor
// turns and materially separated events so a follow-up cannot pull old messages into the present.
const MAX_CAUSAL_TIMESTAMP_SKEW_MS = 5_000;
const MAX_EVENT_BEFORE_USER_SKEW_MS = 60_000;

const isUserMessage = (message: SessionMessage): boolean => message.role === 'user';

const compareWithinTurn = (
  left: { message: SessionMessage; index: number },
  right: { message: SessionMessage; index: number }
): number => {
  const leftTimestamp = toTimestamp(left.message.timestamp);
  const rightTimestamp = toTimestamp(right.message.timestamp);
  const timestampDelta = leftTimestamp - rightTimestamp;
  const leftSequence = resolveMessageTimelineSequence(left.message);
  const rightSequence = resolveMessageTimelineSequence(right.message);
  if (
    leftSequence !== null &&
    rightSequence !== null &&
    leftSequence !== rightSequence &&
    leftTimestamp > 0 &&
    rightTimestamp > 0 &&
    Math.abs(timestampDelta) <= MAX_CAUSAL_TIMESTAMP_SKEW_MS
  ) {
    return leftSequence - rightSequence;
  }
  return timestampDelta !== 0 ? timestampDelta : left.index - right.index;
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

/**
 * Preserve timestamp-anchored user turns while using causal sequence for small in-turn clock
 * inversions. Sequence values reset when a native provider session is resumed and are therefore
 * not globally comparable across follow-ups.
 */
export const sortMessagesByCausalOrder = (messages: SessionMessage[]): SessionMessage[] => {
  const entries = messages.map((message, index) => ({ message, index }));
  const users = entries
    .filter(entry => isUserMessage(entry.message))
    .sort((left, right) => {
      const delta = toTimestamp(left.message.timestamp) - toTimestamp(right.message.timestamp);
      return delta !== 0 ? delta : left.index - right.index;
    });
  if (users.length === 0) {
    return entries.sort(compareWithinTurn).map(entry => entry.message);
  }

  const turnEntries = new Map<number, typeof entries>();
  users.forEach(user => turnEntries.set(user.index, []));
  const prefix: typeof entries = [];
  let precedingUser: (typeof users)[number] | null = null;
  for (const entry of entries) {
    if (isUserMessage(entry.message)) {
      precedingUser = entry;
      continue;
    }
    const eventTimestamp = toTimestamp(entry.message.timestamp);
    const precedingTimestamp = precedingUser ? toTimestamp(precedingUser.message.timestamp) : 0;
    const eventSequence = resolveMessageTimelineSequence(entry.message);
    const precedingSequence = precedingUser
      ? resolveMessageTimelineSequence(precedingUser.message)
      : null;
    const causallyFollowsSkewedUser =
      precedingUser !== null &&
      eventTimestamp > 0 &&
      precedingTimestamp > 0 &&
      eventTimestamp < precedingTimestamp &&
      precedingTimestamp - eventTimestamp <= MAX_EVENT_BEFORE_USER_SKEW_MS &&
      eventSequence !== null &&
      precedingSequence !== null &&
      eventSequence > precedingSequence;
    let owner = causallyFollowsSkewedUser || eventTimestamp <= 0 ? precedingUser : null;
    if (!owner && eventTimestamp > 0) {
      owner =
        [...users].reverse().find(user => toTimestamp(user.message.timestamp) <= eventTimestamp) ??
        users.find(
          user =>
            toTimestamp(user.message.timestamp) - eventTimestamp <= MAX_EVENT_BEFORE_USER_SKEW_MS
        ) ??
        null;
    }
    if (!owner) {
      prefix.push(entry);
      continue;
    }
    turnEntries.get(owner.index)?.push(entry);
  }

  return [
    ...prefix.sort(compareWithinTurn).map(entry => entry.message),
    ...users.flatMap(user => [
      user.message,
      ...(turnEntries.get(user.index) ?? [])
        .sort(compareWithinTurn)
        .map(entry => entry.message),
    ]),
  ];
};
