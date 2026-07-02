import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';

import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteWorkspaceSelectionStore } from '../stores/remoteWorkspaceSelectionStore';

jest.mock('../config/api-auth-storage', () => ({
  readMetaContent: jest.fn(() => null),
}));

jest.mock('../config/api', () => ({
  buildCanonicalRemoteDeviceViewPath: (deviceId: string, view: string) =>
    `/devices/${deviceId}/${view}`,
  buildRemoteAccessViewPath: (
    deviceId: string,
    workspaceId: string,
    options?: { page?: string; sessionId?: string | null }
  ) => {
    if (options?.page === 'home') {
      return `/devices/${deviceId}/workspaces/${workspaceId}`;
    }
    if (options?.page === 'tasks') {
      return `/devices/${deviceId}/workspaces/${workspaceId}/tasks`;
    }
    if (options?.page === 'chat' && options.sessionId) {
      return `/devices/${deviceId}/workspaces/${workspaceId}/chats/${options.sessionId}`;
    }
    return `/devices/${deviceId}/workspaces/${workspaceId}/chats`;
  },
  buildRemoteBrowserRoutePath: (routeName: string, params: Record<string, string>) => {
    if (routeName === 'deviceChatSession') {
      return `/devices/${params.deviceId}/chats/${params.sessionId}`;
    }
    if (routeName === 'deviceChat') {
      return `/devices/${params.deviceId}/chats`;
    }
    return `/devices/${params.deviceId}`;
  },
}));

import {
  navigateToRemoteScopedChatSession,
  readPreferredRemoteChatDesktopSnapshot,
  setPreferredRemoteChatDesktopSnapshot,
  syncRemoteScopedUrlForView,
} from './remoteScopedNavigation';

describe('navigateToRemoteScopedChatSession', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/devices/device_demo/workspaces/ws_demo/chats');
    useRemoteRouteStore.getState().hydrateFromLocation();
    useRemoteWorkspaceSelectionStore.setState({
      workspaceId: null,
      deviceId: null,
      primaryAgentId: null,
      primaryAgentName: null,
      selectedWorkspaceId: null,
      headerWorkspaceId: null,
      source: 'unknown',
    });
  });

  it('preserves a real workspace assistant agent id in route state without adding it to the URL', () => {
    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      agentId: 'ws_demo-primary-assistant',
    });

    expect(window.location.pathname).toBe(
      '/devices/device_demo/workspaces/ws_demo/chats/session_demo'
    );
    expect(window.location.search).toBe('');
    expect(useRemoteRouteStore.getState().sessionInitAgentId).toBe('ws_demo-primary-assistant');
  });

  it('strips root-agent from workspace-scoped chat URLs', () => {
    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      agentId: ROOT_AGENT_ID,
    });

    expect(window.location.pathname).toBe(
      '/devices/device_demo/workspaces/ws_demo/chats/session_demo'
    );
    expect(window.location.search).toBe('');
    expect(useRemoteRouteStore.getState().agentId).toBeNull();
    expect(useRemoteRouteStore.getState().sessionInitAgentId).toBe(ROOT_AGENT_ID);
  });

  it('uses synced workspace selection when the current route is device-scoped', () => {
    window.history.replaceState({}, '', '/devices/device_demo/chats');
    useRemoteRouteStore.getState().hydrateFromLocation();
    useRemoteWorkspaceSelectionStore.setState({
      workspaceId: 'ws_demo',
      deviceId: 'device_demo',
      primaryAgentId: 'ws_demo-primary-assistant',
      primaryAgentName: 'Demo Assistant',
      selectedWorkspaceId: 'ws_demo',
      headerWorkspaceId: 'ws_demo',
      source: 'workspace',
    });

    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      agentId: 'ws_demo-primary-assistant',
    });

    expect(window.location.pathname).toBe(
      '/devices/device_demo/workspaces/ws_demo/chats/session_demo'
    );
    expect(useRemoteRouteStore.getState().workspaceId).toBe('ws_demo');
    expect(useRemoteRouteStore.getState().sessionId).toBe('session_demo');
  });

  it('does not erase a concrete workspace chat session during remote view sync', () => {
    window.history.replaceState(
      {},
      '',
      '/devices/device_demo/workspaces/ws_demo/chats/session_demo'
    );
    useRemoteRouteStore.getState().hydrateFromLocation();

    syncRemoteScopedUrlForView('new-chat');

    expect(window.location.pathname).toBe(
      '/devices/device_demo/workspaces/ws_demo/chats/session_demo'
    );
    expect(useRemoteRouteStore.getState().view).toBe('chat');
    expect(useRemoteRouteStore.getState().sessionId).toBe('session_demo');
  });

  it('hydrates a concrete workspace chat session when view sync runs before the store catches up', () => {
    window.history.replaceState(
      {},
      '',
      '/devices/device_demo/workspaces/ws_demo/chats/session_demo'
    );

    syncRemoteScopedUrlForView('new-chat');

    expect(window.location.pathname).toBe(
      '/devices/device_demo/workspaces/ws_demo/chats/session_demo'
    );
    expect(useRemoteRouteStore.getState().deviceId).toBe('device_demo');
    expect(useRemoteRouteStore.getState().workspaceId).toBe('ws_demo');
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
