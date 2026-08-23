import {
  CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS,
  KEYBOARD_INPUT_MAX_AGE_MS,
  RELIABLE_INPUT_MAX_AGE_MS,
  getRemoteDesktopInputMaxAgeMs,
  isCloudflareRealtimeControlPlaneFailure,
  nextExactViewerInputAttachAction,
  pruneTimedOutReliableInputAcks,
  shouldDisposeCloudflareRealtimeInputOnControlFailure,
  shouldReconnectCloudflareRealtimeOnIceDisconnected,
  shouldReconnectOnInputHostSilence,
  shouldReplaceCloudflareRealtimeMediaSession,
  shouldReplacePersistentPublisherSessionOnInputAttachFailure,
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
  ])('replaces the media session when %s', reason => {
    expect(shouldReplaceCloudflareRealtimeMediaSession(reason)).toBe(true);
  });

  it.each([
    'input-ack-timeout',
    'input-control-ready-timeout',
    'input-heartbeat-timeout',
    'input-heartbeat-send-failed',
  ])('keeps decoded video when %s', reason => {
    expect(shouldReplaceCloudflareRealtimeMediaSession(reason)).toBe(false);
  });

  it('reconnects when the host has been silent even if the DataChannel still says open', () => {
    expect(shouldReconnectOnInputHostSilence({ hostSilentForMs: 5_999 })).toBe(false);
    expect(shouldReconnectOnInputHostSilence({ hostSilentForMs: 6_000 })).toBe(true);
    expect(shouldReconnectOnInputHostSilence({ hostSilentForMs: null })).toBe(false);
  });

  it('replaces the publisher session when SFU rejects input DataChannel attach', () => {
    expect(
      shouldReplacePersistentPublisherSessionOnInputAttachFailure(
        new Error(
          'Managed-device Realtime request failed (502): Cloudflare Realtime SFU rejected the operation.'
        )
      )
    ).toBe(true);
    expect(
      shouldReplacePersistentPublisherSessionOnInputAttachFailure(
        new Error(
          'Managed-device Realtime request failed (502): Cloudflare Realtime did not return a valid numeric ID for every requested DataChannel.'
        )
      )
    ).toBe(true);
    expect(
      shouldReplacePersistentPublisherSessionOnInputAttachFailure(
        new Error('DataChannel source is not visible yet. Retry the same viewer session.')
      )
    ).toBe(false);
    expect(
      nextExactViewerInputAttachAction({
        error: new Error('Cloudflare Realtime SFU rejected the operation.'),
        publisherReplacementsUsed: 0,
      })
    ).toBe('replace-publisher-session');
    expect(
      nextExactViewerInputAttachAction({
        error: new Error('Cloudflare Realtime SFU rejected the operation.'),
        publisherReplacementsUsed: 2,
      })
    ).toBe('fail');
    expect(
      nextExactViewerInputAttachAction({
        error: new Error('source_datachannel_not_ready'),
        publisherReplacementsUsed: 0,
      })
    ).toBe('retry-attach');
  });

  it('keeps keystrokes long enough to drain behind hover on the shared DataChannel', () => {
    expect(getRemoteDesktopInputMaxAgeMs('click')).toBe(RELIABLE_INPUT_MAX_AGE_MS);
    expect(getRemoteDesktopInputMaxAgeMs('type')).toBe(KEYBOARD_INPUT_MAX_AGE_MS);
    expect(getRemoteDesktopInputMaxAgeMs('key')).toBe(KEYBOARD_INPUT_MAX_AGE_MS);
    expect(getRemoteDesktopInputMaxAgeMs('move')).toBe(Number.POSITIVE_INFINITY);
  });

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
    expect(
      shouldDisposeCloudflareRealtimeInputOnControlFailure('input-control-ready-timeout')
    ).toBe(false);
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
