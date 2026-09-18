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

  it('treats the device home route as an incomplete chat entry', () => {
    expect(matchRemoteRoute('/employees/device_123')).toMatchObject({
      matched: true,
      routeId: 'deviceHome',
      page: 'new-chat',
      sessionId: null,
      deviceId: 'device_123',
      workspaceId: null,
    });
  });

  it('extracts device params from generated device routes only', () => {
    expect(extractRemoteDeviceRouteParams('/employees/device_123/desktop')).toBeNull();
    expect(extractRemoteDeviceRouteParams('/chats/session_789')).toBeNull();
    expect(extractRemoteDeviceRouteParams('/employees/device_123/chats')).toEqual({
      deviceId: 'device_123',
      workspaceId: null,
    });
    expect(
      extractRemoteDeviceRouteParams('/employees/device_123/workspaces/workspace_456/chats')
    ).toBeNull();
  });

  it('builds generated device routes', () => {
    expect(buildRemoteBrowserRoutePath('deviceHome', { employeeId: 'device_123' })).toBe(
      '/employees/device_123'
    );
    expect(buildRemoteBrowserRoutePath('deviceChat', { employeeId: 'device_123' })).toBe(
      '/employees/device_123/chats'
    );
    expect(
      buildRemoteBrowserRoutePath('deviceChatSession', {
        employeeId: 'device_123',
        sessionId: 'session_789',
      })
    ).toBe('/employees/device_123/chats/session_789');
  });

  it('treats generated browser routes as canonical remote routes', () => {
    expect(matchRemoteRoute('/employees/device_123').matched).toBe(true);
    expect(matchRemoteRoute('/employees/device_123/desktop').matched).toBe(false);
    expect(matchRemoteRoute('/employees/device_123/terminal').matched).toBe(false);
    expect(matchRemoteRoute('/employees/device_123/chats').matched).toBe(true);
    expect(matchRemoteRoute('/employees/device_123/workspaces/workspace_456').matched).toBe(false);
    expect(matchRemoteRoute('/employees/device_123/workspaces/workspace_456/chats').matched).toBe(
      false
    );
    expect(matchRemoteRoute('/employees/device_123/chats/session_789')).toMatchObject({
      matched: true,
      routeId: 'deviceChatSession',
      page: 'chat',
      sessionId: 'session_789',
      employeeId: 'device_123',
      deviceId: 'device_123',
      workspaceId: null,
    });
    expect(matchRemoteRoute('/remote-access/workspaces').matched).toBe(false);
  });
});
