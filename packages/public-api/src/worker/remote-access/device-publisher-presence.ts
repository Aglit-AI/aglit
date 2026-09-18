export type DevicePublisherPresence = {
  deviceId: string;
  streamId: string;
  realtimeSessionId: string;
  videoTrackName: string;
  leaseExpiresAt: string;
  inputChannelMode?: 'per-viewer';
  cursorDataChannelName?: string;
};

const asNonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * Never trust a device-reported deviceId. Drop any publisher that does not
 * match the already-authorized route device and stream.
 */
export const sanitizeDevicePublisherPresence = (
  payload: unknown,
  expectedDeviceId: string,
  expectedStreamId: string
): DevicePublisherPresence[] => {
  if (!payload || typeof payload !== 'object') return [];
  const publishers = (payload as { publishers?: unknown }).publishers;
  if (!Array.isArray(publishers)) return [];
  const accepted: DevicePublisherPresence[] = [];
  for (const item of publishers) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const deviceId = asNonEmptyString(record.deviceId);
    const streamId = asNonEmptyString(record.streamId);
    const realtimeSessionId = asNonEmptyString(record.realtimeSessionId);
    const videoTrackName = asNonEmptyString(record.videoTrackName);
    const leaseExpiresAt = asNonEmptyString(record.leaseExpiresAt);
    if (
      !deviceId ||
      !streamId ||
      !realtimeSessionId ||
      !videoTrackName ||
      !leaseExpiresAt ||
      deviceId !== expectedDeviceId ||
      streamId !== expectedStreamId
    ) {
      continue;
    }
    if (!Number.isFinite(Date.parse(leaseExpiresAt)) || Date.parse(leaseExpiresAt) <= Date.now()) {
      continue;
    }
    accepted.push({
      deviceId,
      streamId,
      realtimeSessionId,
      videoTrackName,
      leaseExpiresAt,
      ...(record.inputChannelMode === 'per-viewer' ? { inputChannelMode: 'per-viewer' } : {}),
      ...(asNonEmptyString(record.cursorDataChannelName)
        ? { cursorDataChannelName: asNonEmptyString(record.cursorDataChannelName)! }
        : {}),
    });
  }
  return accepted;
};
