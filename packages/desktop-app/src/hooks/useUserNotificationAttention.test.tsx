import { renderHook, waitFor } from '@testing-library/react';

import { useUserNotificationAttention } from './useUserNotificationAttention';

const invoke = jest.fn();
jest.mock('../lib/publicApiClient', () => ({
  createDesktopPublicApiClient: () => ({ invoke: (...args: unknown[]) => invoke(...args) }),
}));

test('delivers another employee chat from the authenticated user audit without push', async () => {
  const listener = jest.fn();
  window.addEventListener('aglit:task-notification', listener);
  invoke.mockResolvedValue({
    notifications: [{
      id: 'audit-1',
      type: 'task_created',
      title: 'Brian created task DEMO-10',
      body: 'Arkansas portal QA',
      createdAt: new Date().toISOString(),
      attention: {
        agentId: 'brian-agent',
        sessionId: 'brian-session',
        deviceId: 'brian-device',
        workspaceId: 'demo-workspace',
      },
    }],
  });

  const { unmount } = renderHook(() => useUserNotificationAttention(true));
  await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
  expect(invoke).toHaveBeenCalledWith('/users/me/push/notifications', { limit: 1 });
  expect(invoke).toHaveBeenCalledWith('/users/me/push/notifications', { limit: 100 });
  expect((listener.mock.calls[0]?.[0] as CustomEvent).detail).toMatchObject({
    type: 'task_created',
    data: {
      eventId: 'audit-1',
      agentId: 'brian-agent',
      sessionId: 'brian-session',
      deviceId: 'brian-device',
      workspaceId: 'demo-workspace',
    },
  });
  unmount();
  window.removeEventListener('aglit:task-notification', listener);
});
