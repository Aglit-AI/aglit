/** @jest-environment jsdom */
/// <reference types="jest" />

import { useRemoteNewChatLaunchStore } from './remoteNewChatLaunchStore';

describe('remoteNewChatLaunchStore', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });
  });

  it('restores pending launch data from sessionStorage after store state is reset', () => {
    useRemoteNewChatLaunchStore.getState().setPendingLaunch({
      sessionId: 'session-1',
      agentId: 'agent-1',
      workspaceId: 'workspace-1',
      message: 'hello from mobile',
      attachments: null,
      createdAt: Date.now(),
    });

    useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });

    const launch = useRemoteNewChatLaunchStore.getState().consumeLaunch('session-1');

    expect(launch).toMatchObject({
      sessionId: 'session-1',
      agentId: 'agent-1',
      workspaceId: 'workspace-1',
      message: 'hello from mobile',
    });
    expect(useRemoteNewChatLaunchStore.getState().peekLaunch('session-1')).toBeNull();
    expect(window.sessionStorage.getItem('aglit:remote-new-chat-launch:session-1')).toBeNull();
  });
});
