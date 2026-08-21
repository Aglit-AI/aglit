import type { CloudflareRealtimeSessionRecord } from '../cloudflare-realtime-sfu';

export const DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID = 'display-1';

export type RealtimeSourceAuthorization =
  | { allowed: true }
  | {
      allowed: false;
      code: 'source_missing' | 'source_scope_mismatch' | 'source_self_reference';
      retryable: boolean;
      status: 403 | 409;
    };

const normalizedStreamId = (record: CloudflareRealtimeSessionRecord): string =>
  record.streamId?.trim() || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;

export const sameRealtimeTransportScope = (
  left: CloudflareRealtimeSessionRecord,
  right: CloudflareRealtimeSessionRecord
): boolean =>
  left.deviceId.trim() === right.deviceId.trim() &&
  normalizedStreamId(left) === normalizedStreamId(right);

export const authorizeRealtimeDataChannelSource = (input: {
  source: CloudflareRealtimeSessionRecord | null;
  subscriber: CloudflareRealtimeSessionRecord;
}): RealtimeSourceAuthorization => {
  const { source, subscriber } = input;
  if (!source) {
    // Cloudflare KV is eventually consistent across colos. A newly created viewer
    // may not be visible to the signed publisher's next request yet.
    return { allowed: false, code: 'source_missing', retryable: true, status: 409 };
  }
  if (source.realtimeSessionId === subscriber.realtimeSessionId) {
    return { allowed: false, code: 'source_self_reference', retryable: false, status: 403 };
  }
  const expectedSourceRole = subscriber.participantRole === 'viewer' ? 'publisher' : 'viewer';
  if (
    source.participantRole !== expectedSourceRole ||
    !sameRealtimeTransportScope(source, subscriber)
  ) {
    return { allowed: false, code: 'source_scope_mismatch', retryable: false, status: 403 };
  }
  return { allowed: true };
};
