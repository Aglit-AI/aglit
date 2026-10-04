import { CoalescedStateWriter } from './coalesced-state-writer';

describe('coalesced supervisor state writes', () => {
  it('keeps the in-flight snapshot and only the newest pending snapshot, and waits for durability', async () => {
    const writes: number[] = [];
    let release!: () => void;
    const writer = new CoalescedStateWriter<number>(async value => {
      writes.push(value);
      await new Promise<void>(resolve => { release = resolve; });
    });
    const first = writer.enqueue(1);
    await Promise.resolve();
    const waiters = Array.from({ length: 100 }, (_, i) => writer.enqueue(i + 2));
    let finished = false;
    void waiters[0].then(() => { finished = true; });
    expect(writes).toEqual([1]);
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(writes).toEqual([1, 101]);
    expect(finished).toBe(false);
    release();
    await Promise.all([first, ...waiters]);
    expect(finished).toBe(true);
    const next = writer.enqueue(102);
    await Promise.resolve();
    release();
    await next;
    expect(writes).toEqual([1, 101, 102]);
  });

  it('reports failure, drains the newest snapshot, and allows a later write', async () => {
    const writes: number[] = [];
    let reject!: (error: Error) => void;
    const writer = new CoalescedStateWriter<number>(async value => {
      writes.push(value);
      if (value === 1) await new Promise<void>((_resolve, fail) => { reject = fail; });
    });
    const first = writer.enqueue(1);
    await Promise.resolve();
    const second = writer.enqueue(2);
    reject(new Error('locked'));
    await expect(first).rejects.toThrow('locked');
    await expect(second).rejects.toThrow('locked');
    await writer.enqueue(3);
    expect(writes).toEqual([1, 2, 3]);
  });
});
