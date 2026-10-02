import { act, renderHook, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';

import {
  RemoteChatPreloadCoordinator,
  remoteChatPreloadScopeKey,
  type RemoteChatPreloadScope,
} from './remoteChatPreloadScope';

const scope: RemoteChatPreloadScope = {
  isAuthenticated: true,
  sessionId: 'chat-1',
  deviceId: 'device-1',
  workspaceId: 'workspace-1',
  agentId: 'assistant-1',
  messageLimit: 40,
  toolExecutionLimit: 8,
  includeFullToolData: false,
  launchVersion: 0,
};

it('recognizes the validated owner after an ownerless initial read', () => {
  const discovery = { ...scope, agentId: null };
  expect(remoteChatPreloadScopeKey(discovery)).toBeNull();
  const completed = remoteChatPreloadScopeKey({ ...discovery, agentId: 'assistant-1' });
  expect(completed).not.toBeNull();
  expect(remoteChatPreloadScopeKey(scope)).toBe(completed);
});

it.each(['sessionId', 'deviceId', 'workspaceId', 'agentId'] as const)(
  'does not reuse history across a changed %s',
  field => {
    expect(remoteChatPreloadScopeKey({ ...scope, [field]: 'other' })).not.toBe(
      remoteChatPreloadScopeKey(scope)
    );
    expect(remoteChatPreloadScopeKey({ ...scope, [field]: null })).toBeNull();
  }
);

it('requires a new read after logout, option changes, or an explicit launch retry', () => {
  expect(remoteChatPreloadScopeKey({ ...scope, isAuthenticated: false })).toBeNull();
  for (const change of [
    { messageLimit: 50 },
    { toolExecutionLimit: 50 },
    { includeFullToolData: true },
    { launchVersion: 1 },
  ]) {
    expect(remoteChatPreloadScopeKey({ ...scope, ...change })).not.toBe(
      remoteChatPreloadScopeKey(scope)
    );
  }
});

it('keeps delimiter-containing identities distinct', () => {
  expect(remoteChatPreloadScopeKey({ ...scope, deviceId: 'a:b', workspaceId: 'c' })).not.toBe(
    remoteChatPreloadScopeKey({ ...scope, deviceId: 'a', workspaceId: 'b:c' })
  );
});

// Mount the same lease boundary adopted by RemoteChatPage, with controlled history I/O.
// Response validation/store acceptance is represented by adopt; the coordinator cannot
// complete before that callback succeeds or after the effect has been cleaned up.
function mountPreload(
  initialScope: RemoteChatPreloadScope,
  getChat: jest.Mock,
  accept = jest.fn()
) {
  return renderHook(
    ({ scope: current, label, bootstrap }) => {
      const coordinator = useRef(new RemoteChatPreloadCoordinator());
      const [ready, setReady] = useState(false);
      useEffect(() => {
        if (!current.isAuthenticated || !current.sessionId) {
          coordinator.current.reset();
          return;
        }
        const lease = coordinator.current.begin(current);
        if (!lease) return;
        setReady(false);
        void (async () => {
          try {
            const owner = await getChat(current);
            lease.adopt(() => {
              accept(owner);
              return owner;
            });
          } catch {
            // A rejected read or store adoption is not a successful initial preload.
          } finally {
            if (!lease.isCancelled()) setReady(true);
          }
        })();
        return lease.cancel;
      }, [current, label, bootstrap]);
      return ready;
    },
    { initialProps: { scope: initialScope, label: 'initial', bootstrap: 0 } }
  );
}

it('keeps the shell ready with one read after owner discovery and label/bootstrap rerenders', async () => {
  const getChat = jest.fn().mockResolvedValue(scope.agentId);
  const accept = jest.fn();
  const mounted = mountPreload({ ...scope, agentId: null }, getChat, accept);
  await waitFor(() => expect(mounted.result.current).toBe(true));
  mounted.rerender({ scope, label: 'owner loaded', bootstrap: 0 });
  mounted.rerender({ scope: { ...scope }, label: 'new display name', bootstrap: 1 });
  expect(getChat).toHaveBeenCalledTimes(1);
  expect(accept).toHaveBeenCalledTimes(1);
  expect(mounted.result.current).toBe(true);
});

it.each([
  { sessionId: 'chat-2' },
  { deviceId: 'device-2' },
  { workspaceId: 'workspace-2' },
  { agentId: 'assistant-2' },
  { messageLimit: 50 },
  { toolExecutionLimit: 50 },
  { includeFullToolData: true },
  { launchVersion: 1 },
])('reads again for a genuine scope change %j', async change => {
  const getChat = jest.fn().mockImplementation(async current => current.agentId);
  const mounted = mountPreload(scope, getChat);
  await waitFor(() => expect(mounted.result.current).toBe(true));
  mounted.rerender({ scope: { ...scope, ...change }, label: 'initial', bootstrap: 0 });
  await waitFor(() => expect(mounted.result.current).toBe(true));
  expect(getChat).toHaveBeenCalledTimes(2);
  expect(getChat.mock.calls[1][0]).toEqual({ ...scope, ...change });
});

it('forgets completion on logout and reads again on authenticated return', async () => {
  const getChat = jest.fn().mockResolvedValue(scope.agentId);
  const mounted = mountPreload(scope, getChat);
  await waitFor(() => expect(mounted.result.current).toBe(true));
  mounted.rerender({ scope: { ...scope, isAuthenticated: false }, label: 'initial', bootstrap: 0 });
  expect(getChat).toHaveBeenCalledTimes(1);
  mounted.rerender({ scope, label: 'initial', bootstrap: 0 });
  await waitFor(() => expect(mounted.result.current).toBe(true));
  expect(getChat).toHaveBeenCalledTimes(2);
});

it.each(['read', 'adoption'])('does not suppress retry after failed %s', async failure => {
  const getChat = jest.fn().mockResolvedValue(scope.agentId);
  const accept = jest.fn();
  if (failure === 'read') getChat.mockRejectedValueOnce(new Error('403'));
  else
    accept.mockImplementationOnce(() => {
      throw new Error('store rejected');
    });
  const mounted = mountPreload(scope, getChat, accept);
  await waitFor(() => expect(mounted.result.current).toBe(true));
  mounted.rerender({ scope, label: 'retry', bootstrap: 0 });
  await waitFor(() => expect(mounted.result.current).toBe(true));
  mounted.rerender({ scope, label: 'accepted', bootstrap: 1 });
  expect(getChat).toHaveBeenCalledTimes(2);
});

it('cannot adopt a cancelled old response or suppress the current/returning scope', async () => {
  let resolveOld!: (owner: string) => void;
  let resolveCurrent!: (owner: string) => void;
  const getChat = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          resolveOld = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          resolveCurrent = resolve;
        })
    )
    .mockResolvedValue(scope.agentId);
  const accept = jest.fn();
  const mounted = mountPreload(scope, getChat, accept);
  const current = { ...scope, sessionId: 'chat-current' };
  mounted.rerender({ scope: current, label: 'initial', bootstrap: 0 });
  await act(async () => {
    resolveOld('stale-owner');
  });
  expect(accept).not.toHaveBeenCalled();
  expect(mounted.result.current).toBe(false);
  await act(async () => {
    resolveCurrent('assistant-1');
  });
  expect(mounted.result.current).toBe(true);
  mounted.rerender({ scope: current, label: 'current accepted', bootstrap: 1 });
  expect(getChat).toHaveBeenCalledTimes(2);
  mounted.rerender({ scope, label: 'return', bootstrap: 1 });
  await waitFor(() => expect(mounted.result.current).toBe(true));
  expect(getChat).toHaveBeenCalledTimes(3);
  expect(accept.mock.calls).toEqual([['assistant-1'], ['assistant-1']]);
});
