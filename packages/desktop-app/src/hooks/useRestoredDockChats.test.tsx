import { act, renderHook, waitFor } from '@testing-library/react';

import { REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT } from '../config/api-auth-storage';
import {
  type MiniChatDescriptor,
  filterUniversalDockChats,
  miniChatIdentityKey,
  readPersistedChats,
  useWebChatDockStore,
} from '../stores/webChatDockStore';
import { useRestoredDockChatState, useRestoredDockChats } from './useRestoredDockChats';

jest.mock('../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'aglit:test-credentials-changed',
  REMOTE_SESSION_TOKEN_STORAGE_KEY: 'aglit.remoteSession.token',
  REMOTE_SESSION_ID_STORAGE_KEY: 'aglit.remoteSession.sessionId',
  REMOTE_SESSION_CLIENT_ID_STORAGE_KEY: 'aglit.remoteSession.clientId',
}));
const mockGetChat = jest.fn();
jest.mock('../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ getChat: (...args: unknown[]) => mockGetChat(...args) }),
}));
const account = 'email:synthetic@example.com';
const a: MiniChatDescriptor = {
  sessionId: 'same',
  agentId: 'agent-a',
  deviceId: 'device-a',
  workspaceId: 'team-a',
  title: 'A',
  participants: [],
};
const b: MiniChatDescriptor = {
  ...a,
  agentId: 'agent-b',
  deviceId: 'device-b',
  workspaceId: 'team-b',
  title: 'B',
};
const scopesA = [{ deviceId: a.deviceId!, workspaceId: a.workspaceId! }];
const scopesB = [{ deviceId: b.deviceId!, workspaceId: b.workspaceId! }];
const response = (chat: MiniChatDescriptor) => ({
  success: true,
  conversation: {
    id: chat.sessionId,
    agentId: chat.agentId,
    sessionContext: { deviceId: chat.deviceId, workspaceId: chat.workspaceId },
  },
});
beforeEach(() => {
  localStorage.clear();
  mockGetChat.mockReset();
  useWebChatDockStore.setState({ accountScopeKey: null, chats: [] });
});
const visible = (
  chats: MiniChatDescriptor[],
  scopes: typeof scopesA,
  keys: string[],
  excludeIdentity?: MiniChatDescriptor
) =>
  filterUniversalDockChats(chats, {
    authorizedScopes: scopes,
    authorizedChatKeys: keys,
    excludeIdentity,
  });

it('restores persisted off-employee chats after reload without selecting their employee again', async () => {
  useWebChatDockStore.getState().setAccountScope(account);
  useWebChatDockStore.getState().openChats([a, b]);
  const saved = readPersistedChats(account);
  expect(filterUniversalDockChats(saved, { authorizedScopes: scopesA })).toEqual([saved[0]]);
  mockGetChat.mockResolvedValue(response(b));
  const hook = renderHook(() => useRestoredDockChats(saved, account, scopesA));
  await waitFor(() => expect(visible(saved, scopesA, hook.result.current)).toHaveLength(2));
  expect(mockGetChat).toHaveBeenCalledWith(
    b.sessionId,
    b.agentId,
    { includeMessages: false, includeToolExecutions: false },
    b.workspaceId,
    b.deviceId,
    { revalidateAuthorization: true }
  );
  expect(readPersistedChats(account)).toEqual(saved);
});

it('finishes independent off-scope authorization while another tab rotates page transport credentials', async () => {
  const c = { ...b, sessionId: 'third' };
  mockGetChat.mockImplementation(async (id: string) => {
    for (const key of ['token', 'sessionId', 'clientId']) {
      window.dispatchEvent(
        new CustomEvent(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, {
          detail: { key: `aglit.remoteSession.${key}` },
        })
      );
    }
    return response(id === c.sessionId ? c : b);
  });
  const hook = renderHook(() => useRestoredDockChats([a, b, c], account, scopesA));
  await waitFor(() =>
    expect(hook.result.current).toEqual([miniChatIdentityKey(b), miniChatIdentityKey(c)])
  );
  expect(mockGetChat).toHaveBeenCalledTimes(2);
  mockGetChat.mockRejectedValue(new Error('Forbidden'));
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(hook.result.current).toEqual([]));
});

it('keeps exact identities through employee/team switching and browser back/forward', async () => {
  mockGetChat.mockImplementation(async (_id, agent) => response(agent === a.agentId ? a : b));
  const chats = [a, b];
  const hook = renderHook(({ scopes }) => useRestoredDockChats(chats, account, scopes), {
    initialProps: { scopes: scopesA },
  });
  await waitFor(() => expect(visible(chats, scopesA, hook.result.current)).toEqual(chats));
  for (const scopes of [scopesB, scopesA, scopesB]) {
    hook.rerender({ scopes });
    await waitFor(() => expect(visible(chats, scopes, hook.result.current)).toEqual(chats));
  }
  expect(visible(chats, scopesB, hook.result.current, b)).toEqual([a]);
  expect(visible(chats, scopesA, hook.result.current, a)).toEqual([b]);
});

it.each(['denied', 'owner-mismatch', 'workspace-mismatch', 'unsuccessful'])(
  'does not expose an off-scope chat after %s read',
  async failure => {
    if (failure === 'denied') mockGetChat.mockRejectedValue(new Error('Forbidden'));
    else
      mockGetChat.mockResolvedValue(
        failure === 'unsuccessful'
          ? { ...response(b), success: false }
          : response({
              ...b,
              ...(failure === 'owner-mismatch' ? { agentId: 'other' } : { workspaceId: 'other' }),
            })
      );
    const hook = renderHook(() => useRestoredDockChats([a, b], account, scopesA));
    await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
    expect(visible([a, b], scopesA, hook.result.current)).toEqual([a]);
  }
);

it('never restores a closed chat from an in-flight result or on reload', async () => {
  let finish!: (value: unknown) => void;
  mockGetChat.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  const hook = renderHook(({ chats }) => useRestoredDockChats(chats, account, scopesA), {
    initialProps: { chats: [a, b] },
  });
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
  hook.rerender({ chats: [a] });
  await act(async () => {
    finish(response(b));
  });
  expect(hook.result.current).not.toContain(miniChatIdentityKey(b));
  expect(visible([a], scopesA, hook.result.current)).toEqual([a]);
  hook.unmount();
  const reloaded = renderHook(() => useRestoredDockChats([a], account, scopesA));
  expect(visible([a], scopesA, reloaded.result.current)).toEqual([a]);
  expect(mockGetChat).toHaveBeenCalledTimes(1);
});

it('freshly authorizes a closed off-employee chat when Recents reopens it without a focus change', async () => {
  mockGetChat.mockResolvedValue(response(b));
  const hook = renderHook(({ chats }) => useRestoredDockChats(chats, account, scopesA), {
    initialProps: { chats: [a, b] },
  });
  await waitFor(() => expect(hook.result.current).toEqual([miniChatIdentityKey(b)]));
  hook.rerender({ chats: [a] });
  await waitFor(() => expect(hook.result.current).toEqual([]));
  hook.rerender({ chats: [a, b] });
  await waitFor(() => expect(hook.result.current).toEqual([miniChatIdentityKey(b)]));
  expect(mockGetChat).toHaveBeenCalledTimes(2);
  hook.rerender({ chats: [a] });
  await waitFor(() => expect(hook.result.current).toEqual([]));
  mockGetChat.mockRejectedValue(new Error('Forbidden'));
  hook.rerender({ chats: [a, b] });
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(3));
  expect(hook.result.current).toEqual([]);
});

it('drops delayed grants on account switching and rechecks after credentials change', async () => {
  let finish!: (value: unknown) => void;
  mockGetChat
    .mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      })
    )
    .mockRejectedValue(new Error('Forbidden'));
  const chats = [a, b];
  const hook = renderHook(({ key }) => useRestoredDockChats(chats, key, scopesA), {
    initialProps: { key: account },
  });
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
  hook.rerender({ key: 'email:other@example.com' });
  await act(async () => {
    finish(response(b));
  });
  expect(hook.result.current).toEqual([]);
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(2));
  mockGetChat.mockResolvedValue(response(b));
  act(() => {
    window.dispatchEvent(new Event(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT));
  });
  await waitFor(() => expect(hook.result.current).toEqual([miniChatIdentityKey(b)]));
  mockGetChat.mockRejectedValue(new Error('Forbidden'));
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(hook.result.current).toEqual([]));
});

it('revalidates restored identities when signing out and back into the same account', async () => {
  const chats = [a, b];
  mockGetChat.mockResolvedValue(response(b));
  const hook = renderHook(
    ({ key }: { key: string | null }) => useRestoredDockChats(chats, key, scopesA),
    { initialProps: { key: account as string | null } }
  );
  await waitFor(() => expect(hook.result.current).toEqual([miniChatIdentityKey(b)]));
  hook.rerender({ key: null });
  expect(hook.result.current).toEqual([]);
  mockGetChat.mockRejectedValue(new Error('Forbidden'));
  hook.rerender({ key: account });
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(2));
  expect(hook.result.current).toEqual([]);
});

it('retains verified chats during focus revalidation and removes revoked access when answered', async () => {
  mockGetChat.mockResolvedValue(response(b));
  const hook = renderHook(() => useRestoredDockChats([a, b], account, scopesA));
  await waitFor(() => expect(hook.result.current).toEqual([miniChatIdentityKey(b)]));
  let reject!: (reason: Error) => void;
  mockGetChat.mockReturnValue(
    new Promise((_resolve, fail) => {
      reject = fail;
    })
  );
  act(() => window.dispatchEvent(new Event('focus')));
  expect(hook.result.current).toEqual([miniChatIdentityKey(b)]);
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(2));
  await act(async () => reject(new Error('Forbidden')));
  await waitFor(() => expect(hook.result.current).toEqual([]));
});

it('does not withhold a verified chat behind another employee pending read', async () => {
  const c = { ...b, sessionId: 'third', agentId: 'agent-c' };
  let finishLast!: (value: unknown) => void;
  mockGetChat.mockResolvedValueOnce(response(b)).mockReturnValueOnce(
    new Promise(resolve => {
      finishLast = resolve;
    })
  );
  const hook = renderHook(() => useRestoredDockChats([a, b, c], account, scopesA));
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(2));
  expect(hook.result.current).toEqual([miniChatIdentityKey(b)]);
  await act(async () => finishLast(response(c)));
  await waitFor(() =>
    expect(hook.result.current).toEqual([miniChatIdentityKey(b), miniChatIdentityKey(c)])
  );
});

it('clears prior verification immediately when credentials change', async () => {
  mockGetChat.mockResolvedValue(response(b));
  const hook = renderHook(() => useRestoredDockChats([a, b], account, scopesA));
  await waitFor(() => expect(hook.result.current).toEqual([miniChatIdentityKey(b)]));
  mockGetChat.mockReturnValue(new Promise(() => {}));
  act(() => window.dispatchEvent(new Event(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT)));
  expect(hook.result.current).toEqual([]);
});

it('does not lose completed checks when the saved layout changes during batch restoration', async () => {
  const c = { ...b, sessionId: 'third', agentId: 'agent-c' };
  const d = { ...b, sessionId: 'fourth', agentId: 'agent-d' };
  let finish!: (value: unknown) => void;
  mockGetChat
    .mockResolvedValueOnce(response(b))
    .mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      })
    )
    .mockImplementation(async (id: string) =>
      response(id === 'third' ? c : id === 'fourth' ? d : b)
    );
  const hook = renderHook(({ chats }) => useRestoredDockChats(chats, account, scopesA), {
    initialProps: { chats: [a, b, c] },
  });
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(2));
  hook.rerender({ chats: [a, b, c, d] });
  await act(async () => finish(response(c)));
  await waitFor(() =>
    expect(hook.result.current).toEqual([
      miniChatIdentityKey(b),
      miniChatIdentityKey(c),
      miniChatIdentityKey(d),
    ])
  );
});

it('removes a revoked identity without waiting for the remaining background checks', async () => {
  const c = { ...b, sessionId: 'third', agentId: 'agent-c' };
  mockGetChat.mockResolvedValueOnce(response(b)).mockResolvedValueOnce(response(c));
  const hook = renderHook(() => useRestoredDockChats([a, b, c], account, scopesA));
  await waitFor(() => expect(hook.result.current).toHaveLength(2));
  let finish!: (value: unknown) => void;
  mockGetChat.mockRejectedValueOnce(new Error('Forbidden')).mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(4));
  expect(hook.result.current).toEqual([miniChatIdentityKey(c)]);
  await act(async () => finish(response(c)));
  expect(hook.result.current).toEqual([miniChatIdentityKey(c)]);
});

it('finishes a cold restore before presenting any selected-employee subset', async () => {
  let finish!: (value: unknown) => void;
  mockGetChat.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  const hook = renderHook(() => useRestoredDockChatState([a, b], account, scopesB));
  expect(hook.result.current.restoring).toBe(true);
  await act(async () => finish(response(a)));
  await waitFor(() => expect(hook.result.current.restoring).toBe(false));
  expect(visible([a, b], scopesB, hook.result.current.authorizedChatKeys)).toEqual([a, b]);
});

it('waits for authenticated bootstrap before checking saved Mike team chats on Milly refresh', async () => {
  mockGetChat.mockImplementation(async (_id, agent) => response(agent === a.agentId ? a : b));
  const chats = [a, b];
  const hook = renderHook(({ scopes }) => useRestoredDockChatState(chats, account, scopes), {
    initialProps: { scopes: [] as typeof scopesA },
  });
  expect(hook.result.current.restoring).toBe(true);
  expect(mockGetChat).not.toHaveBeenCalled();
  hook.rerender({ scopes: scopesB });
  await waitFor(() => expect(hook.result.current.restoring).toBe(false));
  expect(mockGetChat).toHaveBeenCalledTimes(1);
  expect(visible(chats, scopesB, hook.result.current.authorizedChatKeys)).toEqual(chats);
});

it('marks a late saved layout pending even after the initially empty restore finished', async () => {
  let finish!: (value: unknown) => void;
  mockGetChat.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  const hook = renderHook(({ chats }) => useRestoredDockChatState(chats, account, scopesA), {
    initialProps: { chats: [] as MiniChatDescriptor[] },
  });
  await waitFor(() => expect(hook.result.current.restoring).toBe(false));
  hook.rerender({ chats: [a, b] });
  expect(hook.result.current.restoring).toBe(true);
  expect(hook.result.current.authorizedChatKeys).toEqual([]);
  await act(async () => finish(response(b)));
  await waitFor(() => expect(hook.result.current.restoring).toBe(false));
});
