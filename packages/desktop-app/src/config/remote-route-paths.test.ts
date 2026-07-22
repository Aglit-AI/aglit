import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import {
  extractRemoteDeviceRouteParams,
  isRemoteBrowserRoutePath,
  matchRemoteRoute,
} from './remote-route-paths';

describe('remote route paths', () => {
  it('matches the top-level Tasks route', () => {
    expect(isRemoteBrowserRoutePath('/tasks')).toBe(true);
    expect(matchRemoteRoute('/tasks')).toMatchObject({
      matched: true,
      routeId: 'tasks',
      page: 'tasks',
      sessionId: null,
      deviceId: null,
      workspaceId: null,
    });
  });

  it('treats the legacy device home route as an incomplete chat entry', () => {
    expect(matchRemoteRoute('/devices/device_123')).toMatchObject({
      matched: true,
      routeId: 'deviceHome',
      page: 'new-chat',
      sessionId: null,
      deviceId: 'device_123',
      workspaceId: null,
    });
  });

  it('extracts device params from generated device routes only', () => {
    expect(extractRemoteDeviceRouteParams('/devices/device_123/desktop')).toBeNull();
    expect(
      extractRemoteDeviceRouteParams('/devices/device_123/workspaces/workspace_456/desktop')
    ).toBeNull();
    expect(extractRemoteDeviceRouteParams('/chats/session_789')).toBeNull();
    expect(extractRemoteDeviceRouteParams('/devices/device_123/chats')).toEqual({
      deviceId: 'device_123',
      workspaceId: null,
    });
    expect(
      extractRemoteDeviceRouteParams('/devices/device_123/workspaces/workspace_456/chats')
    ).toEqual({
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
  });

  it('builds generated device routes', () => {
    expect(buildRemoteBrowserRoutePath('deviceHome', { deviceId: 'device_123' })).toBe(
      '/devices/device_123'
    );
    expect(buildRemoteBrowserRoutePath('deviceChat', { deviceId: 'device_123' })).toBe(
      '/devices/device_123/chats'
    );
    expect(
      buildRemoteBrowserRoutePath('deviceWorkspaceChat', {
        deviceId: 'device_123',
        workspaceId: 'workspace_456',
      })
    ).toBe('/devices/device_123/workspaces/workspace_456/chats');
    expect(
      buildRemoteBrowserRoutePath('deviceChatSession', {
        deviceId: 'device_123',
        sessionId: 'session_789',
      })
    ).toBe('/devices/device_123/chats/session_789');
  });

  it('treats generated browser routes as canonical remote routes', () => {
    expect(matchRemoteRoute('/devices/device_123').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/desktop').matched).toBe(false);
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/desktop').matched).toBe(
      false
    );
    expect(matchRemoteRoute('/devices/device_123/terminal').matched).toBe(false);
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/terminal').matched).toBe(
      false
    );
    expect(matchRemoteRoute('/devices/device_123/chats').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456')).toMatchObject({
      matched: true,
      routeId: 'deviceWorkspaceHome',
      page: 'new-chat',
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/chats')).toMatchObject({
      matched: true,
      routeId: 'deviceWorkspaceChat',
      page: 'new-chat',
      sessionId: null,
      deviceId: 'device_123',
      workspaceId: 'workspace_456',
    });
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
