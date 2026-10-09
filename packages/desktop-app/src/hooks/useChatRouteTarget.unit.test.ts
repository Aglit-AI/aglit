import { act, renderHook, waitFor } from '@testing-library/react';
import { useChatRouteTarget } from './useChatRouteTarget';
import type { ChatRouteTarget } from '../utils/chatRouteTarget';
import { readChatRouteSession } from '../utils/chatRouteSessionRead';

jest.mock('../utils/recentChatSnapshotCache', () => ({
  readRecentChatSnapshot: jest.fn(),
  deleteRecentChatSnapshot: jest.fn(),
}));

const target = {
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

const mobileState = (state: string) => {
  (window as any).__AGLIT_MOBILE_APP_STATE__ = state;
  window.dispatchEvent(new CustomEvent('aglitMobileAppStateChange', { detail: { state } }));
};
it('keeps an early failed read loading until bootstrap can provide authenticated context', async () => {
  const resolve = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(target);
  const apply = jest.fn();
  const hook = renderHook(
    ({ authenticated }) =>
      useChatRouteTarget('same-account-route', true, resolve, apply, !authenticated),
    { initialProps: { authenticated: false } }
  );
  await act(async () => {});
  expect(hook.result.current).toBe('loading');
  expect(apply).not.toHaveBeenCalled();
  hook.rerender({ authenticated: true });
  await waitFor(() => expect(hook.result.current).toBe('ready'));
  expect(apply).toHaveBeenCalledTimes(1);
});

it('retains a freshly authorized chat when authentication bootstrap completes', async () => {
  const resolve = jest.fn(async () => target);
  const apply = jest.fn();
  const hook = renderHook(
    ({ authenticated }) =>
      useChatRouteTarget('same-account-route', true, resolve, apply, !authenticated),
    { initialProps: { authenticated: false } }
  );
  await waitFor(() => expect(hook.result.current).toBe('ready'));
  hook.rerender({ authenticated: true });
  await act(async () => {});
  expect(hook.result.current).toBe('ready');
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledTimes(1);
});

it('hides an authorized chat immediately if authentication is lost and requires another fresh read', async () => {
  const resolve = jest
    .fn()
    .mockResolvedValueOnce(target)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null);
  const apply = jest.fn();
  const hook = renderHook(
    ({ authenticated }) =>
      useChatRouteTarget('same-account-route', true, resolve, apply, !authenticated),
    { initialProps: { authenticated: true } }
  );
  await waitFor(() => expect(hook.result.current).toBe('ready'));
  hook.rerender({ authenticated: false });
  expect(hook.result.current).toBe('loading');
  await act(async () => {});
  hook.rerender({ authenticated: true });
  await waitFor(() => expect(hook.result.current).toBe('unavailable'));
  expect(resolve).toHaveBeenCalledTimes(3);
  expect(apply).toHaveBeenCalledTimes(1);
});

it('bounds an early failed read if authenticated bootstrap never arrives', async () => {
  jest.useFakeTimers();
  try {
    const resolve = jest.fn(async () => {
      throw new Error('Credentials not restored');
    });
    const apply = jest.fn();
    const hook = renderHook(() => useChatRouteTarget('cold', true, resolve, apply, true));
    await act(async () => {});
    expect(hook.result.current).toBe('loading');
    act(() => jest.advanceTimersByTime(20_000));
    expect(hook.result.current).toBe('unavailable');
    expect(apply).not.toHaveBeenCalled();
    hook.unmount();
  } finally {
    jest.useRealTimers();
  }
});
afterEach(() => {
  delete (window as any).__AGLIT_MOBILE_APP_STATE__;
});
it('retries a failed original chat on native foreground without a reload', async () => {
  const resolve = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(target);
  const apply = jest.fn();
  const hook = renderHook(() => useChatRouteTarget('original-route', true, resolve, apply));
  await waitFor(() => expect(hook.result.current).toBe('unavailable'));
  act(() => mobileState('background'));
  act(() => mobileState('active'));
  await waitFor(() => expect(hook.result.current).toBe('ready'));
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenCalledWith(target);
});
it('preserves a ready chat on resume and ignores duplicate active bridge updates', async () => {
  const resolve = jest.fn(async () => target);
  const apply = jest.fn();
  const hook = renderHook(() => useChatRouteTarget('original-route', true, resolve, apply));
  await waitFor(() => expect(hook.result.current).toBe('ready'));
  act(() => mobileState('background'));
  act(() => mobileState('active'));
  act(() => mobileState('active'));
  expect(hook.result.current).toBe('ready');
  expect(resolve).toHaveBeenCalledTimes(1);
});
it('does not authorize a still-denied chat after foreground recovery', async () => {
  const resolve = jest.fn(async () => null);
  const apply = jest.fn();
  const hook = renderHook(() => useChatRouteTarget('original-route', true, resolve, apply));
  await waitFor(() => expect(hook.result.current).toBe('unavailable'));
  act(() => mobileState('background'));
  act(() => mobileState('active'));
  await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(hook.result.current).toBe('unavailable'));
  expect(apply).not.toHaveBeenCalled();
});

it('discards a suspended read when foreground starts a fresh read', async () => {
  const old = deferred();
  const resolve = jest
    .fn()
    .mockImplementationOnce(() => old.promise)
    .mockResolvedValueOnce(target);
  const apply = jest.fn();
  const hook = renderHook(() => useChatRouteTarget('original-route', true, resolve, apply));
  act(() => mobileState('background'));
  act(() => mobileState('active'));
  await waitFor(() => expect(hook.result.current).toBe('ready'));
  await act(async () => old.finish(null));
  expect(hook.result.current).toBe('ready');
  expect(apply).toHaveBeenCalledTimes(1);
});

it('recovers when queued native background and foreground events arrive in one batch', async () => {
  const resolve = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(target);
  const apply = jest.fn();
  const hook = renderHook(() => useChatRouteTarget('original-route', true, resolve, apply));
  await waitFor(() => expect(hook.result.current).toBe('unavailable'));
  act(() => {
    mobileState('background');
    mobileState('active');
  });
  await waitFor(() => expect(hook.result.current).toBe('ready'));
  expect(resolve).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  'bounds the loading UI and accepts a late authorized result only with route context (ready=%s)',
  async ready => {
    jest.useFakeTimers();
    try {
      const pending = deferred();
      const resolve = jest.fn(() => pending.promise);
      const apply = jest.fn();
      const hook = renderHook(() => useChatRouteTarget('stalled-route', ready, resolve, apply));
      expect(hook.result.current).toBe('loading');
      act(() => jest.advanceTimersByTime(20_000));
      expect(hook.result.current).toBe('unavailable');
      await act(async () => pending.finish(target));
      expect(hook.result.current).toBe(ready ? 'ready' : 'unavailable');
      expect(apply).toHaveBeenCalledTimes(ready ? 1 : 0);
      hook.unmount();
    } finally {
      jest.useRealTimers();
    }
  }
);

it('opens the original chat when a shared handshake finishes after both short read budgets', async () => {
  jest.useFakeTimers();
  try {
    const started = Date.now();
    const getChat = jest.fn(
      (...args: any[]) =>
        new Promise<any>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new DOMException('Handshake timed out', 'TimeoutError')),
            args[4].timeoutMs
          );
          setTimeout(
            () => {
              clearTimeout(timer);
              resolve({
                conversation: {
                  id: target.sessionId,
                  agentId: target.agentId,
                  messages: [],
                  toolExecutions: [],
                  sessionContext: { deviceId: target.deviceId },
                },
              });
            },
            Math.max(0, 25_000 - (Date.now() - started))
          );
        })
    );
    const onAuthorized = jest.fn();
    const resolve = async () =>
      (await readChatRouteSession({ getChat }, target.sessionId, target, {
        account: null,
        onAuthorized,
      }))
        ? target
        : null;
    const apply = jest.fn();
    const hook = renderHook(() =>
      useChatRouteTarget('original-account:original-route', true, resolve, apply)
    );
    await act(async () => jest.advanceTimersByTime(8_000));
    await act(async () => jest.advanceTimersByTime(250));
    await act(async () => jest.advanceTimersByTime(11_750));
    expect(hook.result.current).toBe('unavailable');
    expect(onAuthorized).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(5_000));
    expect(hook.result.current).toBe('ready');
    expect(getChat).toHaveBeenCalledTimes(2);
    expect(onAuthorized).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(target);
    hook.unmount();
  } finally {
    jest.useRealTimers();
  }
});

it('discards a late authorized result after the timed-out account and route are replaced', async () => {
  jest.useFakeTimers();
  try {
    const old = deferred();
    const next = deferred();
    const apply = jest.fn();
    const hook = renderHook(({ key, resolve }) => useChatRouteTarget(key, true, resolve, apply), {
      initialProps: { key: 'old-account:old-device:old-route', resolve: () => old.promise },
    });
    act(() => jest.advanceTimersByTime(20_000));
    expect(hook.result.current).toBe('unavailable');
    hook.rerender({ key: 'next-account:next-device:next-route', resolve: () => next.promise });
    await act(async () => old.finish(target));
    expect(hook.result.current).toBe('loading');
    expect(apply).not.toHaveBeenCalled();
    const nextTarget = { deviceId: 'next-device', agentId: 'next-agent', sessionId: 'next-chat' };
    await act(async () => next.finish(nextTarget));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(nextTarget);
    hook.unmount();
  } finally {
    jest.useRealTimers();
  }
});
