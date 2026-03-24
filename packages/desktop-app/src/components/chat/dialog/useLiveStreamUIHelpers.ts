import type { LiveStream } from '@aglit-ai/types';

const LAST_ACTIVE_STREAM_STORAGE_PREFIX = 'aglit:last-live-stream:';
export const WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX = 1024;

export const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
};

const normalizeNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export { normalizeNonEmptyString };

export const resolveStreamEntryRecency = (entry: LiveStream): number => {
  if (
    typeof entry.latestAnnotationTimestamp === 'number' &&
    Number.isFinite(entry.latestAnnotationTimestamp)
  ) {
    return entry.latestAnnotationTimestamp;
  }
  if (entry.annotations && entry.annotations.length > 0) {
    const latestAnnotation = entry.annotations[entry.annotations.length - 1];
    if (latestAnnotation && typeof latestAnnotation.timestamp === 'number') {
      return latestAnnotation.timestamp;
    }
  }
  if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) {
    return entry.updatedAt;
  }
  if (typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)) {
    return entry.timestamp;
  }
  if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
    return entry.createdAt;
  }
  return 0;
};

export function resolveOpenStreamState(
  streamId: string,
  liveStreams: Array<Pick<LiveStream, 'streamId'>>
): { activeStreamId: string | null; pendingStreamId: string | null } {
  const streamExists = liveStreams.some(stream => stream.streamId === streamId);
  if (streamExists) {
    return { activeStreamId: streamId, pendingStreamId: null };
  }
  return { activeStreamId: null, pendingStreamId: streamId };
}

export function resolvePendingStreamActivation(
  pendingStreamId: string | null,
  liveStreams: Array<Pick<LiveStream, 'streamId'>>
): string | null {
  if (!pendingStreamId) {
    return null;
  }
  const streamExists = liveStreams.some(stream => stream.streamId === pendingStreamId);
  return streamExists ? pendingStreamId : null;
}

export function getPersistedLastLiveStreamId(sessionId: string | null | undefined): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const normalizedSessionId = normalizeNonEmptyString(sessionId);
  if (!normalizedSessionId) {
    return null;
  }
  try {
    const value = window.localStorage.getItem(
      `${LAST_ACTIVE_STREAM_STORAGE_PREFIX}${normalizedSessionId}`
    );
    const normalized = normalizeNonEmptyString(value);
    return normalized ?? null;
  } catch {
    return null;
  }
}

export function persistLastLiveStreamId(
  sessionId: string | null | undefined,
  streamId: string | null | undefined
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const normalizedSessionId = normalizeNonEmptyString(sessionId);
  const normalizedStreamId = normalizeNonEmptyString(streamId);
  if (!normalizedSessionId || !normalizedStreamId) {
    return;
  }
  try {
    window.localStorage.setItem(
      `${LAST_ACTIVE_STREAM_STORAGE_PREFIX}${normalizedSessionId}`,
      normalizedStreamId
    );
  } catch {
    // Ignore storage write failures.
  }
}
