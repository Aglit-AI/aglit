import fs from 'node:fs';
import path from 'node:path';

describe('legacy desktop WebRTC host lifecycle', () => {
  const mainSource = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8');
  const forwarderSource = fs.readFileSync(
    path.join(__dirname, 'remote-desktop-webrtc-request-forwarder.ts'),
    'utf8'
  );

  it('keeps a dedicated unthrottled host renderer alive for managed generations', () => {
    expect(mainSource).toContain('let remoteDesktopHostWindow: any = null');
    expect(mainSource).toContain('return `${normalizedBase}/?aglitRemoteDesktopHost=1`');
    expect(mainSource).toContain('backgroundThrottling: false');
    expect(mainSource).toContain('await ensureRemoteDesktopHostWindow(loadedOrigin)');
  });

  it('throttles the hidden product shell unless explicitly overridden', () => {
    expect(mainSource).toContain(
      'parseBoolEnv(process.env.AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN, false)'
    );
    expect(mainSource).toContain('backgroundThrottling: !disableBackgroundThrottling');
  });

  it('keeps local/dev and managed runtimes from revealing the product window', () => {
    expect(mainSource).toContain('shouldSuppressLocalProductShellReveal');
    expect(mainSource).toContain("logMacDockState('app:activate:hidden-runtime')");
    expect(mainSource).toContain('app:second-instance:hidden-runtime');
  });

  it('loads the host with the restored preload signaling bridge', () => {
    expect(mainSource).toContain("preload: path.join(__dirname, 'preload.js')");
    expect(mainSource).toContain("'remote-desktop:webrtc-list-pending-sessions'");
    expect(mainSource).toContain("'remote-desktop:webrtc-set-host-answer'");
  });

  it('forwards in-process WebRTC requests to the isolated host renderer', () => {
    expect(mainSource).toContain('createRemoteDesktopWebRtcRequestForwarder');
    expect(mainSource).toContain('remoteDesktopWebRtcRequestForwarder.start()');
    expect(forwarderSource).toContain("'remote-desktop:webrtc-request'");
    expect(forwarderSource).toContain('subscribeRemoteDesktopWebRtcRequest');
    expect(forwarderSource).toContain('subscribeRemoteDesktopWebRtcRequestProcessFallback');
  });
});
