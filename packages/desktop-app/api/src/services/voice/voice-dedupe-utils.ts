type SessionSignal = { signature: string; timestamp: number };

const pruneByTimestamp = <T>(
  map: Map<string, T>,
  now: number,
  getTimestamp: (value: T) => number,
  retentionMs: number
): void => {
  for (const [key, value] of map.entries()) {
    if (now - getTimestamp(value) > retentionMs) {
      map.delete(key);
    }
  }
};

export const shouldEmitWakeWordSignal = (
  map: Map<string, SessionSignal>,
  sessionKey: string,
  signature: string,
  now = Date.now(),
  dedupeWindowMs = 4000,
  retentionMs = 60_000
): boolean => {
  const prior = map.get(sessionKey);
  if (prior && prior.signature === signature && now - prior.timestamp < dedupeWindowMs) {
    return false;
  }

  map.set(sessionKey, { signature, timestamp: now });
  pruneByTimestamp(map, now, value => value.timestamp, retentionMs);
  return true;
};

export const shouldRecordLearningFrameSignature = (
  map: Map<string, number>,
  signature: string,
  now = Date.now(),
  dedupeWindowMs = 30_000,
  retentionMs = 5 * 60_000
): boolean => {
  const lastSeenAt = map.get(signature);
  if (typeof lastSeenAt === 'number' && now - lastSeenAt < dedupeWindowMs) {
    return false;
  }

  map.set(signature, now);
  pruneByTimestamp(map, now, value => value, retentionMs);
  return true;
};
