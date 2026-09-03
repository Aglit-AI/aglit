import {
  isDedicatedRemoteDesktopHostPath,
  isDefaultSelfViewerSessionId,
  isIsolatedRemoteDesktopHostRenderer,
} from './remoteDesktopSessionIds';

describe('isDefaultSelfViewerSessionId', () => {
  it('detects legacy default self-viewer session ids', () => {
    expect(isDefaultSelfViewerSessionId('remote-desktop-host')).toBe(true);
    expect(isDefaultSelfViewerSessionId('stream-only-default-device-root-agent')).toBe(true);
    expect(
      isDefaultSelfViewerSessionId(
        'stream-only-workspace-default-device-session-default-device-root-agent'
      )
    ).toBe(true);
  });

  it('allows explicitly scoped remote stream sessions', () => {
    expect(
      isDefaultSelfViewerSessionId(
        'stream-only-5c380cb04542b8c3a1d56ae108cd7c7d-6274c588cc041450-aglit-agle-agent'
      )
    ).toBe(false);
    expect(isDefaultSelfViewerSessionId('afa1dd29-9d3d-4386-8500-5bfd5b68030a')).toBe(false);
  });
});

describe('isDedicatedRemoteDesktopHostPath', () => {
  it('matches the dedicated host namespace with or without a trailing slash', () => {
    expect(isDedicatedRemoteDesktopHostPath('/remote-desktop-host')).toBe(true);
    expect(isDedicatedRemoteDesktopHostPath('/remote-desktop-host/')).toBe(true);
    expect(isDedicatedRemoteDesktopHostPath('/remote-desktop-host/chats/session')).toBe(true);
  });

  it('does not match normal app routes', () => {
    expect(isDedicatedRemoteDesktopHostPath('/')).toBe(false);
    expect(isDedicatedRemoteDesktopHostPath('/chats/session')).toBe(false);
  });
});

describe('isIsolatedRemoteDesktopHostRenderer', () => {
  it('matches the hidden host query and dedicated host paths', () => {
    expect(
      isIsolatedRemoteDesktopHostRenderer({
        pathname: '/',
        search: '?aglitRemoteDesktopHost=1',
      })
    ).toBe(true);
    expect(isIsolatedRemoteDesktopHostRenderer({ pathname: '/remote-desktop-host' })).toBe(true);
    expect(isIsolatedRemoteDesktopHostRenderer({ pathname: '/host-remote-desktop' })).toBe(true);
  });

  it('does not match ordinary product windows', () => {
    expect(isIsolatedRemoteDesktopHostRenderer({ pathname: '/', search: '' })).toBe(false);
    expect(isIsolatedRemoteDesktopHostRenderer({ pathname: '/chats/session' })).toBe(false);
    expect(isIsolatedRemoteDesktopHostRenderer(null)).toBe(false);
  });
});
