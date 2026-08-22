import {
  CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS,
  isCloudflareRealtimeControlPlaneFailure,
  pruneTimedOutReliableInputAcks,
  shouldDisposeCloudflareRealtimeInputOnControlFailure,
  shouldReconnectCloudflareRealtimeOnIceDisconnected,
  shouldReplaceCloudflareRealtimeMediaSession,
} from './cloudflareRealtimeReconnectPolicy';

describe('Cloudflare Realtime media reconnect policy', () => {
  it.each([
    'peer-connection-failed',
    'peer-connection-disconnected',
    'remote-video-track-ended',
    'reconnect-retry',
    'reconnect-attempt-failed',
    'input-never-opened',
    'input-channel-closed',
    'input-channel-error',
    'input-control-ready-timeout',
  ])('replaces the media session when %s', reason => {
    expect(shouldReplaceCloudflareRealtimeMediaSession(reason)).toBe(true);
  });

  it.each(['input-ack-timeout', 'input-heartbeat-timeout', 'input-heartbeat-send-failed'])(
    'keeps decoded video when %s',
    reason => {
      expect(shouldReplaceCloudflareRealtimeMediaSession(reason)).toBe(false);
    }
  );

  it('classifies input protocol failures as control-plane only', () => {
    expect(isCloudflareRealtimeControlPlaneFailure('input-heartbeat-timeout')).toBe(true);
    expect(isCloudflareRealtimeControlPlaneFailure('peer-connection-failed')).toBe(false);
  });

  it('does not reconnect the publisher or viewer on a brief ICE disconnect', () => {
    expect(shouldReconnectCloudflareRealtimeOnIceDisconnected(0)).toBe(false);
    expect(shouldReconnectCloudflareRealtimeOnIceDisconnected(1_500)).toBe(false);
  });

  it('recovers frozen media after ICE stays disconnected past the grace period', () => {
    expect(
      shouldReconnectCloudflareRealtimeOnIceDisconnected(
        CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS
      )
    ).toBe(true);
    expect(shouldReplaceCloudflareRealtimeMediaSession('peer-connection-disconnected')).toBe(true);
  });

  it('only disposes the input DataChannel when that channel is actually dead', () => {
    expect(shouldDisposeCloudflareRealtimeInputOnControlFailure('input-control-ready-timeout')).toBe(
      false
    );
    expect(shouldDisposeCloudflareRealtimeInputOnControlFailure('input-heartbeat-timeout')).toBe(
      false
    );
    expect(shouldDisposeCloudflareRealtimeInputOnControlFailure('input-channel-closed')).toBe(true);
  });

  it('drops only stale reliable acks so burst typing cannot tear down the stream', () => {
    const pending = new Map<string, number>([
      ['old-click', 1_000],
      ['fresh-key', 4_500],
    ]);

    expect(pruneTimedOutReliableInputAcks(pending, 4_200, 3_000)).toEqual(['old-click']);
    expect([...pending.keys()]).toEqual(['fresh-key']);
  });
});
