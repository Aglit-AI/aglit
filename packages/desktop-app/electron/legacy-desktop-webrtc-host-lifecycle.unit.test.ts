import fs from 'node:fs';
import path from 'node:path';

describe('legacy desktop WebRTC host lifecycle', () => {
  const mainSource = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8');

  it('keeps a dedicated unthrottled host renderer alive for managed generations', () => {
    expect(mainSource).toContain("let remoteDesktopHostWindow: any = null");
    expect(mainSource).toContain("return `${normalizedBase}/remote-desktop-host`");
    expect(mainSource).toContain('backgroundThrottling: false');
    expect(mainSource).toContain('await ensureRemoteDesktopHostWindow(loadedOrigin)');
  });

  it('loads the host with the restored preload signaling bridge', () => {
    expect(mainSource).toContain("preload: path.join(__dirname, 'preload.js')");
    expect(mainSource).toContain("'remote-desktop:webrtc-list-pending-sessions'");
    expect(mainSource).toContain("'remote-desktop:webrtc-set-host-answer'");
  });
});
