import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import {
  extractRemoteWorkspaceRouteParams,
  isRemoteWorkspaceEntryPath,
  matchRemoteRoute,
} from './remote-route-paths';

describe('remote route paths', () => {
  it('matches the personal device home route', () => {
    expect(matchRemoteRoute('/devices/device_123')).toMatchObject({
      matched: true,
      routeId: 'deviceHome',
      page: 'home',
      sessionId: null,
      deviceId: 'device_123',
      workspaceId: null,
    });
  });

  it('matches the workspace chat session route', () => {
    expect(
      matchRemoteRoute('/devices/device_123/workspaces/workspace_456/chats/session_789')
    ).toMatchObject({
      matched: true,
      routeId: 'workspaceChatSession',
      page: 'chat',
      sessionId: 'session_789',
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
  });

  it('matches workspace-scoped computer and terminal routes', () => {
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/computer')).toMatchObject(
      {
        matched: true,
        routeId: 'workspaceComputer',
        page: 'computer',
        sessionId: null,
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
      }
    );
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/terminal')).toMatchObject(
      {
        matched: true,
        routeId: 'workspaceTerminal',
        page: 'terminal',
        sessionId: null,
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
      }
    );
  });

  it('extracts workspace params from canonical workspace routes only', () => {
    expect(
      extractRemoteWorkspaceRouteParams('/devices/device_123/workspaces/workspace_456/chats')
    ).toEqual({
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
    expect(extractRemoteWorkspaceRouteParams('/chats/session_789')).toBeNull();
  });

  it('builds generated device routes', () => {
    expect(buildRemoteBrowserRoutePath('deviceHome', { deviceId: 'device_123' })).toBe(
      '/devices/device_123'
    );
    expect(buildRemoteBrowserRoutePath('deviceComputer', { deviceId: 'device_123' })).toBe(
      '/devices/device_123/computer'
    );
    expect(buildRemoteBrowserRoutePath('deviceTerminal', { deviceId: 'device_123' })).toBe(
      '/devices/device_123/terminal'
    );
  });

  it('builds generated workspace routes', () => {
    expect(
      buildRemoteBrowserRoutePath('workspaceDashboard', {
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
      })
    ).toBe('/devices/device_123/workspaces/workspace_456/dashboard');
    expect(
      buildRemoteBrowserRoutePath('workspaceChatSession', {
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
        sessionId: 'session_789',
      })
    ).toBe('/devices/device_123/workspaces/workspace_456/chats/session_789');
    expect(
      buildRemoteBrowserRoutePath('workspaceComputer', {
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
      })
    ).toBe('/devices/device_123/workspaces/workspace_456/computer');
    expect(
      buildRemoteBrowserRoutePath('workspaceTerminal', {
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
      })
    ).toBe('/devices/device_123/workspaces/workspace_456/terminal');
  });

  it('treats generated browser routes as canonical remote routes', () => {
    expect(matchRemoteRoute('/devices/device_123').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/computer').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/chats').matched).toBe(
      true
    );
    expect(matchRemoteRoute('/remote-access/workspaces').matched).toBe(false);
  });

  it('treats the public remote workspace entry path as a remote shell entry route', () => {
    expect(isRemoteWorkspaceEntryPath('/remote-access/workspaces')).toBe(true);
    expect(isRemoteWorkspaceEntryPath('/remote-access/workspaces/demo')).toBe(true);
    expect(isRemoteWorkspaceEntryPath('/devices/device_123')).toBe(false);
  });
});
