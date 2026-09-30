import { normalizePrimaryDesktopViewerStreamId } from './useWebRtcLiveStreamViewerHelpers';
jest.mock('../../../config/api', () => ({}));

import {
  buildWebRtcViewerTargetKey,
  scheduleWebRtcViewerStart,
  WEBRTC_IDLE_STOP_GRACE_MS,
  getWebRtcViewerStopDelay,
  isWebRtcViewerTransportAuthReady,
  shouldBypassWebRtcActiveReconnectCooldown,
  shouldKeepWebRtcViewerActive,
  shouldPrimeRemoteSessionAuth,
  shouldReconnectWebRtcAfterConnectedInputStall,
  shouldReconnectWebRtcOnForegroundDespiteConnectedVideo,
  shouldRebuildWebRtcViewerOnForeground,
  shouldReconnectWebRtcAfterInputChannelLoss,
  shouldReconnectWebRtcAfterMediaStall,
  shouldMonitorWebRtcMediaProgress,
  shouldRunWebRtcViewerReconnect,
  shouldUseCloudflareRealtimeDesktopFanout,
  shouldUseCloudflareRealtimeInputTransport,
} from './useWebRtcLiveStreamViewerHelpers';

describe('getWebRtcViewerStopDelay', () => {
  it('keeps the viewer alive briefly when the target clears', () => {
    expect(getWebRtcViewerStopDelay('viewer-target-cleared')).toBe(WEBRTC_IDLE_STOP_GRACE_MS);
  });

  it('keeps the viewer alive briefly when the session idles out', () => {
    expect(getWebRtcViewerStopDelay('viewer-disabled')).toBe(WEBRTC_IDLE_STOP_GRACE_MS);
  });

  it('stops immediately for explicit target switches', () => {
    expect(getWebRtcViewerStopDelay('viewer-target-changed')).toBe(0);
  });
});

describe('WebRTC viewer visibility lifecycle', () => {
  it('deactivates every hidden viewer, including remote web tabs', () => {
    expect(
      shouldKeepWebRtcViewerActive({ visibilityState: 'hidden', mobileState: undefined })
    ).toBe(false);
    expect(
      shouldKeepWebRtcViewerActive({ visibilityState: 'visible', mobileState: 'background' })
    ).toBe(false);
    expect(
      shouldKeepWebRtcViewerActive({ visibilityState: 'visible', mobileState: undefined })
    ).toBe(true);
  });

  it('does not run reconnect work while hidden', () => {
    expect(shouldRunWebRtcViewerReconnect({ visibilityState: 'hidden' })).toBe(false);
  });

  it('runs reconnect work in a hidden tab with an explicit automation activity lease', () => {
    expect(shouldRunWebRtcViewerReconnect({ visibilityState: 'hidden', clientActive: true })).toBe(
      true
    );
    expect(shouldRunWebRtcViewerReconnect({ visibilityState: 'hidden', clientActive: false })).toBe(
      false
    );
  });

  it('allows the foreground lifecycle to recover only when needed', () => {
    expect(shouldRunWebRtcViewerReconnect({ visibilityState: 'visible' })).toBe(true);
  });

  it('never bypasses reconnect cooldown from the one-second Cloudflare poll', () => {
    expect(shouldBypassWebRtcActiveReconnectCooldown({ hasPeer: false, hasSessionId: false })).toBe(
      false
    );
    expect(shouldBypassWebRtcActiveReconnectCooldown({ hasPeer: true, hasSessionId: true })).toBe(
      false
    );
  });
});

describe('WebRTC media-stall recovery', () => {
  it('does not classify browser-throttled hidden video as stalled media', () => {
    expect(shouldMonitorWebRtcMediaProgress('hidden')).toBe(false);
    expect(shouldMonitorWebRtcMediaProgress('visible')).toBe(true);
  });

  it('keeps a connected live screen track instead of reconnecting a static desktop', () => {
    expect(
      shouldReconnectWebRtcAfterMediaStall({
        connectionState: 'connected',
        mediaTransportStalled: false,
        mediaTrackReadyState: 'live',
      })
    ).toBe(false);
  });

  it('reconnects when the peer or media track is no longer healthy', () => {
    expect(
      shouldReconnectWebRtcAfterMediaStall({
        connectionState: 'disconnected',
        mediaTrackReadyState: 'live',
      })
    ).toBe(true);
    expect(
      shouldReconnectWebRtcAfterMediaStall({
        connectionState: 'connected',
        mediaTrackReadyState: 'ended',
      })
    ).toBe(true);
  });

  it('keeps a connected live peer when inbound media statistics are flat', () => {
    expect(
      shouldReconnectWebRtcAfterMediaStall({
        connectionState: 'connected',
        mediaTrackReadyState: 'live',
        mediaTransportStalled: true,
      })
    ).toBe(false);
  });
});

describe('WebRTC input-channel recovery', () => {
  it('reconnects the whole viewer when deploy survival leaves media connected without input', () => {
    expect(
      shouldReconnectWebRtcAfterInputChannelLoss({
        peerConnectionState: 'connected',
        reliableChannelState: 'closed',
        volatileChannelState: 'open',
      })
    ).toBe(true);
  });

  it('keeps a viewer whose media and both input channels are ready', () => {
    expect(
      shouldReconnectWebRtcAfterInputChannelLoss({
        peerConnectionState: 'connected',
        reliableChannelState: 'open',
        volatileChannelState: 'open',
      })
    ).toBe(false);
  });

  it('does not restart a peer that is already closed', () => {
    expect(
      shouldReconnectWebRtcAfterInputChannelLoss({
        peerConnectionState: 'closed',
        reliableChannelState: 'closed',
        volatileChannelState: 'closed',
      })
    ).toBe(false);
  });

  it('preserves transiently disconnected media after backgrounding', () => {
    expect(
      shouldRebuildWebRtcViewerOnForeground({
        missingViewer: false,
        brokenViewer: false,
        inputDeadDespiteVideo: false,
        disconnectedAfterBackground: true,
        hasUnavailableState: false,
      })
    ).toBe(false);
    expect(
      shouldRebuildWebRtcViewerOnForeground({
        missingViewer: false,
        brokenViewer: false,
        inputDeadDespiteVideo: false,
        disconnectedAfterBackground: false,
        hasUnavailableState: false,
      })
    ).toBe(false);
  });

  it('does not rebuild a live desktop because input heartbeat or host pings go quiet', () => {
    expect(
      shouldReconnectWebRtcOnForegroundDespiteConnectedVideo({
        inputReadyState: 'connecting',
      })
    ).toBe(false);
    expect(
      shouldReconnectWebRtcOnForegroundDespiteConnectedVideo({
        inputReadyState: 'open',
        hostSilentForMs: 6_000,
      })
    ).toBe(false);
    expect(
      shouldReconnectWebRtcAfterConnectedInputStall({
        connected: true,
        inputReadyState: 'connecting',
        connectedForMs: 5_000,
      })
    ).toBe(false);
    expect(
      shouldReconnectWebRtcAfterConnectedInputStall({
        connected: true,
        inputReadyState: 'open',
        connectedForMs: 1_000,
        hostSilentForMs: 6_000,
      })
    ).toBe(false);
  });
});

describe('Cloudflare desktop fanout selection', () => {
  it('uses explicit device and workspace scope without relying on hydrated browser state', () => {
    expect(
      shouldUseCloudflareRealtimeDesktopFanout({
        captureSpeakerAudio: false,
        deviceId: 'device_demo',
        streamId: 'display-1',
        streamType: 'desktop',
        viewerMicrophoneEnabled: false,
        workspaceId: 'workspace_demo',
      })
    ).toBe(true);
  });

  it('keeps bidirectional audio on the direct transport until fanout supports it', () => {
    expect(
      shouldUseCloudflareRealtimeDesktopFanout({
        captureSpeakerAudio: true,
        deviceId: 'device_demo',
        streamId: 'display-1',
        streamType: 'desktop',
        viewerMicrophoneEnabled: false,
        workspaceId: 'workspace_demo',
      })
    ).toBe(false);
  });

  it('does not expose the fanout input transport while its control plane is disabled', () => {
    expect(shouldUseCloudflareRealtimeInputTransport({ controlPlaneEnabled: false })).toBe(false);
    expect(shouldUseCloudflareRealtimeInputTransport({ controlPlaneEnabled: true })).toBe(true);
  });

  it('allows public-auth Cloudflare viewers to start before runtime auth hydration', () => {
    expect(
      isWebRtcViewerTransportAuthReady({
        canUseCloudflareRealtimePublicAuth: true,
        remoteRuntimeAuthReady: false,
      })
    ).toBe(true);
  });

  it('keeps direct WebRTC blocked until runtime auth is ready', () => {
    expect(
      isWebRtcViewerTransportAuthReady({
        canUseCloudflareRealtimePublicAuth: false,
        remoteRuntimeAuthReady: false,
      })
    ).toBe(false);
  });
});

describe('remote viewer auth priming', () => {
  it('primes workspace-scoped viewers before their first encrypted signaling response', () => {
    expect(
      shouldPrimeRemoteSessionAuth({
        isScopedRemoteChat: true,
        primedSessionId: null,
        sessionId: 'session_demo',
      })
    ).toBe(true);
  });

  it('does not repeat priming after the active viewer session was validated', () => {
    expect(
      shouldPrimeRemoteSessionAuth({
        isScopedRemoteChat: true,
        primedSessionId: 'session_demo',
        sessionId: 'session_demo',
      })
    ).toBe(false);
  });

  it('validates stored public auth instead of treating its presence as readiness', () => {
    expect(
      shouldPrimeRemoteSessionAuth({
        isScopedRemoteChat: true,
        primedSessionId: null,
        sessionId: 'session_demo',
      })
    ).toBe(true);
  });
});

describe('buildWebRtcViewerTargetKey', () => {
  it.each(['workspaceId', 'agentId'] as const)('changes when only %s changes', field => {
    const scope = {
      shouldUseDedicatedWebRtc: true,
      workspaceId: 'workspace_a',
      agentId: 'agent_a',
      deviceId: 'device_a',
      sessionId: 'session_a',
      streamId: 'display-1',
      streamType: 'desktop' as const,
    };
    const first = buildWebRtcViewerTargetKey(scope);
    const switched = buildWebRtcViewerTargetKey({ ...scope, [field]: 'other_owner' });
    expect(switched).not.toBe(first);
    expect(buildWebRtcViewerTargetKey({ ...scope })).toBe(first);
  });

  it('ignores presentation-only fields that can change during stream hydration', () => {
    const stableKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'stream_demo',
      streamType: 'browser',
      windowId: 'window_demo',
      browserInteractionWindowId: 'window_demo',
      browserTabId: 7,
      desktopDisplayId: null,
    });

    const keyAfterTitleHydration = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'stream_demo',
      streamType: 'browser',
      windowId: 'window_demo',
      browserInteractionWindowId: 'window_demo',
      browserTabId: 7,
      desktopDisplayId: null,
    });

    expect(stableKey).toBe(keyAfterTitleHydration);
  });

  it('changes when the scoped device changes for the same session stream', () => {
    const firstDeviceKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
    });

    const secondDeviceKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_b',
    });

    expect(firstDeviceKey).not.toBe(secondDeviceKey);
  });

  it('keeps local speaker playback out of the viewer target identity', () => {
    const mutedPlaybackKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      desktopDisplayId: 1,
      speakerAudioEnabled: false,
    } as any);

    const enabledPlaybackKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      desktopDisplayId: 1,
      speakerAudioEnabled: true,
    } as any);

    expect(enabledPlaybackKey).toBe(mutedPlaybackKey);
  });

  it('changes when viewer microphone capture changes', () => {
    const microphoneOffKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      viewerMicrophoneEnabled: false,
    });

    const microphoneOnKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      viewerMicrophoneEnabled: true,
    });

    expect(microphoneOnKey).not.toBe(microphoneOffKey);
  });

  it('returns null when dedicated webrtc is not active', () => {
    expect(
      buildWebRtcViewerTargetKey({
        shouldUseDedicatedWebRtc: false,
        sessionId: 'session_demo',
        streamId: 'stream_demo',
        streamType: 'browser',
      })
    ).toBeNull();
  });
});

describe('deferred WebRTC viewer startup', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('retries the same target after an effect cleanup cancels startup', () => {
    const key = { current: null as string | null };
    const timer = { current: null as number | null };
    const start = jest.fn();
    const cleanup = scheduleWebRtcViewerStart('desktop::0', key, timer, start);
    cleanup?.();
    scheduleWebRtcViewerStart('desktop::0', key, timer, start);
    jest.runOnlyPendingTimers();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('does not restart an already launched viewer on effect cleanup', () => {
    const key = { current: null as string | null };
    const timer = { current: null as number | null };
    const start = jest.fn();
    const cleanup = scheduleWebRtcViewerStart('desktop::0', key, timer, start);
    jest.runOnlyPendingTimers();
    cleanup?.();
    scheduleWebRtcViewerStart('desktop::0', key, timer, start);
    jest.runOnlyPendingTimers();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('keeps replacement starts and other viewers independent', () => {
    const key = { current: null as string | null };
    const timer = { current: null as number | null };
    const start = jest.fn();
    const staleCleanup = scheduleWebRtcViewerStart('desktop::0', key, timer, start);
    scheduleWebRtcViewerStart('desktop::1', key, timer, start);
    staleCleanup?.();
    const otherStart = jest.fn();
    scheduleWebRtcViewerStart('desktop::1', { current: null }, { current: null }, otherStart);
    jest.runOnlyPendingTimers();
    expect(start).toHaveBeenCalledTimes(1);
    expect(otherStart).toHaveBeenCalledTimes(1);
  });
});

describe('normalizePrimaryDesktopViewerStreamId', () => {
  it('uses the existing primary publisher for a legacy desktop viewer', () => {
    expect(normalizePrimaryDesktopViewerStreamId('desktop', 'desktop')).toBe('display-1');
    expect(normalizePrimaryDesktopViewerStreamId(' Desktop ', 'desktop', 1)).toBe('display-1');
    expect(normalizePrimaryDesktopViewerStreamId('display-1', 'desktop', 1)).toBe('display-1');
  });
  it('preserves distinct displays and non-desktop sources', () => {
    expect(normalizePrimaryDesktopViewerStreamId('desktop', 'desktop', 2)).toBe('desktop');
    expect(normalizePrimaryDesktopViewerStreamId('display-2', 'desktop', 2)).toBe('display-2');
    expect(normalizePrimaryDesktopViewerStreamId('desktop', 'browser')).toBe('desktop');
    expect(normalizePrimaryDesktopViewerStreamId(null, 'desktop')).toBeNull();
  });
});
