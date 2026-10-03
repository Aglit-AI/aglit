import { act, renderHook } from '@testing-library/react';

import {
  taskNotificationSettings,
  useTaskNotificationPreferences,
} from './useTaskNotificationPreferences';

const mockInvoke = jest.fn();
let mockEmail: string | null = 'first@example.test';

jest.mock('../lib/publicApiClient', () => ({
  createDesktopPublicApiClient: () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }),
}));
jest.mock('./useAuth', () => ({
  useAuth: () => ({
    user: mockEmail ? { email: mockEmail } : null,
    isAuthenticated: Boolean(mockEmail),
  }),
}));

const preferences = {
  notificationsFromICs: true,
  notificationsFromManagers: true,
  crossAgentCommunication: true,
  taskCreated: true,
  taskCompleted: true,
  taskUpdates: true,
  todoCompleted: true,
  todoCancelled: true,
  approvals: true,
  clarifications: true,
  chatReplies: true,
  emailNotifications: false,
};

describe('useTaskNotificationPreferences', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockEmail = 'first@example.test';
  });

  it('reads authenticated preferences and preserves other categories when saving', async () => {
    mockInvoke.mockResolvedValueOnce({ success: true, preferences });
    const { result } = renderHook(() => useTaskNotificationPreferences());
    expect(mockInvoke).not.toHaveBeenCalled();
    await act(async () => result.current.read());
    mockInvoke.mockResolvedValueOnce({
      success: true,
      preferences: { ...preferences, taskCreated: false },
    });
    await act(async () => result.current.change('taskCreated', false));
    expect(mockInvoke).toHaveBeenLastCalledWith('/users/me/push/preferences', {
      preferences: { taskCreated: false },
    });
    expect(result.current.preferences?.taskCreated).toBe(false);
    expect(result.current.preferences?.approvals).toBe(true);
  });

  it('retains persisted values when the server does not save and retries the same change', async () => {
    mockInvoke.mockResolvedValue({ success: true, preferences });
    const { result } = renderHook(() => useTaskNotificationPreferences());
    await act(async () => result.current.read());
    await act(async () => result.current.change('taskCreated', false));
    expect(result.current.preferences?.taskCreated).toBe(true);
    expect(result.current.error).toContain('Could not save');
    mockInvoke.mockResolvedValueOnce({
      success: true,
      preferences: { ...preferences, taskCreated: false },
    });
    await act(async () => result.current.retry());
    expect(result.current.preferences?.taskCreated).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it.each(taskNotificationSettings)(
    'saves $id independently and accepts concurrent server changes',
    async ({ id }) => {
      mockInvoke.mockResolvedValueOnce({ success: true, preferences });
      const { result } = renderHook(() => useTaskNotificationPreferences());
      await act(async () => result.current.read());
      const saved = { ...preferences, [id]: false, approvals: false };
      mockInvoke.mockResolvedValueOnce({ success: true, preferences: saved });
      await act(async () => result.current.change(id, false));
      expect(mockInvoke).toHaveBeenLastCalledWith('/users/me/push/preferences', {
        preferences: { [id]: false },
      });
      expect(result.current.preferences).toEqual(saved);
    }
  );

  it('does not leak late results across logout and return to the same account', async () => {
    let finish!: (response: unknown) => void;
    mockInvoke.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const { result, rerender } = renderHook(() => useTaskNotificationPreferences());
    act(() => {
      void result.current.read();
    });
    mockEmail = null;
    rerender();
    expect(result.current.preferences).toBeNull();
    mockEmail = 'first@example.test';
    rerender();
    await act(async () => finish({ success: true, preferences }));
    expect(result.current.preferences).toBeNull();
  });

  it('has no assumed defaults after a failed read and supports retry', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Unavailable'));
    const { result } = renderHook(() => useTaskNotificationPreferences());
    await act(async () => result.current.read());
    expect(result.current.preferences).toBeNull();
    expect(result.current.error).toContain('Could not load');
    mockInvoke.mockResolvedValueOnce({ success: true, preferences });
    await act(async () => result.current.retry());
    expect(result.current.preferences).toEqual(preferences);
  });

  it('reports unavailable settings when an older runtime omits requested fields', async () => {
    const { notificationsFromICs: _missing, ...oldPreferences } = preferences;
    mockInvoke.mockResolvedValueOnce({ success: true, preferences: oldPreferences });
    const { result } = renderHook(() => useTaskNotificationPreferences());
    await act(async () => result.current.read());
    expect(result.current.preferences).toBeNull();
    expect(result.current.error).toContain('Could not load');
  });
});
