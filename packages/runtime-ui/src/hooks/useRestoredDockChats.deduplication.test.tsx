import { act, renderHook, waitFor } from '@testing-library/react';
import { useRestoredDockChatState } from './useRestoredDockChats';
import { type MiniChatDescriptor, miniChatIdentityKey, useWebChatDockStore } from '../stores/webChatDockStore';

const mockGetChat = jest.fn();
const mockReplaceRoute = jest.fn();
const mockNativeScope = jest.fn(() => null as null | { kind: 'native-local'; namespace: string; epoch: number });
jest.mock('../utils/warmChatRead', () => ({ ...jest.requireActual('../utils/warmChatRead'), nativeChatReadScope: () => mockNativeScope() }));
jest.mock('../api/runtime-api', () => ({ getRuntimeAPI: () => ({ getChat: mockGetChat }) }));
jest.mock('../stores/remoteRouteStore', () => ({
  useRemoteRouteStore: { getState: () => ({ view: 'tasks', replaceRoute: mockReplaceRoute }) },
}));
jest.mock('../api/customer-host-transport', () => ({
  customerHostChatDeviceMatches: (expected: string, actual: string) => expected === actual,
  isCustomerHostGuestView: () => false,
  subscribeCustomerHostTransport: () => () => {},
}));
jest.mock('../api/private-native-runtime', () => ({
  privateNativeRuntimeBridge: () => null,
  subscribePrivateNativeRuntimeInvalidation: () => () => {},
}));
jest.mock('../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'aglit:test-credentials-changed',
}));

beforeEach(() => {
  localStorage.clear();
  mockGetChat.mockReset();
  mockNativeScope.mockReset().mockReturnValue(null);
  delete (window as any).electronAPI;
  useWebChatDockStore.setState({ accountScopeKey: null, chats: [], viewedUpdates: {} });
  useWebChatDockStore.getState().setAccountScope('email:allen@aglit.ai');
  useWebChatDockStore.getState().replaceSavedChats(['coordination', 'execution'].map(sessionId => ({
    sessionId, employeeId: 'employee', deviceId: 'device',
    title: 'Task chat', participants: [], minimized: true, openReason: 'restored',
  })));
});

it('binds legacy native layout hints and then performs the ordinary device-scoped authorization read', async () => {
  const scope = { kind: 'native-local' as const, namespace: 'original', epoch: 1 };
  mockNativeScope.mockReturnValue(scope);
  (window as any).electronAPI = { nativeChatRead: {
    scope: () => scope,
    read: async () => ({ receipt: { ...scope, sessionId: 'legacy', employeeId: 'employee', deviceId: 'device' },
      data: { success: true, conversation: { id: 'legacy', employeeId: 'employee', sessionContext: { deviceId: 'device' } } } }),
  } };
  useWebChatDockStore.getState().replaceSavedChats([{ sessionId: 'legacy', employeeId: 'employee',
    title: 'Saved', participants: [], minimized: true, openReason: 'restored' }]);
  mockGetChat.mockResolvedValue({ success: true, conversation: {
    id: 'legacy', employeeId: 'employee', sessionContext: { deviceId: 'device' },
  } });
  const { result, unmount } = renderHook(() => useRestoredDockChatState(
    useWebChatDockStore(state => state.chats), 'email:allen@aglit.ai'));
  await waitFor(() => expect(result.current.authorizedChatKeys).toEqual([JSON.stringify(['device', 'employee', 'legacy'])]));
  expect(useWebChatDockStore.getState().chats[0]).toMatchObject({ deviceId: 'device', openReason: 'restored', minimized: true });
  expect(mockGetChat).toHaveBeenCalledWith('legacy', 'employee', expect.anything(), 'device', expect.objectContaining({ revalidateAuthorization: true }));
  unmount();
});

it('deduplicates minimized restored task sessions using authenticated metadata before transcript mounting', async () => {
  mockGetChat.mockImplementation(async (sessionId: string) => ({ success: true, conversation: {
    id: sessionId, employeeId: 'employee', taskId: 'task', sessionContext: { deviceId: 'device' },
  } }));
  const { unmount } = renderHook(() => {
    const chats = useWebChatDockStore(state => state.chats);
    return useRestoredDockChatState(chats, 'email:allen@aglit.ai');
  });
  await waitFor(() => expect(useWebChatDockStore.getState().chats).toHaveLength(1));
  expect(useWebChatDockStore.getState().chats[0]).toMatchObject({ taskId: 'task', minimized: true });
  expect(mockGetChat).toHaveBeenCalledWith('execution', 'employee', expect.objectContaining({ includeMessages: false }), 'device', expect.objectContaining({ revalidateAuthorization: true }));
  unmount();
});

it('does not merge restored cards using metadata from a mismatched owner', async () => {
  mockGetChat.mockImplementation(async (sessionId: string) => ({ success: true, conversation: {
    id: sessionId, employeeId: 'unrelated-employee', taskId: 'task', sessionContext: { deviceId: 'device' },
  } }));
  const { result, unmount } = renderHook(() => {
    const chats = useWebChatDockStore(state => state.chats);
    return useRestoredDockChatState(chats, 'email:allen@aglit.ai');
  });
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(useWebChatDockStore.getState().chats).toHaveLength(2);
  expect(result.current.authorizedChatKeys).toEqual([]);
  unmount();
});

it('restores access independently when loading the first transcript page fails', async () => {
  const chat: MiniChatDescriptor = {
    sessionId: 'saved', employeeId: 'employee', deviceId: 'device',
    title: 'Saved chat', participants: [], openReason: 'restored',
  };
  mockGetChat.mockRejectedValueOnce({ status: 500 }).mockResolvedValueOnce({
    success: true, conversation: {
      id: 'saved', employeeId: 'employee', messages: [], sessionContext: { deviceId: 'device' },
    },
  });
  const { result } = renderHook(() => useRestoredDockChatState([chat], 'email:allen@aglit.ai'));
  await waitFor(() => expect(result.current.authorizedChatKeys).toEqual([miniChatIdentityKey(chat)]));
  expect(mockGetChat.mock.calls.map(call => [call[0], call[1], call[2].includeMessages, call[3]]))
    .toEqual([['saved', 'employee', true, 'device'], ['saved', 'employee', false, 'device']]);
});

it('replaces a saved slot with the verified receiving chat at the same position', async () => {
  const source: MiniChatDescriptor = {
    sessionId: 'source', employeeId: 'employee', deviceId: 'device',
    title: 'Saved task', participants: [], openReason: 'restored', minimized: true,
    returnView: 'tasks',
  };
  const other = { ...source, sessionId: 'other' };
  const target = { sessionId: 'handoff', employeeId: 'receiver', deviceId: 'receiver-computer' };
  useWebChatDockStore.getState().replaceSavedChats([source, other]);
  mockGetChat.mockImplementation(async (sessionId: string, employeeId: string, _options, deviceId: string) =>
    ({ success: true, conversation: {
      id: sessionId, employeeId, agentName: employeeId,
      taskId: sessionId === 'other' ? undefined : 'task',
      sessionContext: { deviceId, ...(sessionId === 'source' ? { reassignmentTarget: target } : {}) },
    } }));
  renderHook(() =>
    useRestoredDockChatState(useWebChatDockStore(state => state.chats), 'email:allen@aglit.ai')
  );
  await waitFor(() => expect(useWebChatDockStore.getState().chats.map(chat => chat.sessionId))
    .toEqual(['handoff', 'other']));
  expect(useWebChatDockStore.getState().chats[0]).toMatchObject({
    ...target, minimized: true, returnView: 'tasks', taskId: 'task',
  });
  expect(mockReplaceRoute).not.toHaveBeenCalled();
});

it('restores a healthy chat without waiting for a slow chat on the same device', async () => {
  let releaseSlow!: (value: unknown) => void;
  mockGetChat.mockImplementation((sessionId: string) => {
    const result = { success: true, conversation: {
      id: sessionId, employeeId: 'employee', sessionContext: { deviceId: 'device' },
    } };
    return sessionId === 'coordination'
      ? new Promise(resolve => { releaseSlow = resolve; })
      : Promise.resolve(result);
  });
  const { result, unmount } = renderHook(() => {
    const chats = useWebChatDockStore(state => state.chats);
    return useRestoredDockChatState(chats, 'email:allen@aglit.ai');
  });
  try {
    await waitFor(() => expect(result.current.authorizedChatKeys).toEqual([
      JSON.stringify(['device', 'employee', 'execution']),
    ]));
    expect(result.current.restoring).toBe(true);
  } finally {
    await act(async () => releaseSlow({ success: true, conversation: {
      id: 'coordination', employeeId: 'employee', sessionContext: { deviceId: 'device' },
    } }));
    unmount();
  }
});

it('bounds reads per device and drops queued reads when the restore is unmounted', async () => {
  useWebChatDockStore.getState().replaceSavedChats([
    ...Array.from({ length: 5 }, (_, index) => ({
      sessionId: `slow-${index}`, employeeId: 'employee', deviceId: 'device',
      title: 'Saved chat', participants: [], openReason: 'restored' as const,
    })),
    { sessionId: 'other', employeeId: 'employee', deviceId: 'other-device',
      title: 'Other device', participants: [], openReason: 'restored' as const },
  ]);
  const releases: Array<() => void> = [];
  mockGetChat.mockImplementation((sessionId: string, employeeId: string, _options: unknown, deviceId: string) =>
    new Promise(resolve => releases.push(() => resolve({ success: true, conversation: {
      id: sessionId, employeeId, sessionContext: { deviceId },
    } })))
  );
  const { unmount } = renderHook(() => {
    const chats = useWebChatDockStore(state => state.chats);
    return useRestoredDockChatState(chats, 'email:allen@aglit.ai');
  });
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(3));
  expect(mockGetChat.mock.calls.filter(call => call[3] === 'device')).toHaveLength(2);
  expect(mockGetChat.mock.calls.filter(call => call[3] === 'other-device')).toHaveLength(1);
  unmount();
  await act(async () => { releases.forEach(release => release()); });
  expect(mockGetChat).toHaveBeenCalledTimes(3);
});

it('retries a failed restore without authorizing the cached chat before a successful read', async () => {
  useWebChatDockStore.getState().replaceSavedChats([{
    sessionId: 'saved', employeeId: 'employee', deviceId: 'device',
    title: 'Saved chat', participants: [], openReason: 'restored',
  }]);
  mockGetChat.mockRejectedValueOnce(new Error('Unexpected read failure'));
  const { result, unmount } = renderHook(() => {
    const chats = useWebChatDockStore(state => state.chats);
    return useRestoredDockChatState(chats, 'email:allen@aglit.ai');
  });
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(result.current.authorizedChatKeys).toEqual([]);
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  let resolveRetry!: (value: unknown) => void;
  mockGetChat.mockImplementation(() => new Promise(resolve => { resolveRetry = resolve; }));
  act(() => result.current.retry());
  expect(result.current.restoring).toBe(true);
  expect(result.current.authorizedChatKeys).toEqual([]);
  await act(async () => resolveRetry({ success: true, conversation: {
    id: 'saved', employeeId: 'employee', sessionContext: { deviceId: 'device' },
  } }));
  await waitFor(() => expect(result.current.authorizedChatKeys).toEqual([
    JSON.stringify(['device', 'employee', 'saved']),
  ]));
  expect(mockGetChat).toHaveBeenCalledTimes(2);
  unmount();
});

it('retries a visible restore once after remote read backoff without authorizing cached data', async () => {
  jest.useFakeTimers();
  try {
    const chat: MiniChatDescriptor = {
      sessionId: 'saved', employeeId: 'employee', deviceId: 'device',
      title: 'Saved chat', participants: [], openReason: 'restored',
    };
    mockGetChat
      .mockRejectedValueOnce(Object.assign(new Error('Device temporarily unreachable'), {
        status: 503, retryAfterMs: 5_000,
      }))
      .mockResolvedValueOnce({
        success: true, conversation: {
          id: 'saved', employeeId: 'employee', sessionContext: { deviceId: 'device' },
        },
      });

    const { result, unmount } = renderHook(() =>
      useRestoredDockChatState([chat], 'email:allen@aglit.ai')
    );
    try {
      await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
      expect(mockGetChat).toHaveBeenCalledTimes(1);
      expect(result.current.authorizedChatKeys).toEqual([]);
      await act(async () => { await jest.advanceTimersByTimeAsync(100); });
      expect(mockGetChat).toHaveBeenCalledTimes(2);
      expect(mockGetChat.mock.calls[1][2]).toMatchObject({ includeMessages: false });
      expect(mockGetChat.mock.calls[1][4]).toMatchObject({ revalidateAuthorization: true, silentReconnect: true });
      expect(result.current.authorizedChatKeys).toEqual([miniChatIdentityKey(chat)]);
    } finally { unmount(); }
  } finally { jest.useRealTimers(); }
});

it('keeps saved checks in flight when an explicitly opened chat joins the dock', async () => {
  let finish!: (value: unknown) => void;
  const account = 'email:allen@aglit.ai';
  const saved = {
    sessionId: 'saved', employeeId: 'employee', deviceId: 'device', title: 'Saved',
    participants: [], openReason: 'restored' as const,
  };
  mockGetChat.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const { result, rerender } = renderHook(({ chats }: { chats: MiniChatDescriptor[] }) => useRestoredDockChatState(chats, account), {
    initialProps: { chats: [saved] as MiniChatDescriptor[] },
  });
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
  const signal = mockGetChat.mock.calls[0][4].signal as AbortSignal;
  const explicit = { ...saved, sessionId: 'new', openReason: 'explicit' } as const;
  rerender({ chats: [saved, explicit] });
  expect(signal.aborted).toBe(false);
  expect(mockGetChat).toHaveBeenCalledTimes(1);
  await act(async () => finish({ success: true, conversation: {
    id: 'saved', employeeId: 'employee', sessionContext: { deviceId: 'device' },
  } }));
  expect(result.current.authorizedChatKeys).toEqual([JSON.stringify(['device', 'employee', 'saved'])]);
  expect(result.current.restoring).toBe(false);
});
