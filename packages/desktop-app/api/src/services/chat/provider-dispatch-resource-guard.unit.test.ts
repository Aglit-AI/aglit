import 'reflect-metadata';

import type { ComputerMetricsSnapshot } from '@aglit-ai/types';

import {
  evaluateProviderDispatchResourcePressure,
  resolveProviderDispatchResourceGuardMode,
  type ProviderDispatchResourceGuardThresholds,
} from './provider-dispatch-resource-guard';

const thresholds: ProviderDispatchResourceGuardThresholds = {
  systemCpuPercent: 95,
  cpuCorePercent: 90,
  cpuCoreRatio: 0.9,
  memoryPercent: 95,
};

const buildMetrics = (
  overrides: Partial<ComputerMetricsSnapshot['system']> = {}
): ComputerMetricsSnapshot => ({
  capturedAt: '2026-07-15T00:00:00.000Z',
  system: {
    cpuPercent: 20,
    cpuCoreCount: 8,
    saturatedCpuCoreCount: 0,
    cpuCorePercents: [20, 20, 20, 20, 20, 20, 20, 20],
    memoryUsedBytes: 1,
    memoryTotalBytes: 10,
    memoryPercent: 10,
    diskUsedBytes: 1,
    diskTotalBytes: 10,
    diskPercent: 10,
    ...overrides,
  },
  aglit: {
    cpuPercent: 1,
    memoryUsedBytes: 1,
    memoryHeapUsedBytes: 1,
    memoryHeapTotalBytes: 1,
    diskUsedBytes: 1,
    processCount: 1,
    source: 'electron-app',
  },
});

describe('provider dispatch resource guard', () => {
  it('allows healthy hosts without an alert', () => {
    const decision = evaluateProviderDispatchResourcePressure(buildMetrics(), 'block', thresholds);

    expect(decision.pressured).toBe(false);
    expect(decision.shouldAlert).toBe(false);
    expect(decision.shouldBlock).toBe(false);
  });

  it('warns by default when CPU and core saturation are sustained', () => {
    const decision = evaluateProviderDispatchResourcePressure(
      buildMetrics({
        cpuPercent: 99,
        saturatedCpuCoreCount: 8,
        cpuCorePercents: [99, 99, 99, 99, 99, 99, 99, 99],
      }),
      'warn',
      thresholds
    );

    expect(decision.pressured).toBe(true);
    expect(decision.shouldAlert).toBe(true);
    expect(decision.shouldBlock).toBe(false);
    expect(decision.message).toContain('8/8 CPU cores');
  });

  it('blocks sustained pressure only in explicit block mode', () => {
    const decision = evaluateProviderDispatchResourcePressure(
      buildMetrics({ memoryPercent: 97 }),
      'block',
      thresholds
    );

    expect(decision.pressured).toBe(true);
    expect(decision.shouldAlert).toBe(true);
    expect(decision.shouldBlock).toBe(true);
  });

  it('does not alert from high aggregate CPU without core saturation', () => {
    const decision = evaluateProviderDispatchResourcePressure(
      buildMetrics({ cpuPercent: 99 }),
      'warn',
      thresholds
    );

    expect(decision.pressured).toBe(false);
  });

  it('normalizes invalid modes to warn', () => {
    expect(resolveProviderDispatchResourceGuardMode('invalid')).toBe('warn');
    expect(resolveProviderDispatchResourceGuardMode('block')).toBe('block');
    expect(resolveProviderDispatchResourceGuardMode('off')).toBe('off');
  });
});
