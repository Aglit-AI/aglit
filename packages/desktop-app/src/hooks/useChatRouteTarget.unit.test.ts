import { act, renderHook, waitFor } from '@testing-library/react';
import { useChatRouteTarget } from './useChatRouteTarget';
import type { ChatRouteTarget } from '../utils/chatRouteTarget';

const target = {
  workspaceId: 'workspace-a',
  deviceId: 'employee',
  agentId: 'original-agent',
  sessionId: 'original-chat',
};
const deferred = () => {
  let finish!: (value: ChatRouteTarget | null) => void;
  const promise = new Promise<ChatRouteTarget | null>(resolve => {
    finish = resolve;
  });
  return { promise, finish };
};

describe('useChatRouteTarget', () => {
  it('waits for authenticated scope before reading or mounting a concrete chat', async () => {
    const resolve = jest.fn(async () => target);
    const apply = jest.fn();
    const hook = renderHook(({ ready }) => useChatRouteTarget('route-a', ready, resolve, apply), {
      initialProps: { ready: false },
    });
    expect(hook.result.current).toBe('loading');
    expect(resolve).not.toHaveBeenCalled();
    hook.rerender({ ready: true });
    await waitFor(() => expect(hook.result.current).toBe('ready'));
    expect(apply).toHaveBeenCalledWith(target);
  });
  it('discards an old response after navigation or a workspace change', async () => {
    const old = deferred();
    const next = deferred();
    const apply = jest.fn();
    const resolveOld = () => old.promise;
    const resolveNext = () => next.promise;
    const hook = renderHook(({ key, resolve }) => useChatRouteTarget(key, true, resolve, apply), {
      initialProps: { key: 'old-workspace:old-route', resolve: resolveOld },
    });
    hook.rerender({ key: 'new-workspace:new-route', resolve: resolveNext });
    await act(async () => old.finish(target));
    expect(hook.result.current).toBe('loading');
    expect(apply).not.toHaveBeenCalled();
    await act(async () => next.finish(null));
    expect(hook.result.current).toBe('unavailable');
    expect(apply).not.toHaveBeenCalled();
  });
  it('invalidates a ready result immediately when authentication is lost', async () => {
    const resolve = jest.fn(async (): Promise<ChatRouteTarget | null> => target);
    const apply = jest.fn();
    const hook = renderHook(({ ready }) => useChatRouteTarget('route-a', ready, resolve, apply), {
      initialProps: { ready: true },
    });
    await waitFor(() => expect(hook.result.current).toBe('ready'));
    hook.rerender({ ready: false });
    expect(hook.result.current).toBe('loading');
    const recovery = deferred();
    resolve.mockImplementationOnce(() => recovery.promise);
    hook.rerender({ ready: true });
    expect(hook.result.current).toBe('loading');
    await act(async () => recovery.finish(null));
    expect(hook.result.current).toBe('unavailable');
    expect(apply).toHaveBeenCalledTimes(1);
  });
  it('shows safe unavailable state for failed reads without applying any target', async () => {
    const resolve = jest.fn(async () => {
      throw new Error('Denied');
    });
    const apply = jest.fn();
    const hook = renderHook(() => useChatRouteTarget('route-a', true, resolve, apply));
    await waitFor(() => expect(hook.result.current).toBe('unavailable'));
    expect(apply).not.toHaveBeenCalled();
  });
});
