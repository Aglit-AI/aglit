import { deliverTaskStartNotification } from './task-start-notification';
import { resolveTaskProgressCheckpoint } from './task-progress-update-contract';

function setup() {
  const claims = new Set<string>();
  const events = new Map<string, unknown>();
  const runtime = {
    get: jest.fn(async () => ({ id: 'run', taskId: 'task', state: 'running', startedAt: 1000 })),
    getEvent: jest.fn(async (key: string) => events.get(key) || null),
    claimProgressUpdate: jest.fn(async ({ eventKey }: { eventKey: string }) => {
      if (claims.has(eventKey)) return false;
      claims.add(eventKey);
      events.set(eventKey, { type: 'task_progress_update' });
      return true;
    }),
    releaseProgressUpdate: jest.fn(async ({ eventKey }: { eventKey: string }) => {
      events.delete(eventKey);
      return claims.delete(eventKey);
    }),
    appendEvent: jest.fn(async ({ idempotencyKey }: { idempotencyKey: string }) => {
      events.set(idempotencyKey, {});
    }),
  };
  const context = { metadata: { taskId: 'task', taskRunId: 'run' } };
  const checkpoint = () =>
    resolveTaskProgressCheckpoint(runtime as never, context as never, 1100, true);
  return { runtime, checkpoint, claims, events };
}

describe('initial task speech delivery', () => {
  it('deduplicates concurrent first speaks without recording a false delivery or blocking retry', async () => {
    const s = setup();
    const c = (await s.checkpoint())!;
    let finish!: (value: boolean) => void;
    const deliver = jest.fn(
      () =>
        new Promise<boolean>(resolve => {
          finish = resolve;
        })
    );
    const winning = deliverTaskStartNotification(s.runtime as never, c, {}, deliver);
    await Promise.resolve();
    expect(await deliverTaskStartNotification(s.runtime as never, c, {}, deliver)).toBe(
      'deduplicated'
    );
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(s.runtime.appendEvent).not.toHaveBeenCalled();
    finish(false);
    expect(await winning).toBe('retryable');
    expect(s.claims.size).toBe(0);
    expect(await s.checkpoint()).toMatchObject({ interval: 0 });
    expect(await deliverTaskStartNotification(s.runtime as never, c, {}, async () => true)).toBe(
      'delivered'
    );
    expect(await s.checkpoint()).toBeNull();
  });
  it('releases failed transport for the next first-speak retry', async () => {
    const s = setup();
    const c = (await s.checkpoint())!;
    await expect(
      deliverTaskStartNotification(s.runtime as never, c, {}, async () => {
        throw Error('transport');
      })
    ).rejects.toThrow('transport');
    expect(s.events.size).toBe(0);
    expect(s.claims.size).toBe(0);
    expect(await s.checkpoint()).toMatchObject({ interval: 0 });
  });
  it('does not release delivered speech when recording the delivered marker fails', async () => {
    const s = setup();
    const c = (await s.checkpoint())!;
    s.runtime.appendEvent.mockRejectedValueOnce(Error('storage') as never);
    await expect(
      deliverTaskStartNotification(s.runtime as never, c, {}, async () => true)
    ).rejects.toThrow('storage');
    const next = jest.fn(async () => true);
    expect(await deliverTaskStartNotification(s.runtime as never, c, {}, next)).toBe(
      'deduplicated'
    );
    expect(next).not.toHaveBeenCalled();
    expect(s.runtime.releaseProgressUpdate).not.toHaveBeenCalled();
    const dueProgress = await resolveTaskProgressCheckpoint(
      s.runtime as never,
      { metadata: { taskId: 'task', taskRunId: 'run' } } as never,
      1000 + c.intervalMs,
      true
    );
    expect(dueProgress).toMatchObject({ interval: 1, eventKey: 'task-progress:task:run:1' });
  });
});
