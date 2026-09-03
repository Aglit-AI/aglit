import fs from 'node:fs';
import path from 'node:path';

describe('remote route runtime recovery', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './remoteRouteStore.ts'), 'utf8');

  it('does not allow bootstrap to mount a concrete chat without a session id', () => {
    expect(source).toContain("if (nextState.view === 'chat' && !trimString(nextState.sessionId))");
    expect(source).toContain("view: 'new-chat'");
    expect(source).toContain('sessionId: null');
  });

  it('restores only a same-scope concrete route inside the mobile client', () => {
    expect(source).toContain(
      "const MOBILE_REMOTE_ROUTE_STORAGE_KEY = 'aglit.mobile.remote-route.v1'"
    );
    expect(source).toContain('!detectMobileEmbed()');
    expect(source).toContain('restored.deviceId === parsed.deviceId');
    expect(source).toContain('restored.workspaceId === parsed.workspaceId');
    expect(source).toContain("restored.view === 'new-chat'");
    expect(source).toContain('persistMobileRemoteRoute(nextState)');
    expect(source).toContain("window.addEventListener('aglitMobileBridgeReady'");
    expect(source).toContain("window.addEventListener('aglitMobileBridgeRuntimeUpdated'");
    expect(source).toContain('restoreRouteAfterMobileBridgeReady');
  });
});
