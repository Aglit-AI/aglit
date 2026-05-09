import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import { extractRemoteDeviceRouteParams, matchRemoteRoute } from './remote-route-paths';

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

  it('extracts device params from generated device routes only', () => {
    expect(extractRemoteDeviceRouteParams('/devices/device_123/computer')).toEqual({
      deviceId: 'device_123',
      workspaceId: null,
    });
    expect(
      extractRemoteDeviceRouteParams('/devices/device_123/workspaces/workspace_456/computer')
    ).toEqual({
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
    expect(extractRemoteDeviceRouteParams('/chats/session_789')).toBeNull();
    expect(extractRemoteDeviceRouteParams('/devices/device_123/chats')).toEqual({
      deviceId: 'device_123',
      workspaceId: null,
    });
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
    expect(
      buildRemoteBrowserRoutePath('deviceWorkspaceComputer', {
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
      })
    ).toBe('/devices/device_123/workspaces/workspace_456/computer');
    expect(buildRemoteBrowserRoutePath('deviceChat', { deviceId: 'device_123' })).toBe(
      '/devices/device_123/chats'
    );
    expect(
      buildRemoteBrowserRoutePath('deviceChatSession', {
        deviceId: 'device_123',
        sessionId: 'session_789',
      })
    ).toBe('/devices/device_123/chats/session_789');
  });

  it('treats generated browser routes as canonical remote routes', () => {
    expect(matchRemoteRoute('/devices/device_123').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/computer').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/computer')).toMatchObject({
      matched: true,
      routeId: 'deviceWorkspaceComputer',
      page: 'computer',
      sessionId: null,
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
    expect(matchRemoteRoute('/devices/device_123/chats').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/chats/session_789')).toMatchObject({
      matched: true,
      routeId: 'deviceChatSession',
      page: 'chat',
      sessionId: 'session_789',
      deviceId: 'device_123',
    });
    expect(matchRemoteRoute('/remote-access/workspaces').matched).toBe(false);
  });
});
