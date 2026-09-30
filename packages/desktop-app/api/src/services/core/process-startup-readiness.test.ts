import {
  ProcessStartupReadinessProbe,
  probeProcessStartup,
  isRuntimeExecutionReady,
} from './process-startup-readiness';

describe('process startup readiness', () => {
  it('starts and reaps a real harmless OS process', async () => {
    const result = await new ProcessStartupReadinessProbe().check();
    expect(result.state).toBe('ready');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    await expect(probeProcessStartup()).resolves.toBeUndefined();
  });

  it('reports fork exhaustion without treating HTTP liveness as execution readiness', async () => {
    const run = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('sensitive command'), { code: 'EAGAIN' }));
    const probe = new ProcessStartupReadinessProbe(run);
    const result = await probe.check();
    expect(result).toMatchObject({ state: 'unavailable', errorCode: 'EAGAIN' });
    expect(JSON.stringify(result)).not.toContain('sensitive command');
    expect(isRuntimeExecutionReady({ mainOk: true, remoteOk: true, processStartup: result })).toBe(
      false
    );
    expect(isRuntimeExecutionReady({ mainOk: true, remoteOk: true })).toBe(false);
  });

  it('coalesces concurrent health requests and retries after expiry', async () => {
    let now = 100;
    let release!: () => void;
    const run = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            release = resolve;
          })
      )
      .mockRejectedValueOnce(Object.assign(new Error('fork failed'), { code: 'EAGAIN' }))
      .mockResolvedValue(undefined);
    const probe = new ProcessStartupReadinessProbe(run, () => now, 1000);
    const first = probe.check();
    expect(probe.check()).toBe(first);
    await Promise.resolve();
    release();
    const ready = await first;
    expect(await probe.check()).toBe(ready);
    expect(run).toHaveBeenCalledTimes(1);
    now += 1001;
    const failed = await probe.check();
    expect(failed.errorCode).toBe('EAGAIN');
    expect(await probe.check()).toBe(failed);
    now += 1001;
    expect(
      isRuntimeExecutionReady({ mainOk: true, remoteOk: true, processStartup: await probe.check() })
    ).toBe(true);
    expect(run).toHaveBeenCalledTimes(3);
  });
});
