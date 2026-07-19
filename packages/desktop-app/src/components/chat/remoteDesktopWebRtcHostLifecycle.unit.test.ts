import { resolveRemoteDesktopPeerPinReleaseState } from './remoteDesktopWebRtcHostLifecycle';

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
