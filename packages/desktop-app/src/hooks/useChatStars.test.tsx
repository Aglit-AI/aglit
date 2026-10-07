import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { act, renderHook, waitFor } from '@testing-library/react';

import { isChatStarred, resolveChatStarRef, useChatStars } from './useChatStars';

const mockInvoke = jest.fn();
const mockTransport = jest.fn();
const mockGetChat = jest.fn();
let mockUserId: string | null = 'user-a';
let mockRemoteContext = false;
let mockRemoteAuthenticated = false;
let mockRemoteAccountLabel: string | null = null;
jest.mock('@aglit-ai/public-api-client', () => {
  const actual = jest.requireActual('@aglit-ai/public-api-client');
  return {
    ...actual,
    createPublicApiClient: (config: Record<string, unknown>) =>
      actual.createPublicApiClient({
        ...config,
        fetch: async (url: string, init: RequestInit) => {
          mockTransport(url, init);
          const input = init.body ? JSON.parse(String(init.body)) : {};
          const payload = await mockInvoke('/users/me/chat-stars', input);
          return { ok: true, status: 200, json: async () => payload };
        },
      }),
  };
});
jest.mock('../config/api', () => ({ getRemotePublicApiAuthHeaders: () => ({}) }));
jest.mock('../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ getChat: (...args: unknown[]) => mockGetChat(...args) }),
}));
jest.mock('./useAuth', () => ({
  useAuth: () => ({ user: mockUserId ? { id: mockUserId } : null }),
}));
jest.mock('../config/app-execution-context', () => ({
  isRemoteBrowserContext: () => mockRemoteContext,
}));
jest.mock('../stores/remoteBootstrapStore', () => ({
  useRemoteBootstrapStore: (selector: (state: unknown) => unknown) =>
    selector({
      remoteAuthenticated: mockRemoteAuthenticated,
      remoteAccountLabel: mockRemoteAccountLabel,
    }),
}));

const scope = { workspaceId: 'workspace-a', deviceId: 'device-a' };
const ref = { ...scope, agentId: 'manager', sessionId: 'standup' };
const summary = {
  id: ref.sessionId,
  agentId: ref.agentId,
  title: 'Stand-up',
  agentName: 'Manager',
  lastActivity: '2026-10-01T00:00:00Z',
  messageCount: 0,
  toolExecutionCount: 0,
  hasErrors: false,
  status: 'completed',
  sessionContext: { ...scope, defaultStarred: true },
} as unknown as P1ChatConversationSummary;

beforeEach(() => {
  mockInvoke.mockReset();
  mockTransport.mockReset();
  mockGetChat.mockReset();
  mockUserId = 'user-a';
  mockRemoteContext = false;
  mockRemoteAuthenticated = false;
  mockRemoteAccountLabel = null;
});

it('loads header preferences without hydrating unrelated starred conversations', async () => {
  mockInvoke.mockResolvedValue({ choices: [{ ...ref, starred: true }] });
  const hook = renderHook(() => useChatStars(true, [], scope, false));
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  expect(hook.result.current.choices).toEqual([{ ...ref, starred: true }]);
  expect(mockGetChat).not.toHaveBeenCalled();
});

it('loads and saves hosted web/mobile stars without a desktop auth user', async () => {
  mockRemoteContext = true;
  mockRemoteAuthenticated = true;
  mockRemoteAccountLabel = 'authenticated@example.com';
  mockUserId = null;
  mockInvoke.mockImplementation(async (_path, request) =>
    'starred' in request ? request : { choices: [] }
  );
  const summaries = [summary];
  const hook = renderHook(() => useChatStars(true, summaries, scope));
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  expect(mockTransport).toHaveBeenCalledWith(
    expect.stringContaining('/api/users/me/chat-stars'),
    expect.objectContaining({ method: 'GET', body: undefined, credentials: 'include' })
  );
  await act(async () => {
    await hook.result.current.setStarred(ref, false);
  });
  expect(mockInvoke).toHaveBeenCalledWith('/users/me/chat-stars', {
    ...ref,
    starred: false,
  });
  expect(mockTransport).toHaveBeenLastCalledWith(
    expect.stringContaining('/api/users/me/chat-stars'),
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ ...ref, starred: false }),
      credentials: 'include',
    })
  );
  expect(isChatStarred(summary, ref, hook.result.current.choices)).toBe(false);
});

it('does not reuse desktop identity before remote authentication or after logout', async () => {
  mockRemoteContext = true;
  mockRemoteAccountLabel = 'authenticated@example.com';
  mockInvoke.mockResolvedValue({ choices: [{ ...ref, starred: true }] });
  const summaries = [summary];
  const hook = renderHook(() => useChatStars(true, summaries, scope));
  expect(hook.result.current.ready).toBe(false);
  expect(mockInvoke).not.toHaveBeenCalled();
  mockRemoteAuthenticated = true;
  hook.rerender();
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  mockRemoteAuthenticated = false;
  hook.rerender();
  expect(hook.result.current.ready).toBe(false);
  expect(hook.result.current.choices).toEqual([]);
});

it('discards a hosted account response after switching authenticated accounts', async () => {
  mockRemoteContext = true;
  mockRemoteAuthenticated = true;
  mockRemoteAccountLabel = 'first@example.com';
  mockUserId = null;
  let finish!: (value: unknown) => void;
  mockInvoke
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    )
    .mockResolvedValue({ choices: [] });
  const summaries: P1ChatConversationSummary[] = [];
  const hook = renderHook(() => useChatStars(true, summaries, scope));
  mockRemoteAccountLabel = 'second@example.com';
  hook.rerender();
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  await act(async () => {
    finish({ choices: [{ ...ref, starred: true }] });
  });
  expect(hook.result.current.choices).toEqual([]);
});

it('keeps an acknowledged unstar during a stale focus read without blocking later device changes', async () => {
  const summaries = [summary];
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  mockInvoke.mockImplementation(async (_path, request) =>
    'starred' in request ? request : { choices: [{ ...ref, starred: true }] }
  );
  try {
    const hook = renderHook(() => useChatStars(true, summaries, scope));
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    await act(async () => {
      await hook.result.current.setStarred(ref, false);
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(isChatStarred(summary, ref, hook.result.current.choices)).toBe(false);
    clock.mockReturnValue(now + 10_001);
    await act(async () => {
      await hook.result.current.refresh();
    });
    expect(isChatStarred(summary, ref, hook.result.current.choices)).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

it('retains an explicit unstar when the menu remounts with the default designation', async () => {
  const summaries = [summary];
  const choices: unknown[] = [];
  mockInvoke.mockImplementation(async (_path, request) => {
    if (!('starred' in request)) return { choices: [...choices] };
    choices.splice(0, choices.length, request);
    return request;
  });
  const first = renderHook(() => useChatStars(true, summaries, scope));
  await waitFor(() => expect(first.result.current.ready).toBe(true));
  expect(isChatStarred(summary, ref, first.result.current.choices)).toBe(true);
  await act(async () => {
    await first.result.current.setStarred(ref, false);
  });
  first.unmount();
  const second = renderHook(() => useChatStars(true, summaries, scope));
  await waitFor(() => expect(second.result.current.ready).toBe(true));
  expect(isChatStarred(summary, ref, second.result.current.choices)).toBe(false);
});

it('hydrates authorized stars across workspaces/devices, retaining server activity', async () => {
  const summaries = [
    { ...summary, sessionContext: { workspaceId: 'other', deviceId: 'other-device' } },
  ] as unknown as P1ChatConversationSummary[];
  mockInvoke.mockResolvedValue({
    choices: [
      { ...ref, starred: true },
      { ...ref, workspaceId: 'other', starred: true },
    ],
  });
  mockGetChat.mockResolvedValue({
    conversation: {
      ...summary,
      status: 'active',
      executionStatus: 'running',
      messageCount: 12,
      hasPendingApproval: true,
    },
  });
  const hook = renderHook(() => useChatStars(true, summaries, scope));
  await waitFor(() => expect(hook.result.current.hydrated).toHaveLength(2));
  expect(mockGetChat).toHaveBeenCalledTimes(2);
  expect(mockGetChat).toHaveBeenCalledWith(
    'standup',
    'manager',
    { includeMessages: false, includeToolExecutions: false },
    'workspace-a',
    'device-a'
  );
  expect(hook.result.current.hydrated[0]).toMatchObject({
    status: 'active',
    executionStatus: 'running',
    messageCount: 12,
    hasPendingApproval: true,
  });
});

it('does not treat another scoped session with the same ID as the same preference', () => {
  const other = {
    ...summary,
    sessionContext: { workspaceId: 'other', deviceId: 'other-device', defaultStarred: true },
  } as P1ChatConversationSummary;
  expect(isChatStarred(other, resolveChatStarRef(other, scope), [{ ...ref, starred: false }])).toBe(
    true
  );
});

it('does not expose a prior account response after switching accounts', async () => {
  let finish!: (value: unknown) => void;
  mockInvoke
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    )
    .mockResolvedValue({ choices: [] });
  const summaries: P1ChatConversationSummary[] = [];
  const hook = renderHook(() => useChatStars(true, summaries, scope));
  mockUserId = 'user-b';
  hook.rerender();
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  await act(async () => {
    finish({ choices: [{ ...ref, starred: false }] });
  });
  expect(hook.result.current.choices).toEqual([]);
});

it('loads the signed-in user’s saved star from another employee while viewing Miki', async () => {
  const summaries: P1ChatConversationSummary[] = [];
  mockInvoke.mockResolvedValue({ choices: [{ ...ref, starred: true }] });
  mockGetChat.mockResolvedValue({ conversation: summary });
  const hook = renderHook(() =>
    useChatStars(true, summaries, {
      workspaceId: 'workspace-miki',
      deviceId: 'device-miki',
    })
  );
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  await waitFor(() => expect(hook.result.current.hydrated).toHaveLength(1));
  expect(mockGetChat).toHaveBeenCalledWith(
    ref.sessionId,
    ref.agentId,
    { includeMessages: false, includeToolExecutions: false },
    ref.workspaceId,
    ref.deviceId
  );
  expect(hook.result.current.hydrated[0].sessionContext).toMatchObject(scope);
});

it('does not surface a saved star when its scoped chat read is denied', async () => {
  const summaries: P1ChatConversationSummary[] = [];
  mockInvoke.mockResolvedValue({ choices: [{ ...ref, starred: true }] });
  mockGetChat.mockRejectedValue(new Error('Forbidden'));
  const hook = renderHook(() =>
    useChatStars(true, summaries, {
      workspaceId: 'workspace-miki',
      deviceId: 'device-miki',
    })
  );
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
  expect(hook.result.current.hydrated).toEqual([]);
});
