import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { areDeviceTelemetryEqual, createDeviceMetadataRefresher } from './device-metadata-refresh';

afterEach(() => {
  jest.useRealTimers();
});
describe('device metadata refresh', () => {
  it('refreshes immediately and every minute only while active, then releases its timer', async () => {
    jest.useFakeTimers();
    const refresh = jest.fn(async () => undefined);
    const loop = createDeviceMetadataRefresher(refresh);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(refresh).toHaveBeenCalledTimes(0);
    loop.setActive(true);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    loop.setActive(false);
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    loop.setActive(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(3);
    loop.stop();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not overlap slow refreshes, and retries after failure', async () => {
    jest.useFakeTimers();
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const refresh = jest
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(pending)
      .mockRejectedValueOnce(new Error('temporary network error'))
      .mockResolvedValue(undefined);
    const onError = jest.fn();
    const loop = createDeviceMetadataRefresher(refresh, onError);
    loop.setActive(true);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    release();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(onError).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(3);
    loop.stop();
  });

  it('replaces a list snapshot when only lastSeen, cores, CPU or free space changes', () => {
    const original = {
      lastSeen: '2026-09-01T00:00:00Z',
      specs: { cpuModel: 'Old CPU', cpuCores: 4, storageFreeGb: 20 },
    };
    expect(areDeviceTelemetryEqual(original, structuredClone(original))).toBe(true);
    for (const next of [
      { ...original, lastSeen: '2026-10-07T00:00:00Z' },
      { ...original, specs: { ...original.specs, cpuCores: 8 } },
      { ...original, specs: { ...original.specs, cpuModel: 'New CPU' } },
      { ...original, specs: { ...original.specs, storageFreeGb: 0 } },
    ])
      expect(areDeviceTelemetryEqual(original, next)).toBe(false);
  });
});
