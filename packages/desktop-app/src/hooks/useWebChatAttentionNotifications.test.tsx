import { act, renderHook } from '@testing-library/react';
import { useWebChatAttentionNotifications } from './useWebChatAttentionNotifications';

const openAttentionChat = jest.fn();
const navigateToRemoteScopedChatSession = jest.fn();
const setCurrentView = jest.fn();
jest.mock('../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ openAttentionChat }) },
}));
jest.mock('../stores/pageStore', () => ({
  usePageStore: { getState: () => ({ setCurrentView }) },
}));
jest.mock('../utils/remoteScopedNavigation', () => ({
  navigateToRemoteScopedChatSession: (...args: unknown[]) =>
    navigateToRemoteScopedChatSession(...args),
}));

test('opens an employee chat while viewing another workspace, retaining the event scope', () => {
  openAttentionChat.mockClear();
  openAttentionChat.mockReturnValue('opened');
  navigateToRemoteScopedChatSession.mockClear();
  setCurrentView.mockClear();
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({
    enabled: true, deviceId: 'manager', workspaceId: 'team',
  }));
  const dispatch = (workspaceId: string) => act(() => window.dispatchEvent(new CustomEvent('aglit:task-notification', {
    detail: { type: 'task_created', data: { agentId: 'employee-agent', agentName: 'Employee',
      sessionId: 'employee-chat', taskId: 'task', deviceId: 'employee', workspaceId,
      createdAt: new Date().toISOString() } },
  })));
  dispatch('other-team');
  expect(openAttentionChat).toHaveBeenCalledWith(expect.objectContaining({
    deviceId: 'employee', workspaceId: 'other-team', sessionId: 'employee-chat', agentId: 'employee-agent', minimized: false,
  }), expect.anything());
  expect(navigateToRemoteScopedChatSession).toHaveBeenCalledWith('employee-chat', {
    agentId: 'employee-agent', deviceId: 'employee', workspaceId: 'other-team', mode: 'text',
  });
  expect(setCurrentView).toHaveBeenCalledWith('new-chat');
  unmount();
});

test('expands resumed task chats with a new event key while keeping replay keys stable', () => {
  openAttentionChat.mockClear();
  openAttentionChat.mockReturnValue('opened');
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({
    enabled: true, deviceId: 'employee', workspaceId: 'team',
  }));
  const now = Date.now();
  const dispatch = (createdAt: number) => act(() => window.dispatchEvent(new CustomEvent('aglit:task-notification', {
    detail: { type: 'task_chat_ready', data: {
      agentId: 'employee-agent', sessionId: 'existing-chat', taskRunId: 'existing-run',
      taskId: 'task', deviceId: 'employee', workspaceId: 'team',
      createdAt: new Date(createdAt).toISOString(),
    } },
  })));
  dispatch(now - 1000);
  dispatch(now - 1000);
  dispatch(now);
  expect(openAttentionChat).toHaveBeenCalledTimes(3);
  const [initial, replay, resumed] = openAttentionChat.mock.calls;
  expect(initial[1].eventKey).toBe(replay[1].eventKey);
  expect(resumed[1].eventKey).not.toBe(initial[1].eventKey);
  expect(resumed[0]).toEqual(expect.objectContaining({ sessionId: 'existing-chat', minimized: false }));
  unmount();
});
