import { RemoteRequestGate } from './remoteRequestGate';

describe('remote request load control', () => {
  afterEach(() => jest.useRealTimers());

  it('shares in-flight reads, backs off failures, and resets after recovery', async () => {
    jest.useFakeTimers();
    const gate = new RemoteRequestGate();
    const request = jest.fn().mockRejectedValue(new Error('Device unavailable'));
    const first = gate.run('device-a', request);
    expect(gate.run('device-a', request)).toBe(first);
    await expect(first).rejects.toThrow('Device unavailable');
    for (let i = 0; i < 20; i++) {
      await expect(gate.run('device-a', request)).rejects.toThrow('Device unavailable');
    }
    expect(request).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(5_000);
    await expect(gate.run('device-a', request)).rejects.toThrow();
    jest.advanceTimersByTime(5_000);
    await expect(gate.run('device-a', request)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(5_000);
    request.mockResolvedValue('recovered');
    await expect(gate.run('device-a', request)).resolves.toBe('recovered');
    await expect(gate.run('device-a', request)).resolves.toBe('recovered');
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('does not let an unavailable scope block another scope', async () => {
    const gate = new RemoteRequestGate();
    await expect(
      gate.run('workspace-a:device-a:auth-a', async () => {
        throw new Error('offline');
      })
    ).rejects.toThrow();
    await expect(gate.run('workspace-b:device-b:auth-b', async () => 'ready')).resolves.toBe(
      'ready'
    );
  });
});
