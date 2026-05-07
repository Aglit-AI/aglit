import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import {
  extractRemoteDeviceRouteParams,
  isRemoteAccessShellPath,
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

  it('extracts device params from generated device routes only', () => {
    expect(extractRemoteDeviceRouteParams('/devices/device_123/computer')).toEqual({
      deviceId: 'device_123',
      workspaceId: null,
    });
    expect(extractRemoteDeviceRouteParams('/chats/session_789')).toBeNull();
    expect(
      extractRemoteDeviceRouteParams('/devices/device_123/workspaces/workspace_456/chats')
    ).toBeNull();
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

  it('treats generated browser routes as canonical remote routes', () => {
    expect(matchRemoteRoute('/devices/device_123').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/computer').matched).toBe(true);
    expect(matchRemoteRoute('/devices/device_123/workspaces/workspace_456/chats').matched).toBe(
      false
    );
    expect(matchRemoteRoute('/remote-access/workspaces').matched).toBe(false);
  });

  it('treats the public remote workspace entry path as a remote shell entry route', () => {
    expect(isRemoteAccessShellPath('/remote-access/workspaces')).toBe(true);
    expect(isRemoteAccessShellPath('/remote-access/workspaces/demo')).toBe(true);
    expect(isRemoteAccessShellPath('/devices/device_123')).toBe(false);
  });
});
