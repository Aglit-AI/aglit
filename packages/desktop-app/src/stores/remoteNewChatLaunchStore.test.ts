/** @jest-environment jsdom */
/// <reference types="jest" />

import { getRetryableLaunchDraft, useRemoteNewChatLaunchStore } from './remoteNewChatLaunchStore';

describe('getRetryableLaunchDraft', () => {
  it('does not turn a dispatched prompt into a follow-up draft', () => {
    expect(
      getRetryableLaunchDraft({ dispatchState: 'dispatching', message: 'check CPU once' })
    ).toBe('');
    expect(getRetryableLaunchDraft(null)).toBe('');
  });

  it('preserves a failed launch for explicit retry', () => {
    expect(getRetryableLaunchDraft({ dispatchState: 'retryable', message: 'check CPU once' })).toBe(
      'check CPU once'
    );
  });
});

describe('remoteNewChatLaunchStore', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-19T00:00:00Z'));
    window.sessionStorage.clear();
    useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });
  });

  afterEach(() => jest.useRealTimers());

  it('restores pending launch data from sessionStorage after store state is reset', () => {
    useRemoteNewChatLaunchStore.getState().setPendingLaunch({
      sessionId: 'session-1',
      agentId: 'agent-1',
      workspaceId: 'workspace-1',
      message: 'hello from mobile',
      attachments: null,
      clientMessageId: 'remote-new-chat-session-1',
      dispatchState: 'retryable',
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

for (const source of ['memory', 'persisted cache'] as const) {
  it(`expires a warmed ${source} launch without replaying it`, () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-19T00:00:00Z'));
    window.sessionStorage.clear();
    useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });
    try {
      const store = useRemoteNewChatLaunchStore.getState();
      store.setPendingLaunch({
        sessionId: 'expiry',
        agentId: 'agent',
        workspaceId: null,
        message: 'do work',
        clientMessageId: 'launch-expiry',
        dispatchState: 'retryable',
        createdAt: Date.now(),
      });
      if (source === 'persisted cache')
        useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });
      expect(store.peekLaunch('expiry')?.message).toBe('do work');
      jest.advanceTimersByTime(5 * 60 * 1000 + 1);
      expect(store.peekLaunch('expiry')).toBeNull();
      expect(store.consumeLaunch('expiry')).toBeNull();
      expect(window.sessionStorage.getItem('aglit:remote-new-chat-launch:expiry')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
}
