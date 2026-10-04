import { UserNotificationEventState } from '../notification-event-state';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { createInMemoryKV } from './helpers/in-memory-kv';

const event = (id: string, createdAt = new Date().toISOString()) => ({
  id,
  createdAt,
  type: 'task_created',
  title: 'Task',
  body: 'Work',
  attempts: [],
  outcome: 'delivered',
  deliveredCount: 1,
  attention: { agentId: 'agent', sessionId: 'session', deviceId: 'device', workspaceId: 'workspace' },
});
const createState = async (values = new Map(), env = {}) => {
  let ready: Promise<unknown>;
  const storage = {
    get: jest.fn(async (key: string) => values.get(key)),
    put: jest.fn(async (key: string, value: unknown) => {
      values.set(key, value);
    }),
    delete: jest.fn(async (key: string) => values.delete(key)),
    setAlarm: jest.fn(async () => {}),
  };
  const state = new UserNotificationEventState(
    {
      storage,
      blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
        ready = fn();
        return ready;
      },
    } as unknown as DurableObjectState,
    env
  );
  await ready!;
  return { state, storage, values };
};
const publish = (state: UserNotificationEventState, record: ReturnType<typeof event>) =>
  state.fetch(
    new Request('https://internal/events', {
      method: 'POST',
      body: JSON.stringify(record),
    })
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
  expect(storage.put).toHaveBeenCalledTimes(writes + 2);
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
    expect(storage.get).toHaveBeenCalledTimes(2);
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

test('keeps bounded audit history without replaying old records into the live stream', async () => {
  const { state } = await createState();
  await publish(state, event('yesterday', new Date(Date.now() - 24 * 60 * 60_000).toISOString()));
  await publish(state, event('now'));
  const history = await state.fetch(new Request('https://internal/history?userId=user-1&limit=1'));
  expect(await history.json()).toMatchObject({
    notifications: [{ id: 'now' }],
  });
  const all = await state.fetch(new Request('https://internal/history?userId=user-1'));
  expect(((await all.json()) as { notifications: { id: string }[] }).notifications.map((record: { id: string }) => record.id)).toEqual([
    'now',
    'yesterday',
  ]);
  const reader = (await state.fetch(new Request('https://internal/events'))).body!.getReader();
  await reader.read();
  expect(text((await reader.read()).value)).toContain('id: now');
  await reader.cancel();
});

test('preserves canonical audit when a legacy Worker prunes its stream history', async () => {
  const first = await createState();
  await publish(first.state, event('yesterday', new Date(Date.now() - 24 * 60 * 60_000).toISOString()));
  first.values.delete('events'); // The old stream alarm only owns this key.
  const restored = await createState(first.values);
  const response = await restored.state.fetch(new Request('https://internal/history?userId=user-1'));
  expect(await response.json()).toMatchObject({ notifications: [{ id: 'yesterday' }] });
});

test('imports legacy audit once and imports outage records when the fallback marker changes', async () => {
  const kv = createInMemoryKV();
  await kv.put('push-notification-audit:user-1:old', JSON.stringify(event('old')));
  const list = jest.spyOn(kv, 'list');
  const get = jest.spyOn(kv, 'get');
  const first = await createState(new Map(), { PUSH_DEVICES: kv });
  const read = (state: UserNotificationEventState) =>
    state
      .fetch(new Request('https://internal/history?userId=user-1'))
      .then(response => response.json());
  expect(await read(first.state)).toMatchObject({
    notifications: [{ id: 'old' }],
  });
  const restored = await createState(first.values, { PUSH_DEVICES: kv });
  list.mockClear();
  get.mockClear();
  expect(await read(restored.state)).toMatchObject({
    notifications: [{ id: 'old' }],
  });
  expect(list).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(1);
  await kv.put('push-notification-audit:user-1:fallback', JSON.stringify(event('fallback')));
  await kv.put('push-notification-audit-fallback:user-1', 'fallback');
  const recovered = await read(restored.state) as { notifications: { id: string }[] };
  expect(recovered.notifications.map((record: { id: string }) => record.id).sort()).toEqual([
    'fallback',
    'old',
  ]);
  expect(list).toHaveBeenCalledTimes(1);
  await read(restored.state);
  expect(list).toHaveBeenCalledTimes(1);
});
