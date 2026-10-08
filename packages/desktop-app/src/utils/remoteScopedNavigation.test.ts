jest.mock('../components/employeeChatLinkNavigation', () => ({ openWindowedEmployeeChat: jest.fn() }));
import { openWindowedEmployeeChat } from '../components/employeeChatLinkNavigation';
import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';

import { parseRemoteRouteFromWindow, useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteWorkspaceSelectionStore } from '../stores/remoteWorkspaceSelectionStore';

jest.mock('../config/api-auth-storage', () => ({
  readMetaContent: jest.fn(() => null),
}));

jest.mock('../config/api', () => ({
  buildCanonicalRemoteDeviceViewPath: (deviceId: string, view: string) =>
    `/employees/${deviceId}/${view}`,
  buildRemoteAccessViewPath: (
    deviceId: string,
    options?: { page?: string; sessionId?: string | null }
  ) => {
    if (options?.page === 'tasks') {
      return `/employees/${deviceId}/tasks`;
    }
    if (options?.page === 'chat' && options.sessionId) {
      return `/employees/${deviceId}/chats/${options.sessionId}`;
    }
    return `/employees/${deviceId}/chats`;
  },
  buildRemoteBrowserRoutePath: (routeName: string, params: Record<string, string>) => {
    if (routeName === 'deviceChatSession') {
      return `/employees/${params.employeeId ?? params.deviceId}/chats/${params.sessionId}`;
    }
    if (routeName === 'deviceChat') {
      return `/employees/${params.employeeId ?? params.deviceId}/chats`;
    }
    return `/employees/${params.employeeId ?? params.deviceId}`;
  },
}));

import {
  navigateToRemoteScopedChatSession,
  readPreferredRemoteChatDesktopSnapshot,
  readPreferredRemoteChatSurface,
  setPreferredRemoteChatSurface,
  setPreferredRemoteChatDesktopSnapshot,
  syncRemoteScopedUrlForView,
} from './remoteScopedNavigation';

describe('navigateToRemoteScopedChatSession', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/employees/device_demo/chats');
    useRemoteRouteStore.getState().hydrateFromLocation();
    useRemoteWorkspaceSelectionStore.setState({
      deviceId: 'device_demo',
      primaryAgentId: 'ws_demo-primary-assistant',
      primaryAgentName: 'Demo Assistant',
      source: 'workspace',
    });
  });

  it('opens ordinary programmatic chat navigation in a window without replacing the route', () => {
    navigateToRemoteScopedChatSession('recent-chat', { deviceId: 'other-device' });
    expect(openWindowedEmployeeChat).toHaveBeenCalledWith('other-device', 'recent-chat');
    expect(window.location.pathname).toBe('/employees/device_demo/chats');
  });

  it.each([393, 720])('opens the exact recent chat full-size at width %s without a floating window', width => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    jest.mocked(openWindowedEmployeeChat).mockClear();
    try {
      navigateToRemoteScopedChatSession('recent-chat', { deviceId: 'other-device', agentId: 'employee-agent' });
      expect(window.location.pathname).toBe('/employees/other-device/chats/recent-chat');
      expect(useRemoteRouteStore.getState()).toMatchObject({ view: 'chat', sessionId: 'recent-chat', deviceId: 'other-device', sessionInitAgentId: 'employee-agent' });
      expect(openWindowedEmployeeChat).not.toHaveBeenCalled();
    } finally { Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth }); }
  });

  it('opens a device-only recent chat before workspace metadata has hydrated', () => {
    useRemoteRouteStore.setState({  });
    useRemoteWorkspaceSelectionStore.setState({  });
    navigateToRemoteScopedChatSession('recent-chat', { deviceId: 'device_demo', fullScreen: true });
    expect(window.location.pathname).toBe('/employees/device_demo/chats/recent-chat');
    expect(useRemoteRouteStore.getState().sessionId).toBe('recent-chat');
  });

  it('does not route another device recent chat into the selected team', () => {
    useRemoteRouteStore.setState({  });
    navigateToRemoteScopedChatSession('other-chat', { deviceId: 'other-device', fullScreen: true });
    expect(window.location.pathname).toBe('/employees/other-device/chats/other-chat');
    expect(window.location.search).toBe('');
  });

  it('preserves a real workspace assistant agent id in route state without adding it to the URL', () => {
    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      fullScreen: true,
      agentId: 'ws_demo-primary-assistant',
    });

    expect(window.location.pathname).toBe('/employees/device_demo/chats/session_demo');
    expect(parseRemoteRouteFromWindow().deviceId).toBe('device_demo');
    expect(window.location.search).toBe('');
    expect(new URLSearchParams(window.location.search).has('agentId')).toBe(false);
    expect(useRemoteRouteStore.getState().sessionInitAgentId).toBe('ws_demo-primary-assistant');
  });

  it('strips root-agent from workspace-scoped chat URLs', () => {
    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      fullScreen: true,
      agentId: ROOT_AGENT_ID,
    });

    expect(window.location.pathname).toBe('/employees/device_demo/chats/session_demo');
    expect(parseRemoteRouteFromWindow().deviceId).toBe('device_demo');
    expect(window.location.search).toBe('');
    expect(new URLSearchParams(window.location.search).has('agentId')).toBe(false);
    expect(useRemoteRouteStore.getState().agentId).toBeNull();
    expect(useRemoteRouteStore.getState().sessionInitAgentId).toBe(ROOT_AGENT_ID);
  });

  it('uses synced workspace selection when the current route is device-scoped', () => {
    window.history.replaceState({}, '', '/devices/device_demo/chats');
    useRemoteRouteStore.getState().hydrateFromLocation();
    useRemoteWorkspaceSelectionStore.setState({
      deviceId: 'device_demo',
      primaryAgentId: 'ws_demo-primary-assistant',
      primaryAgentName: 'Demo Assistant',
      source: 'workspace',
    });

    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      fullScreen: true,
      agentId: 'ws_demo-primary-assistant',
    });

    expect(window.location.pathname).toBe('/employees/device_demo/chats/session_demo');
    expect(useRemoteRouteStore.getState().deviceId).toBe('device_demo');
    expect(useRemoteRouteStore.getState().sessionId).toBe('session_demo');
  });

  it('does not erase a concrete workspace chat session during remote view sync', () => {
    window.history.replaceState({}, '', '/employees/device_demo/chats/session_demo');
    useRemoteRouteStore.getState().hydrateFromLocation();

    syncRemoteScopedUrlForView('new-chat');

    expect(window.location.pathname).toBe('/employees/device_demo/chats/session_demo');
    expect(useRemoteRouteStore.getState().view).toBe('chat');
    expect(useRemoteRouteStore.getState().sessionId).toBe('session_demo');
  });

  it('hydrates a concrete workspace chat session when view sync runs before the store catches up', () => {
    window.history.replaceState({}, '', '/employees/device_demo/chats/session_demo');

    syncRemoteScopedUrlForView('new-chat');

    expect(window.location.pathname).toBe('/employees/device_demo/chats/session_demo');
    expect(useRemoteRouteStore.getState().deviceId).toBe('device_demo');
    expect(useRemoteRouteStore.getState().deviceId).toBe('device_demo');
    expect(useRemoteRouteStore.getState().view).toBe('chat');
    expect(useRemoteRouteStore.getState().sessionId).toBe('session_demo');
  });

  it('retains more than three desktop snapshot frames for smooth chat transitions', () => {
    const frames = Array.from({ length: 10 }, (_, index) => ({
      type: 'visual' as const,
      path: `aglit-ai://session/sessions/session_demo/desktop/frame-${index}.png`,
      timestamp: index,
    }));

    setPreferredRemoteChatDesktopSnapshot('session_demo', {
      streamId: 'desktop',
      appId: 'desktop',
      appName: 'Desktop',
      windowId: 'display-1',
      windowName: 'Display 1',
      sessionId: 'session_demo',
      agentId: 'aglit-agle-agent',
      status: 'active',
      updatedAt: new Date(0).toISOString(),
      frames,
    });

    expect(readPreferredRemoteChatDesktopSnapshot('session_demo')?.frames).toHaveLength(10);
  });
});

describe('remote chat surface preference', () => {
  it('can clear a desktop preference when launching a mobile text chat', () => {
    setPreferredRemoteChatSurface('mobile_surface_qa', 'desktop');
    expect(readPreferredRemoteChatSurface('mobile_surface_qa')).toBe('desktop');
    setPreferredRemoteChatSurface('mobile_surface_qa', null);
    expect(readPreferredRemoteChatSurface('mobile_surface_qa')).toBeNull();
  });
});
