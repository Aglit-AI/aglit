import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';

import { navigateToRemoteScopedChatSession } from './remoteScopedNavigation';

describe('navigateToRemoteScopedChatSession', () => {
  beforeEach(() => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo&deviceId=device_demo&surface=new-chat'
    );
  });

  it('preserves a real workspace assistant agent id in the chat URL', () => {
    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      agentId: 'ws_demo-primary-assistant',
    });

    const params = new URLSearchParams(window.location.search);
    expect(params.get('surface')).toBe('chat');
    expect(params.get('sessionId')).toBe('session_demo');
    expect(params.get('agentId')).toBe('ws_demo-primary-assistant');
  });

  it('strips root-agent from workspace-scoped chat URLs', () => {
    navigateToRemoteScopedChatSession('session_demo', {
      mode: 'chat',
      agentId: ROOT_AGENT_ID,
    });

    const params = new URLSearchParams(window.location.search);
    expect(params.get('surface')).toBe('chat');
    expect(params.get('sessionId')).toBe('session_demo');
    expect(params.has('agentId')).toBe(false);
  });
});
