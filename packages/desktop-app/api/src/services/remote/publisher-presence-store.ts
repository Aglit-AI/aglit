export type PublisherPresenceRecord = {
  deviceId: string;
  streamId: string;
  realtimeSessionId: string;
  videoTrackName: string;
  leaseExpiresAt: string;
  inputChannelMode?: 'per-viewer';
  cursorDataChannelName?: string;
};

const leases = new Map<string, PublisherPresenceRecord>();
const listeners = new Set<() => void>();

const notifyPublisherPresenceListeners = (): void => {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Presence listeners must not break lease writes.
    }
  }
};

export const subscribePublisherPresence = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const leaseKey = (deviceId: string, streamId: string): string => `${deviceId}\u001f${streamId}`;

export const rememberPublisherPresence = (record: PublisherPresenceRecord): void => {
  const deviceId = record.deviceId.trim();
  const streamId = record.streamId.trim();
  const realtimeSessionId = record.realtimeSessionId.trim();
  const videoTrackName = record.videoTrackName.trim();
  if (!deviceId || !streamId || !realtimeSessionId || !videoTrackName) return;
  if (!Number.isFinite(Date.parse(record.leaseExpiresAt))) return;
  leases.set(leaseKey(deviceId, streamId), {
    deviceId,
    streamId,
    realtimeSessionId,
    videoTrackName,
    leaseExpiresAt: record.leaseExpiresAt,
    ...(record.inputChannelMode === 'per-viewer' ? { inputChannelMode: 'per-viewer' } : {}),
    ...(record.cursorDataChannelName?.trim()
      ? { cursorDataChannelName: record.cursorDataChannelName.trim() }
      : {}),
  });
  notifyPublisherPresenceListeners();
};

export const forgetPublisherPresence = (deviceId: string, streamId: string): void => {
  leases.delete(leaseKey(deviceId.trim(), streamId.trim()));
  notifyPublisherPresenceListeners();
};

export const listLivePublisherPresence = (
  streamId?: string,
  now = Date.now()
): PublisherPresenceRecord[] => {
  const wantedStream = streamId?.trim();
  const live: PublisherPresenceRecord[] = [];
  for (const record of [...leases.values()]) {
    if (Date.parse(record.leaseExpiresAt) <= now) {
      leases.delete(leaseKey(record.deviceId, record.streamId));
      continue;
    }
    if (wantedStream && record.streamId !== wantedStream) continue;
    live.push(record);
  }
  return live;
};

export const resetPublisherPresenceForTests = (): void => {
  leases.clear();
  listeners.clear();
};
