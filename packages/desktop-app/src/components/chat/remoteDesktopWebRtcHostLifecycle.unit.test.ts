import {
  BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS,
  BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_ACTIVE,
  BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_COLD_IDLE,
  BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_HIDDEN,
  BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_WARM_IDLE,
  resolveRemoteDesktopPeerPinReleaseState,
  resolveWebRtcDiscoveryPollDelayMs,
  shouldHandlePushedRemoteDesktopWebRtcRequest,
} from './remoteDesktopWebRtcHostLifecycle';

describe('resolveRemoteDesktopPeerPinReleaseState', () => {
  it('keeps the runtime generation pinned during recoverable disconnects', () => {
    expect(resolveRemoteDesktopPeerPinReleaseState({ connectionState: 'disconnected' })).toBeNull();
    expect(resolveRemoteDesktopPeerPinReleaseState({ connectionState: 'connected' })).toBeNull();
  });

  it('releases the pin after the disconnect grace expires', () => {
    expect(
      resolveRemoteDesktopPeerPinReleaseState({
        connectionState: 'disconnected',
        disconnectedGraceExpired: true,
      })
    ).toBe('disconnected');
  });

  it.each(['failed', 'closed'] as const)('releases the pin immediately for %s peers', state => {
    expect(resolveRemoteDesktopPeerPinReleaseState({ connectionState: state })).toBe(state);
  });
});

describe('shouldHandlePushedRemoteDesktopWebRtcRequest', () => {
  it('lets the isolated host accept any chat session', () => {
    expect(
      shouldHandlePushedRemoteDesktopWebRtcRequest({
        isIsolatedHost: true,
        mountedSessionId: null,
        requestChatSessionId: 'chat-session-1',
      })
    ).toBe(true);
    expect(
      shouldHandlePushedRemoteDesktopWebRtcRequest({
        isIsolatedHost: true,
        mountedSessionId: 'remote-desktop-host',
        requestChatSessionId: 'chat-session-1',
      })
    ).toBe(true);
  });

  it('keeps product-window hosts scoped to their mounted chat session', () => {
    expect(
      shouldHandlePushedRemoteDesktopWebRtcRequest({
        isIsolatedHost: false,
        mountedSessionId: 'chat-session-1',
        requestChatSessionId: 'chat-session-2',
      })
    ).toBe(false);
    expect(
      shouldHandlePushedRemoteDesktopWebRtcRequest({
        isIsolatedHost: false,
        mountedSessionId: 'chat-session-1',
        requestChatSessionId: 'chat-session-1',
      })
    ).toBe(true);
  });
});

describe('resolveWebRtcDiscoveryPollDelayMs', () => {
  it('keeps the isolated hidden host on the active poll', () => {
    expect(
      resolveWebRtcDiscoveryPollDelayMs({
        hasActiveHosts: false,
        isIsolatedHost: true,
        visibilityState: 'hidden',
        emptyDiscoveryPollCount: 24,
      })
    ).toBe(BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_ACTIVE);
  });

  it('uses the hidden interval only for non-isolated idle hosts', () => {
    expect(
      resolveWebRtcDiscoveryPollDelayMs({
        hasActiveHosts: false,
        isIsolatedHost: false,
        visibilityState: 'hidden',
        emptyDiscoveryPollCount: 0,
      })
    ).toBe(BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_HIDDEN);
  });

  it('backs off visible idle polling', () => {
    expect(
      resolveWebRtcDiscoveryPollDelayMs({
        hasActiveHosts: false,
        isIsolatedHost: false,
        visibilityState: 'visible',
        emptyDiscoveryPollCount: 0,
      })
    ).toBe(BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS);
    expect(
      resolveWebRtcDiscoveryPollDelayMs({
        hasActiveHosts: false,
        isIsolatedHost: false,
        visibilityState: 'visible',
        emptyDiscoveryPollCount: 4,
      })
    ).toBe(BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_WARM_IDLE);
    expect(
      resolveWebRtcDiscoveryPollDelayMs({
        hasActiveHosts: false,
        isIsolatedHost: false,
        visibilityState: 'visible',
        emptyDiscoveryPollCount: 12,
      })
    ).toBe(BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_COLD_IDLE);
  });
});
