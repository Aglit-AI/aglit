import { describe, expect, it, jest } from '@jest/globals';
jest.mock('../config/mobileRuntimeConfig', () => ({
  getRemoteSurfaceHostUrl: () => 'https://console.aglit.app',
}));
import { buildMobileRemoteChatPath, buildMobileRemoteSurfaceUrl } from './mobileRemoteRoutes';

describe('mobile routes without workspace selection', () => {
  it('opens new and existing device chats without inventing an agent', () => {
    for (const sessionId of [undefined, 'saved-chat']) {
      const path = buildMobileRemoteChatPath('', { deviceId: 'employee-device', sessionId, mode: 'voice' });
      const url = new URL(path, 'https://console.aglit.app');
      expect(url.pathname).toBe('/employees/employee-device/chats' + (sessionId ? '/saved-chat' : ''));
      expect(url.searchParams.get('mode')).toBe('voice');
      expect(url.searchParams.has('workspaceId')).toBe(false);
      expect(url.searchParams.has('agentId')).toBe(false);
    }
  });
  it('retains explicit chat owner and one-time notification context', () => {
    const url = new URL(buildMobileRemoteChatPath('employee', {
      deviceId: 'device', sessionId: 'chat', audit: true, loginToken: 'test-login', context: 'Follow up',
    }), 'https://console.aglit.app');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      agentId: 'employee', audit: '1', loginToken: 'test-login', context: 'Follow up', client: 'mobile',
    });
    expect(url.searchParams.has('workspaceId')).toBe(false);
  });
  it('opens computer and terminal surfaces with the selected device alone', () => {
    for (const surface of ['computer', 'terminal'] as const) {
      const url = new URL(buildMobileRemoteSurfaceUrl({ deviceId: 'device', surface }));
      expect(url.pathname).toBe('/employees/device/chats');
      expect(url.searchParams.has('workspaceId')).toBe(false);
      expect(url.searchParams.get('embed')).toBe('mobile');
    }
  });
});