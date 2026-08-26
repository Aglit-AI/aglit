import { RemoteAccessResourceLoadCoordinator } from './remote-access-resource-load-coordinator';

describe('RemoteAccessResourceLoadCoordinator', () => {
  it('shares one in-flight load across concurrent callers', async () => {
    const coordinator = new RemoteAccessResourceLoadCoordinator<string>(5_000);
    let resolveLoad: (value: string) => void = () => undefined;
    const loader = jest.fn(
      () => new Promise<string>(resolve => (resolveLoad = resolve))
    );

    const first = coordinator.load('agent', loader);
    const second = coordinator.load('agent', loader);
    const third = coordinator.load('agent', loader);
    resolveLoad('ready');

    await expect(Promise.all([first, second, third])).resolves.toEqual([
      'ready',
      'ready',
      'ready',
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('uses the short-lived cache and reloads after expiry', async () => {
    let now = 10_000;
    const coordinator = new RemoteAccessResourceLoadCoordinator<string>(5_000, 64, () => now);
    const loader = jest.fn(async () => `value-${loader.mock.calls.length}`);

    await expect(coordinator.load('agent', loader)).resolves.toBe('value-1');
    now += 4_999;
    await expect(coordinator.load('agent', loader)).resolves.toBe('value-1');
    now += 2;
    await expect(coordinator.load('agent', loader)).resolves.toBe('value-2');
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('does not cache a rejected load', async () => {
    const coordinator = new RemoteAccessResourceLoadCoordinator<string>(5_000);
    const loader = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce('recovered');

    await expect(coordinator.load('agent', loader)).rejects.toThrow('temporary failure');
    await expect(coordinator.load('agent', loader)).resolves.toBe('recovered');
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
