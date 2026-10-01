import fs from 'node:fs';
import path from 'node:path';

const appSource = fs.readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8');
const chatPageSource = fs.readFileSync(
  path.resolve(__dirname, './pages/RemoteChatPage.tsx'),
  'utf8'
);

describe('scoped remote chat dock', () => {
  it('keeps the remote product tree mounted while a browser tab is hidden', () => {
    expect(appSource).not.toContain('data-aglit-dormant-remote-tab="true"');
    expect(appSource).not.toContain('if (!isDocumentVisible)');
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

  it('keeps opened chats visible across employee switches', () => {
    expect(appSource).not.toContain('filterDockChatsForEmployee');
    expect(appSource).toContain(
      '() => filterUniversalDockChats(dockChats, { excludeSessionId: remoteRouteSessionId })'
    );
  });

  it('retains the same authorized dock while an employee workspace bootstraps', () => {
    expect(appSource).toContain("remote.status === 'authenticated' || remote.status === 'booting'");
    expect(appSource).toContain('remote.remoteAuthenticated &&');
    expect(appSource).toContain('{retainedChatDock}');
    expect(appSource).toContain(
      '{!remoteScoped ? <UniversalChatDock accountScopeKey={dockAccountScopeKey} /> : null}'
    );
    expect(appSource).toContain("if (remote.status === 'needs_2fa')");
    expect(appSource).toContain("if (remote.status === 'error')");
    expect(appSource).toContain("if (remote.status !== 'authenticated')");
  });
  it('retains the authenticated active chat before the employee route changes', () => {
    expect(chatPageSource).toContain('resolveAuthenticatedSwitchChat({');
    expect(chatPageSource).toContain(
      'window.addEventListener(REMOTE_ROUTE_CHANGED_EVENT, onRouteChange)'
    );
    expect(chatPageSource).toContain('retainChatOnEmployeeSwitch(');
    expect(chatPageSource).toContain(
      'openChat(chat, { authenticatedOwner: retained.authenticatedOwner })'
    );
  });
});
