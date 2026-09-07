import type { ComputerMetricsSnapshot, Task } from '@aglit-ai/types';

import {
  buildDelegatedRepairMonitorSnapshot,
  isDelegatedRepairTask,
  recordDelegatedRepairProviderEvent,
  recordDelegatedRepairProviderQuota,
  recordDelegatedRepairQuotaFailure,
  resetDelegatedRepairMonitorForTests,
} from './delegated-repair-monitor';

const makeTask = (overrides: Record<string, unknown> = {}): Task =>
  ({
    id: 'repair-task',
    name: 'Fix P0 mobile stream reconnect',
    description: 'Repair the delegated stream regression',
    status: 'active',
    trigger: [],
    sequence: {},
    createdAt: '2026-07-18T00:00:00.000Z',
    updatedAt: '2026-07-18T00:00:00.000Z',
    chatSessionId: 'repair-session',
    todoSummary: { completed: 2, total: 5 },
    ...overrides,
  }) as unknown as Task;

const metrics: ComputerMetricsSnapshot = {
  capturedAt: '2026-07-18T00:01:00.000Z',
  system: {
    cpuPercent: 86,
    cpuCoreCount: 8,
    saturatedCpuCoreCount: 2,
    cpuCorePercents: [90, 90, 85, 84, 82, 80, 78, 76],
    memoryUsedBytes: 12,
    memoryTotalBytes: 16,
    memoryPercent: 75,
    diskUsedBytes: 82,
    diskTotalBytes: 100,
    diskPercent: 82,
  },
  aglit: {
    cpuPercent: 4,
    memoryUsedBytes: 256,
    memoryHeapUsedBytes: 128,
    memoryHeapTotalBytes: 256,
    diskUsedBytes: 512,
    processCount: 3,
    source: 'electron-app',
  },
};

describe('delegated repair monitor', () => {
  const originalTokenWarning = process.env.AGLIT_REPAIR_TASK_TOKEN_WARNING;

  beforeEach(() => {
    resetDelegatedRepairMonitorForTests();
    process.env.AGLIT_REPAIR_TASK_TOKEN_WARNING = '100000';
  });

  afterAll(() => {
    if (originalTokenWarning === undefined) {
      delete process.env.AGLIT_REPAIR_TASK_TOKEN_WARNING;
    } else {
      process.env.AGLIT_REPAIR_TASK_TOKEN_WARNING = originalTokenWarning;
    }
  });

  it('warns once before quota is exhausted and exposes tokens, resources, and progress', () => {
    const event = {
      type: 'turn.completed',
      usage: {
        input_tokens: 70_000,
        output_tokens: 20_000,
        total_tokens: 90_000,
      },
      rate_limits: {
        primary_window: { used_percent: 84 },
        secondary_window: { used_percent: 62 },
      },
    };

    const warning = recordDelegatedRepairProviderEvent('repair-session', 'codex', event);
    expect(warning).toEqual(
      expect.objectContaining({
        severity: 'warning',
        message: expect.stringContaining('84% used'),
      })
    );
    expect(recordDelegatedRepairProviderEvent('repair-session', 'codex', event)).toBeNull();

    const getMetrics = jest.fn(() => metrics);
    const snapshot = buildDelegatedRepairMonitorSnapshot({
      task: makeTask(),
      sessionId: 'repair-session',
      getMetrics,
    });

    expect(snapshot.severity).toBe('warning');
    expect(snapshot.provider).toEqual(
      expect.objectContaining({
        totalTokens: 90_000,
        quotaUsedPercent: 84,
        quotaStatus: 'warning',
      })
    );
    expect(snapshot.resources).toEqual(
      expect.objectContaining({ cpuPercent: 86, memoryPercent: 75, diskPercent: 82 })
    );
    expect(snapshot.progress).toEqual({ completed: 2, total: 5, percent: 40 });
    expect(snapshot.summary).toContain('progress 2/5');

    buildDelegatedRepairMonitorSnapshot({
      task: makeTask(),
      sessionId: 'repair-session',
      getMetrics,
    });
    expect(getMetrics).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ primary: { used_percent: 47, window_minutes: 10080 }, secondary: null }, 47, 'weekly'],
    [{ primary: { used_percent: 84, window_minutes: 300 }, secondary: { used_percent: 62, window_minutes: 10080 } }, 84, '5 hour'],
    [{ primary: { used_percent: 20, window_minutes: 300 }, secondary: { used_percent: 85, window_minutes: 1440 } }, 85, '24 hour'],
  ])('reads native quota windows using their actual duration', (rateLimits, percent, label) => {
    recordDelegatedRepairProviderEvent('repair-session', 'codex', {
      type: 'event_msg',
      payload: { type: 'token_count', rate_limits: rateLimits },
    });
    const snapshot = buildDelegatedRepairMonitorSnapshot({
      task: makeTask(),
      sessionId: 'repair-session',
      getMetrics: () => metrics,
    });
    expect(snapshot.provider).toEqual(expect.objectContaining({
      quotaUsedPercent: percent,
      quotaWindow: label,
    }));
  });

  it('marks explicit provider quota failures critical', () => {
    recordDelegatedRepairQuotaFailure('repair-session', 'codex');
    const snapshot = buildDelegatedRepairMonitorSnapshot({
      task: makeTask(),
      sessionId: 'repair-session',
      getMetrics: () => metrics,
    });
    expect(snapshot.severity).toBe('critical');
    expect(snapshot.provider.quotaStatus).toBe('exhausted');
    expect(snapshot.warnings).toContain('provider quota exhausted');
  });

  it('uses live provider status quota when turn events omit rate limits', () => {
    recordDelegatedRepairProviderEvent('repair-session', 'codex', {
      type: 'turn.completed',
      usage: { input_tokens: 12_000, output_tokens: 3_000, total_tokens: 15_000 },
    });
    recordDelegatedRepairProviderQuota('codex', [
      {
        label: '5 hour',
        usedPercent: 81,
        resetAt: '2026-07-26T02:14:11.000Z',
      },
      { label: 'Weekly', usedPercent: null },
    ]);

    const snapshot = buildDelegatedRepairMonitorSnapshot({
      task: makeTask(),
      sessionId: 'repair-session',
      getMetrics: () => metrics,
    });

    expect(snapshot.provider).toEqual(
      expect.objectContaining({
        quotaUsedPercent: 81,
        quotaWindow: '5 hour',
        quotaResetAt: '2026-07-26T02:14:11.000Z',
        quotaSource: 'provider-status',
        quotaStatus: 'warning',
      })
    );
    expect(snapshot.summary).toContain('5 hour quota 81%');
  });

  it('only attaches to active delegated repair work', () => {
    expect(isDelegatedRepairTask(makeTask())).toBe(true);
    expect(isDelegatedRepairTask(makeTask({ name: 'Write weekly summary' }))).toBe(true);
    expect(
      isDelegatedRepairTask(
        makeTask({ name: 'Write weekly summary', description: 'Summarize project notes' })
      )
    ).toBe(false);
    expect(isDelegatedRepairTask(makeTask({ status: 'completed' }))).toBe(false);
    expect(isDelegatedRepairTask(makeTask({ chatSessionId: undefined }))).toBe(false);
  });
});
