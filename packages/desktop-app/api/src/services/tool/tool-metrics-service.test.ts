import { ToolMetricsService } from './tool-metrics-service';

const createStorageManager = () => ({
  get: jest.fn().mockResolvedValue(null),
  put: jest.fn().mockResolvedValue(undefined),
});

describe('ToolMetricsService', () => {
  it('separates explicit p1_system wait duration from actual latency aggregates', async () => {
    const storageManager = createStorageManager();
    const service = new ToolMetricsService(storageManager as any);

    await service.recordExecution({
      toolId: 'p1_system',
      toolName: 'System',
      displayName: 'System',
      durationMs: 5_250,
      explicitWaitDurationMs: 5_000,
      isError: false,
    });

    const metrics = await service.getAllMetrics();

    expect(metrics).toEqual([
      expect.objectContaining({
        toolId: 'p1_system',
        volume: 1,
        avgLatencyMs: 250,
        p99LatencyMs: 250,
        explicitWaitCount: 1,
        explicitWaitDurationMs: 5_000,
      }),
    ]);
  });
});
