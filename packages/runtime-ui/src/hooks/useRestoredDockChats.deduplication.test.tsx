import { renderHook, waitFor } from '@testing-library/react';
import { useRestoredDockChatState } from './useRestoredDockChats';
import { useWebChatDockStore } from '../stores/webChatDockStore';

const mockGetChat = jest.fn();
jest.mock('../api/runtime-api', () => ({ getRuntimeAPI: () => ({ getChat: mockGetChat }) }));
jest.mock('../api/customer-host-transport', () => ({
  customerHostChatDeviceMatches: (expected: string, actual: string) => expected === actual,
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
  useWebChatDockStore.setState({ accountScopeKey: null, chats: [], viewedUpdates: {} });
  useWebChatDockStore.getState().setAccountScope('email:allen@aglit.ai');
  useWebChatDockStore.getState().replaceSavedChats(['coordination', 'execution'].map(sessionId => ({
    sessionId, employeeId: 'employee', deviceId: 'device',
    title: 'Task chat', participants: [], minimized: true, openReason: 'restored',
  })));
});

it('deduplicates minimized restored task sessions using authenticated metadata before transcript mounting', async () => {
  mockGetChat.mockImplementation(async (sessionId: string) => ({ success: true, conversation: {
    id: sessionId, employeeId: 'employee', taskId: 'task', sessionContext: { deviceId: 'device' },
  } }));
  const { unmount } = renderHook(() => {
    const chats = useWebChatDockStore(state => state.chats);
    return useRestoredDockChatState(chats, 'email:allen@aglit.ai', []);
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
    return useRestoredDockChatState(chats, 'email:allen@aglit.ai', []);
  });
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(useWebChatDockStore.getState().chats).toHaveLength(2);
  expect(result.current.authorizedChatKeys).toEqual([]);
  unmount();
});
