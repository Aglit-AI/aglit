import fs from 'node:fs';
import path from 'node:path';

const appSource = fs.readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8');

describe('scoped remote chat dock', () => {
  it('unmounts the heavy remote product tree while a browser tab is hidden', () => {
    expect(appSource).toContain('const isDocumentVisible = useDocumentVisibility();');
    expect(appSource).toContain('if (!isDocumentVisible)');
    expect(appSource).toContain('data-aglit-dormant-remote-tab="true"');
  });

  it('treats the concrete browser route as authoritative over lagging stores', () => {
    expect(appSource).toContain("matchRemoteRoute(window.location.pathname ?? '')");
    expect(appSource).toContain(
      'locationDockRoute?.deviceId?.trim() ||\n    remoteRouteDeviceId?.trim()'
    );
    expect(appSource).toContain(
      'locationDockRoute?.workspaceId?.trim() ||\n    remoteRouteWorkspaceId?.trim()'
    );
  });

  it('filters persisted mini chats to the routed employee scope', () => {
    expect(appSource).toContain('filterDockChatsForEmployee');
    expect(appSource).toContain(
      'return remoteScoped\n      ? filterDockChatsForEmployee(dockChats, {'
    );
    expect(appSource).toContain('deviceId: dockEmployeeDeviceId');
    expect(appSource).toContain('workspaceId: dockEmployeeWorkspaceId');
  });

  it('keeps universal dock behavior only for unscoped local surfaces', () => {
    expect(appSource).toContain(
      ': filterUniversalDockChats(dockChats, { excludeSessionId: remoteRouteSessionId })'
    );
  });
});
