import fs from 'node:fs';
import path from 'node:path';

const mainSource = fs.readFileSync(path.resolve(__dirname, './main.ts'), 'utf8');
const rendererMainSource = fs.readFileSync(path.resolve(__dirname, '../src/main.tsx'), 'utf8');

describe('isolated remote desktop host window startup', () => {
  it('waits for an eligible provider heartbeat before accepting the renderer', () => {
    expect(mainSource).toContain('return `${normalizedBase}/?aglitRemoteDesktopHost=1`');
    expect(rendererMainSource).toContain(
      "startupSearchParams.get('aglitRemoteDesktopHost') === '1'"
    );
    expect(mainSource).toContain("document.getElementById('aglit-remote-desktop-host-debug')");
    expect(mainSource).toContain('probe.hostEligible && probe.pendingPollScheduled');
    expect(mainSource).toContain(
      "console.log('[RemoteDesktopWebRtc] Isolated host renderer ready'"
    );
  });

  it('reloads once and destroys a host window that never registers polling', () => {
    expect(mainSource).toContain('REMOTE_DESKTOP_HOST_RENDERER_LOAD_ATTEMPTS = 2');
    expect(mainSource).toContain('attempt <= REMOTE_DESKTOP_HOST_RENDERER_LOAD_ATTEMPTS');
    expect(mainSource).toContain('remoteDesktopHostWindow.destroy();');
    expect(mainSource).toContain('remoteDesktopHostWindow = null;');
    expect(mainSource).toContain('Isolated WebRTC host renderer did not become ready');
  });

  it('keeps the hidden host renderer distinguishable from user-facing app windows', () => {
    expect(mainSource).toContain("remoteDesktopHostWindow.on('page-title-updated'");
    expect(mainSource).toContain('event.preventDefault();');
    expect(mainSource).toContain("setTitle('Aglit Remote Desktop Host')");
  });

  it('pushes viewer offers to the isolated host immediately', () => {
    expect(mainSource).toContain('createRemoteDesktopWebRtcRequestForwarder');
    expect(mainSource).toContain('remoteDesktopWebRtcRequestForwarder.start()');
    expect(mainSource).toContain('remoteDesktopWebRtcRequestForwarder.flush()');
    expect(mainSource).toContain("from './remote-desktop-webrtc-request-forwarder'");
  });
});
