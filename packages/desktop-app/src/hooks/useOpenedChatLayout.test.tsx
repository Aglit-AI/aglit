import { act, renderHook, waitFor } from '@testing-library/react';

import { useWebChatDockStore } from '../stores/webChatDockStore';
import {
  openedChatLayout,
  reconcileOpenedChatLayout,
  useOpenedChatLayout,
} from './useOpenedChatLayout';

const mockInvoke = jest.fn();
jest.mock('@aglit-ai/public-api-client', () => ({
  createPublicApiClient: () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }),
}));
jest.mock('../config/api', () => ({ getRemotePublicApiAuthHeaders: () => ({}) }));
jest.mock('../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'test:credentials',
}));
const a = {
  sessionId: 'chat-a',
  agentId: 'agent',
  deviceId: 'device',
  workspaceId: 'team',
  title: 'A',
  participants: [],
};
const b = { ...a, sessionId: 'chat-b', title: 'B' };
beforeEach(() => {
  localStorage.clear();
  mockInvoke.mockReset();
  useWebChatDockStore.setState({ accountScopeKey: 'person-a', chats: [a] });
});
it('reconciles opens and closes during a pending server read', () => {
  expect(reconcileOpenedChatLayout(openedChatLayout([a]), [a], [b]).map(x => x.sessionId)).toEqual([
    'chat-b',
  ]);
});
it('restores a remote layout into a new browser without eager writes', async () => {
  useWebChatDockStore.setState({ chats: [] });
  mockInvoke.mockResolvedValue({ chats: openedChatLayout([b]) });
  const hook = renderHook(() => useOpenedChatLayout('person-a'));
  await waitFor(() => expect(useWebChatDockStore.getState().chats[0]?.sessionId).toBe('chat-b'));
  expect(mockInvoke).toHaveBeenCalledTimes(1);
  hook.unmount();
});
it('honors a saved empty layout instead of reopening stale browser chats', async () => {
  mockInvoke.mockResolvedValue({ chats: [] });
  const hook = renderHook(() => useOpenedChatLayout('person-a'));
  await waitFor(() => expect(useWebChatDockStore.getState().chats).toEqual([]));
  hook.unmount();
});
it('migrates a surviving local layout once and debounces subsequent changes', async () => {
  mockInvoke.mockResolvedValueOnce({ chats: null }).mockResolvedValue({ saved: true });
  const hook = renderHook(() => useOpenedChatLayout('person-a'));
  await waitFor(
    () =>
      expect(mockInvoke).toHaveBeenCalledWith('/users/me/opened-chats', {
        method: 'PUT',
        body: { chats: openedChatLayout([a]) },
      }),
    { timeout: 2000 }
  );
  hook.unmount();
});
it('does not hydrate another account from an old response', async () => {
  let resolve!: (x: unknown) => void;
  mockInvoke.mockReturnValue(
    new Promise(r => {
      resolve = r;
    })
  );
  const hook = renderHook(() => useOpenedChatLayout('person-a'));
  useWebChatDockStore.setState({ accountScopeKey: 'person-b', chats: [b] });
  await act(async () => {
    resolve({ chats: openedChatLayout([a]) });
  });
  expect(useWebChatDockStore.getState().chats).toEqual([b]);
  hook.unmount();
});
it('retains local state after failed reads without uploading an empty replacement', async () => {
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockInvoke.mockRejectedValue(new Error('Unavailable'));
  const hook = renderHook(() => useOpenedChatLayout('person-a'));
  await waitFor(() => expect(warning).toHaveBeenCalled());
  expect(useWebChatDockStore.getState().chats).toEqual([a]);
  expect(mockInvoke).toHaveBeenCalledTimes(1);
  hook.unmount();
  warning.mockRestore();
});

it('does not replay stale KV state immediately after an acknowledged close', async () => {
  localStorage.setItem(
    'aglit:opened-chat-layout-ack:v1:person-a',
    JSON.stringify({ at: Date.now(), chats: [], saved: true })
  );
  mockInvoke.mockResolvedValue({ chats: openedChatLayout([a]) });
  const hook = renderHook(() => useOpenedChatLayout('person-a'));
  await waitFor(() => expect(useWebChatDockStore.getState().chats).toEqual([]));
  expect(mockInvoke).toHaveBeenCalledTimes(1);
  hook.unmount();
});

it('flushes a locally cached close after refresh before the debounce had written KV', async () => {
  localStorage.setItem(
    'aglit:opened-chat-layout-ack:v1:person-a',
    JSON.stringify({ at: Date.now() - 200000, chats: [], saved: false })
  );
  mockInvoke
    .mockResolvedValueOnce({ chats: openedChatLayout([a]) })
    .mockResolvedValue({ saved: true });
  const hook = renderHook(() => useOpenedChatLayout('person-a'));
  await waitFor(
    () =>
      expect(mockInvoke).toHaveBeenCalledWith('/users/me/opened-chats', {
        method: 'PUT',
        body: { chats: [] },
      }),
    { timeout: 2000 }
  );
  expect(useWebChatDockStore.getState().chats).toEqual([]);
  hook.unmount();
});
