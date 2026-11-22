import { act, renderHook } from '@testing-library/react';
import { useWebChatAttentionNotifications } from './useWebChatAttentionNotifications';

import { useWebChatDockStore } from '../stores/webChatDockStore';
jest.mock('../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'aglit:test-credentials-changed',
}));

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-11-17T01:00:00Z'));
  localStorage.clear();
  useWebChatDockStore.setState({ accountScopeKey: null, chats: [], viewedUpdates: {} });
  useWebChatDockStore.getState().setAccountScope('email:allen@aglit.ai');
});
afterEach(() => jest.useRealTimers());

function notify(overrides: Record<string, unknown> = {}) {
  act(() => window.dispatchEvent(new CustomEvent('aglit:task-notification', { detail: {
    delivery: 'live', type: 'task_updated', title: 'Mobile conversation',
    createdAt: new Date().toISOString(),
    data: { sessionId: 'chat', employeeId: 'employee', deviceId: 'device',
      eventId: 'reply-1', attentionKind: 'reply', ...overrides },
  } })));
}

it('opens fresh mobile reply activity as a collapsed chat', () => {
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({ enabled: true }));
  notify();
  expect(useWebChatDockStore.getState().chats).toEqual([expect.objectContaining({
    sessionId: 'chat', employeeId: 'employee', deviceId: 'device', minimized: true,
  })]);
  notify();
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  unmount();
});

it('opens work-start attention without waiting for an assistant reply', () => {
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({ enabled: true }));
  notify({ eventId: 'session-start:chat:user-turn', attentionKind: 'open_window' });
  expect(useWebChatDockStore.getState().chats).toEqual([expect.objectContaining({
    sessionId: 'chat', employeeId: 'employee', deviceId: 'device', minimized: true,
  })]);
  notify({ eventId: 'session-start:chat:user-turn', attentionKind: 'open_window' });
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  unmount();
});

it('opens tool activity as a header only and keeps existing expanded chats expanded', () => {
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({ enabled: true }));
  notify({ eventId: 'tool-start:execution-1', attentionKind: 'open_window' });
  expect(useWebChatDockStore.getState().chats[0].minimized).toBe(true);
  notify({ eventId: 'tool-start:execution-1', attentionKind: 'open_window' });
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  useWebChatDockStore.getState().openChat({ sessionId: 'chat', employeeId: 'employee',
    deviceId: 'device', title: 'Mobile conversation', participants: [] });
  notify({ eventId: 'tool-start:execution-2', attentionKind: 'open_window' });
  expect(useWebChatDockStore.getState().chats[0].minimized).toBe(false);
  unmount();
});

it('ignores historical replies and notifications without an explicit identity', () => {
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({ enabled: true }));
  notify({ createdAt: '2026-11-17T00:59:59Z' });
  notify({ deviceId: '' });
  expect(useWebChatDockStore.getState().chats).toHaveLength(0);
  unmount();
});

it('does not subscribe when disabled', () => {
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({ enabled: false }));
  notify();
  expect(useWebChatDockStore.getState().chats).toHaveLength(0);
  unmount();
});



it('keeps an already expanded chat expanded when another reply arrives', () => {
  const { unmount } = renderHook(() => useWebChatAttentionNotifications({ enabled: true }));
  useWebChatDockStore.getState().openChat({ sessionId: 'chat', employeeId: 'employee',
    deviceId: 'device', title: 'Mobile conversation', participants: [] });
  notify();
  expect(useWebChatDockStore.getState().chats[0].minimized).toBe(false);
  unmount();
});
