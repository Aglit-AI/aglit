import { renderHook, waitFor } from '@testing-library/react';

import { useUserNotificationAttention } from './useUserNotificationAttention';

const request = jest.fn();
const readEvents = jest.fn();
jest.mock('../lib/publicApiClient', () => ({
  createDesktopPublicApiClient: () => ({ request: (...args: unknown[]) => request(...args) }),
}));
jest.mock('../utils/notificationEventStream', () => ({
  readNotificationEvents: (...args: unknown[]) => readEvents(...args),
}));
const record = {
  id: 'audit-1',
  type: 'task_created',
  title: 'Brian created task DEMO-10',
  body: 'Portal QA',
  createdAt: new Date().toISOString(),
  attention: {
    agentId: 'brian-agent',
    sessionId: 'brian-session',
    deviceId: 'brian-device',
    workspaceId: 'demo-workspace',
  },
};
let hidden = false;
beforeEach(() => {
  jest.clearAllMocks();
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  request.mockImplementation((_path, _input, options) =>
    Promise.resolve({ ok: true, status: 200, signal: options.signal })
  );
  readEvents.mockImplementation((response, receive) => {
    receive(record);
    receive(record); // Replay duplicates must not notify twice.
    return new Promise<void>(resolve =>
      response.signal.addEventListener('abort', () => resolve(), { once: true })
    );
  });
});
afterEach(() => jest.useRealTimers());

test('delivers cross-device attention from SSE and makes no recurring history requests', async () => {
  const listener = jest.fn();
  window.addEventListener('aglit:task-notification', listener);
  const { unmount } = renderHook(() => useUserNotificationAttention(true));
  await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledWith(
    '/users/me/push/notifications/stream',
    {},
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
  expect((listener.mock.calls[0][0] as CustomEvent).detail.data).toMatchObject({
    eventId: 'audit-1',
    deviceId: 'brian-device',
  });
  jest.useFakeTimers();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(1);
  const signal = request.mock.calls[0][2].signal;
  unmount();
  expect(signal.aborted).toBe(true);
  window.removeEventListener('aglit:task-notification', listener);
});

test('pauses hidden views and resumes with the last received event ID', async () => {
  const { unmount } = renderHook(() => useUserNotificationAttention(true));
  await waitFor(() => expect(readEvents).toHaveBeenCalledTimes(1));
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => expect(request.mock.calls[0][2].signal.aborted).toBe(true));
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[1][1]).toEqual({ after: 'audit-1' });
  unmount();
});

test('does not retry unauthorized connections on a timer', async () => {
  request.mockResolvedValue({ ok: false, status: 401 });
  const { unmount } = renderHook(() => useUserNotificationAttention(true));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  jest.useFakeTimers();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(readEvents).not.toHaveBeenCalled();
  unmount();
});

test('backs off stream failures instead of replacing polling with a retry loop', async () => {
  jest.useFakeTimers();
  const random = jest.spyOn(Math, 'random').mockReturnValue(0);
  request.mockRejectedValue(new Error('Network unavailable'));
  const { unmount } = renderHook(() => useUserNotificationAttention(true));
  try {
    await jest.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(request).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(5_999);
    expect(request).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
    random.mockRestore();
  }
  expect(jest.getTimerCount()).toBe(0);
});
