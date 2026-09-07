import { createRemoteDesktopInputFallbackScheduler } from './remoteDesktopInputFallbackScheduler';

const flushMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
};

describe('remoteDesktopInputFallbackScheduler', () => {
  it('drops queued input and late retries when the registered target switches', async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const oldTarget = { registeredDeviceId: 'phone-1', webrtcSessionId: 'rtc-1' };
    const newTarget = { registeredDeviceId: 'phone-2', webrtcSessionId: 'rtc-2' };
    const oldFallback = jest.fn(async () => pending);
    const newFallback = jest.fn(async () => undefined);
    const scheduler = createRemoteDesktopInputFallbackScheduler();
    scheduler.update(oldFallback, payload => ({ ...payload, target: oldTarget }), JSON.stringify(oldTarget));
    const inFlight = scheduler.sendReliable({ type: 'type', text: 'first' });
    const queued = scheduler.sendReliable({ type: 'type', text: 'old queued text' });
    scheduler.update(newFallback, payload => ({ ...payload, target: newTarget }), JSON.stringify(newTarget));
    await expect(queued).resolves.toBe(false);
    await expect(scheduler.sendPreparedReliable({ type: 'type', text: 'late', target: oldTarget })).resolves.toBe(false);
    release();
    await inFlight;
    await expect(scheduler.sendReliable({ type: 'type', text: 'new text' })).resolves.toBe(true);
    expect(newFallback).toHaveBeenCalledTimes(1);
    expect(newFallback).toHaveBeenCalledWith({ type: 'type', text: 'new text', target: newTarget });
  });

  it('dispatches reliable input without waiting for an in-flight volatile request', async () => {
    let releaseMove: (() => void) | undefined;
    const moveBlocked = new Promise<void>(resolve => {
      releaseMove = resolve;
    });
    const dispatched: Array<Record<string, unknown>> = [];
    const scheduler = createRemoteDesktopInputFallbackScheduler();
    let seq = 0;
    scheduler.update(
      async payload => {
        dispatched.push(payload);
        if (payload.type === 'move') {
          await moveBlocked;
        }
      },
      payload => {
        seq += 1;
        return {
          ...payload,
          seq,
          inputDebugId: `${String(payload.type)}-debug-${seq}`,
        };
      }
    );

    expect(scheduler.queueVolatile({ type: 'move', x: 10, y: 20 })).toBe(true);
    const reliable = scheduler.sendReliable({ type: 'type', text: 'AGLE1259' });
    await flushMicrotasks();

    expect(dispatched.map(payload => payload.type)).toEqual(['move', 'type']);
    await expect(reliable).resolves.toBe(true);
    releaseMove?.();
    await flushMicrotasks();
  });

  it('keeps only the latest motion sample while a volatile request is in flight', async () => {
    let releaseFirstMove: (() => void) | undefined;
    const firstMoveBlocked = new Promise<void>(resolve => {
      releaseFirstMove = resolve;
    });
    const dispatched: Array<Record<string, unknown>> = [];
    const telemetry: Array<Record<string, unknown>> = [];
    const scheduler = createRemoteDesktopInputFallbackScheduler(event => telemetry.push(event));
    scheduler.update(
      async payload => {
        dispatched.push(payload);
        if (dispatched.length === 1) {
          await firstMoveBlocked;
        }
      },
      payload => payload
    );

    scheduler.queueVolatile({ type: 'move', x: 1, y: 1 });
    scheduler.queueVolatile({ type: 'move', x: 2, y: 2 });
    scheduler.queueVolatile({ type: 'move', x: 3, y: 3 });
    await flushMicrotasks();

    expect(dispatched).toEqual([{ type: 'move', x: 1, y: 1 }]);
    expect(telemetry.filter(event => event.event === 'coalesced')).toHaveLength(1);

    releaseFirstMove?.();
    await flushMicrotasks();

    expect(dispatched).toEqual([
      { type: 'move', x: 1, y: 1 },
      { type: 'move', x: 3, y: 3 },
    ]);
  });

  it('keeps reliable packets exact-once with correlated sequence telemetry', async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    const telemetry: Array<Record<string, unknown>> = [];
    const scheduler = createRemoteDesktopInputFallbackScheduler(event => telemetry.push(event));
    let seq = 40;
    scheduler.update(
      async payload => {
        dispatched.push(payload);
      },
      payload => {
        seq += 1;
        return {
          ...payload,
          seq,
          inputDebugId: `${String(payload.type)}-debug-${seq}`,
        };
      }
    );

    const typeResult = scheduler.sendReliable({ type: 'type', text: 'AGLE1259-CUJ' });
    const clickResult = scheduler.sendReliable({ type: 'click', x: 10, y: 10 });
    await expect(Promise.all([typeResult, clickResult])).resolves.toEqual([true, true]);

    expect(dispatched).toEqual([
      expect.objectContaining({
        type: 'type',
        text: 'AGLE1259-CUJ',
        seq: 41,
        inputDebugId: 'type-debug-41',
      }),
      expect.objectContaining({
        type: 'click',
        seq: 42,
        inputDebugId: 'click-debug-42',
      }),
    ]);
    const starts = telemetry.filter(event => event.event === 'dispatch-start');
    expect(starts).toEqual([
      expect.objectContaining({ kind: 'reliable', seq: 41, inputDebugId: 'type-debug-41' }),
      expect.objectContaining({ kind: 'reliable', seq: 42, inputDebugId: 'click-debug-42' }),
    ]);
  });

  it('replays a prepared packet without replacing its delivery identity', async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    const scheduler = createRemoteDesktopInputFallbackScheduler();
    scheduler.update(
      async payload => {
        dispatched.push(payload);
      },
      payload => ({ ...payload, inputDebugId: 'incorrect-rebuilt-id', seq: 999 })
    );
    const packet = {
      type: 'type',
      text: 'reliable',
      inputDebugId: 'type-original-42',
      seq: 42,
    };

    await expect(scheduler.sendPreparedReliable(packet)).resolves.toBe(true);
    expect(dispatched).toEqual([packet]);
  });

  it('bounds the reliable fallback queue instead of accumulating an input tail', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let dispatchCount = 0;
    const telemetry: Array<Record<string, unknown>> = [];
    const scheduler = createRemoteDesktopInputFallbackScheduler(event => telemetry.push(event));
    scheduler.update(
      async () => {
        dispatchCount += 1;
        if (dispatchCount === 1) await firstBlocked;
      },
      payload => payload
    );

    const first = scheduler.sendReliable({ type: 'click', x: 0, y: 0 });
    const queued = Array.from({ length: 32 }, (_, index) =>
      scheduler.sendReliable({ type: 'click', x: index + 1, y: index + 1 })
    );
    const overflow = scheduler.sendReliable({ type: 'click', x: 99, y: 99 });

    await expect(overflow).resolves.toBe(false);
    expect(telemetry).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: 'dropped', kind: 'reliable', reliableQueueDepth: 32 }),
      ])
    );

    releaseFirst?.();
    await expect(Promise.all([first, ...queued])).resolves.toEqual([
      true,
      ...Array.from({ length: 32 }, () => true),
    ]);
  });

  it('keeps keyboard fallback input after a slow reliable request', async () => {
    jest.useFakeTimers();
    try {
      let releaseFirst: (() => void) | undefined;
      const firstBlocked = new Promise<void>(resolve => {
        releaseFirst = resolve;
      });
      let dispatchCount = 0;
      const telemetry: Array<Record<string, unknown>> = [];
      const scheduler = createRemoteDesktopInputFallbackScheduler(event => telemetry.push(event));
      scheduler.update(
        async () => {
          dispatchCount += 1;
          if (dispatchCount === 1) await firstBlocked;
        },
        payload => payload
      );

      const first = scheduler.sendReliable({ type: 'click', x: 1, y: 1 });
      const stale = scheduler.sendReliable({ type: 'key', key: 'Enter' });
      await jest.advanceTimersByTimeAsync(3_001);
      releaseFirst?.();
      await expect(first).resolves.toBe(true);
      await expect(stale).resolves.toBe(true);
      expect(dispatchCount).toBe(2);
      expect(telemetry).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ event: 'dropped', inputType: 'key' })])
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('coalesces queued plain Backspace presses into bounded repeat packets', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const dispatched: Array<Record<string, unknown>> = [];
    const scheduler = createRemoteDesktopInputFallbackScheduler();
    scheduler.update(
      async payload => {
        dispatched.push(payload);
        if (dispatched.length === 1) await firstBlocked;
      },
      payload => payload
    );

    const first = scheduler.sendReliable({ type: 'key', key: 'backspace' });
    const queued = Array.from({ length: 8 }, () =>
      scheduler.sendReliable({ type: 'key', key: 'backspace' })
    );
    await flushMicrotasks();

    expect(dispatched).toEqual([{ type: 'key', key: 'backspace' }]);
    releaseFirst?.();
    await expect(Promise.all([first, ...queued])).resolves.toEqual(
      Array.from({ length: 9 }, () => true)
    );
    expect(dispatched).toEqual([
      { type: 'key', key: 'backspace' },
      { type: 'key', key: 'backspace', repeat: 8 },
    ]);
  });
});
