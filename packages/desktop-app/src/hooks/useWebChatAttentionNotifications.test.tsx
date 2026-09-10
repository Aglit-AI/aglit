import { act, renderHook } from '@testing-library/react';
import { useWebChatAttentionNotifications } from './useWebChatAttentionNotifications';

const openAttentionChat = jest.fn();
jest.mock('../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ openAttentionChat }) },
}));

test('opens an employee chat while viewing its manager, retaining the employee scope', () => {
  openAttentionChat.mockClear();
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({
    enabled: true, deviceId: 'manager', workspaceId: 'team',
  }));
  const dispatch = (workspaceId: string) => act(() => window.dispatchEvent(new CustomEvent('aglit:task-notification', {
    detail: { type: 'task_created', data: { agentId: 'employee-agent', agentName: 'Employee',
      sessionId: 'employee-chat', taskId: 'task', deviceId: 'employee', workspaceId,
      createdAt: new Date().toISOString() } },
  })));
  dispatch('other-team');
  expect(openAttentionChat).not.toHaveBeenCalled();
  dispatch('team');
  expect(openAttentionChat).toHaveBeenCalledWith(expect.objectContaining({
    deviceId: 'employee', workspaceId: 'team', sessionId: 'employee-chat', agentId: 'employee-agent',
  }), expect.anything());
  unmount();
});
