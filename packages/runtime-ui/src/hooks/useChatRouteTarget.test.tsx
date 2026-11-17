import { act, renderHook, waitFor } from '@testing-library/react';
import { useChatRouteTarget } from './useChatRouteTarget';
import type { ChatRouteTarget } from '../utils/chatRouteTarget';

jest.mock('./useDocumentVisibility', () => ({
  readDocumentVisibility: () => true,
  subscribeToDocumentVisibility: () => () => {},
}));

const target: ChatRouteTarget = { deviceId: 'device', employeeId: 'employee', sessionId: 'session' };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

it('keeps an in-flight protected read when authentication bootstrap finishes', async () => {
  const read = deferred<ChatRouteTarget | null>();
  const resolve = jest.fn(() => read.promise);
  const apply = jest.fn();
  const view = renderHook(({ awaiting }) => useChatRouteTarget('scope', true, resolve, apply, awaiting), {
    initialProps: { awaiting: true },
  });
  view.rerender({ awaiting: false });
  expect(resolve).toHaveBeenCalledTimes(1);
  await act(async () => { read.resolve(target); });
  expect(view.result.current).toBe('ready');
  expect(apply).toHaveBeenCalledTimes(1);
});

it('retries a read that missed before authentication became ready', async () => {
  const resolve = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(target);
  const apply = jest.fn();
  const view = renderHook(({ awaiting }) => useChatRouteTarget('scope', true, resolve, apply, awaiting), {
    initialProps: { awaiting: true },
  });
  await act(async () => {});
  expect(view.result.current).toBe('loading');
  view.rerender({ awaiting: false });
  await waitFor(() => expect(view.result.current).toBe('ready'));
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenCalledWith(target);
});


it('reports a failed read after bootstrap without an automatic retry loop', async () => {
  const read = deferred<ChatRouteTarget | null>();
  const resolve = jest.fn(() => read.promise);
  const apply = jest.fn();
  const view = renderHook(({ awaiting }) => useChatRouteTarget('scope', true, resolve, apply, awaiting), {
    initialProps: { awaiting: true },
  });
  view.rerender({ awaiting: false });
  await act(async () => { read.resolve(null); });
  expect(view.result.current).toBe('unavailable');
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
});

it('discards an old scope read even when it completes after navigation', async () => {
  const read = deferred<ChatRouteTarget | null>();
  const resolve = jest.fn().mockReturnValueOnce(read.promise).mockResolvedValueOnce({ ...target, sessionId: 'next' });
  const apply = jest.fn();
  const view = renderHook(({ scope }) => useChatRouteTarget(scope, true, resolve, apply), {
    initialProps: { scope: 'old' },
  });
  view.rerender({ scope: 'next' });
  await waitFor(() => expect(view.result.current).toBe('ready'));
  await act(async () => { read.resolve(target); });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith({ ...target, sessionId: 'next' });
});

it('keeps loading while a protected read is within its retry budget', async () => {
  jest.useFakeTimers();
  try {
    const read = deferred<ChatRouteTarget | null>();
    const resolve = jest.fn(() => read.promise);
    const apply = jest.fn();
    const view = renderHook(() => useChatRouteTarget('scope', true, resolve, apply));
    act(() => jest.advanceTimersByTime(25_000));
    expect(view.result.current).toBe('loading');
    await act(async () => { read.resolve(target); });
    expect(view.result.current).toBe('ready');
    expect(apply).toHaveBeenCalledWith(target);
  } finally {
    jest.useRealTimers();
  }
});
