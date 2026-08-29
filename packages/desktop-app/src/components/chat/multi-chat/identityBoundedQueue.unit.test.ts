import { IdentityBoundedQueue } from './identityBoundedQueue';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(next => {
    resolve = next;
  });
  return { promise, resolve };
};

describe('IdentityBoundedQueue', () => {
  it('limits unrelated hydration work while preserving queue order', async () => {
    const queue = new IdentityBoundedQueue(2);
    const first = deferred<string>();
    const second = deferred<string>();
    const third = deferred<string>();
    const started: string[] = [];
    const run = (identity: string, pending: ReturnType<typeof deferred<string>>) =>
      queue.run(identity, () => {
        started.push(identity);
        return pending.promise;
      });
    const results = [run('one', first), run('two', second), run('three', third)];

    expect(started).toEqual(['one', 'two']);
    first.resolve('one');
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual(['one', 'two', 'three']);
    second.resolve('two');
    third.resolve('three');
    await expect(Promise.all(results)).resolves.toEqual(['one', 'two', 'three']);
  });

  it('coalesces work only when the exact hydration identity matches', async () => {
    const queue = new IdentityBoundedQueue(2);
    const pending = deferred<string>();
    const operation = jest.fn(() => pending.promise);

    const first = queue.run('device:workspace:session', operation);
    const duplicate = queue.run('device:workspace:session', operation);

    expect(duplicate).toBe(first);
    expect(operation).toHaveBeenCalledTimes(1);
    pending.resolve('fresh');
    await expect(duplicate).resolves.toBe('fresh');
  });

  it('releases capacity when an operation throws before returning a promise', async () => {
    const queue = new IdentityBoundedQueue(1);
    const failed = queue.run('failed', () => {
      throw new Error('synchronous failure');
    });
    const recovered = queue.run('recovered', async () => 'complete');

    await expect(failed).rejects.toThrow('synchronous failure');
    await expect(recovered).resolves.toBe('complete');
  });
});
