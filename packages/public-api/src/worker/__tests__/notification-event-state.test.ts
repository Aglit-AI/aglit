import { UserNotificationEventState } from '../notification-event-state';
import type { DurableObjectState } from '@cloudflare/workers-types';

const event = (id: string, createdAt = new Date().toISOString()) => ({
  id,
  createdAt,
  type: 'task_created',
  title: 'Task',
  body: 'Work',
  attempts: [],
  outcome: 'delivered',
  deliveredCount: 1,
});
const createState = async (values = new Map()) => {
  let ready: Promise<unknown>;
  const storage = {
    get: jest.fn(async (key: string) => values.get(key)),
    put: jest.fn(async (key: string, value: unknown) => {
      values.set(key, value);
    }),
    delete: jest.fn(async (key: string) => values.delete(key)),
    setAlarm: jest.fn(async () => {}),
  };
  const state = new UserNotificationEventState({
    storage,
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      ready = fn();
      return ready;
    },
  } as unknown as DurableObjectState);
  await ready!;
  return { state, storage, values };
};
const publish = (state: UserNotificationEventState, record: ReturnType<typeof event>) =>
  state.fetch(
    new Request('https://internal/events', { method: 'POST', body: JSON.stringify(record) })
  );
const text = (value: Uint8Array | undefined) => new TextDecoder().decode(value);

test('replays only missed events, fans out live, and performs no storage reads for idle listeners', async () => {
  const { state, storage } = await createState();
  await publish(state, event('one'));
  await publish(state, event('two'));
  const reader = (
    await state.fetch(new Request('https://internal/events?after=one'))
  ).body!.getReader();
  expect(text((await reader.read()).value)).toContain(': connected');
  expect(text((await reader.read()).value)).toContain('id: two');
  const second = (
    await state.fetch(new Request('https://internal/events?after=two'))
  ).body!.getReader();
  await second.read();
  const reads = storage.get.mock.calls.length;
  const writes = storage.put.mock.calls.length;
  await publish(state, event('three'));
  expect(text((await reader.read()).value)).toContain('id: three');
  expect(text((await second.read()).value)).toContain('id: three');
  expect(storage.get).toHaveBeenCalledTimes(reads);
  expect(storage.put).toHaveBeenCalledTimes(writes + 1);
  await reader.cancel();
  await second.cancel();
  await publish(state, event('four')); // Cancelled readers are removed from fanout.
});

test('bounded history excludes expired events and replays unknown cursors safely', async () => {
  const { state, storage } = await createState();
  await publish(state, event('expired', new Date(Date.now() - 11 * 60_000).toISOString()));
  for (let index = 0; index < 105; index++) await publish(state, event(`event-${index}`));
  const stored = storage.put.mock.calls.at(-1)![1] as Array<{ id: string }>;
  expect(stored).toHaveLength(100);
  expect(stored[0].id).toBe('event-5');
  const reader = (
    await state.fetch(new Request('https://internal/events?after=unknown'))
  ).body!.getReader();
  await reader.read();
  expect(text((await reader.read()).value)).toContain('id: event-5');
  await reader.cancel();
});

test('closes expired connections and cleans up keepalive timers', async () => {
  jest.useFakeTimers();
  try {
    const { state, storage } = await createState();
    const reader = (await state.fetch(new Request('https://internal/events'))).body!.getReader();
    await reader.read();
    await jest.advanceTimersByTimeAsync(25_000);
    expect(text((await reader.read()).value)).toContain(': keepalive');
    expect(storage.get).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(4 * 60_000);
    while (!(await reader.read()).done) {
      /* Drain buffered keepalive frames. */
    }
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test('restores missed events after object recreation and deduplicates repeated publication', async () => {
  const first = await createState();
  await publish(first.state, event('persisted'));
  const restored = await createState(first.values);
  const reader = (
    await restored.state.fetch(new Request('https://internal/events'))
  ).body!.getReader();
  await reader.read();
  expect(text((await reader.read()).value)).toContain('id: persisted');
  await publish(restored.state, event('persisted'));
  expect(restored.storage.put).not.toHaveBeenCalled();
  await reader.cancel();
});
