import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';

import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { navigateToRemoteScopedChatSession } from './remoteScopedNavigation';

describe('navigateToRemoteScopedChatSession', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/devices/device_demo/workspaces/ws_demo/chats');
    useRemoteRouteStore.getState().hydrateFromLocation();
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
});
