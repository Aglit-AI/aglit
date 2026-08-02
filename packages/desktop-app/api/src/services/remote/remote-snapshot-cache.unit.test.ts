import { compactRemoteSnapshot, isRemoteSnapshotFresh } from './remote-snapshot-cache';

describe('remote snapshot cache', () => {
  it('keeps task-board card state without persisting full task execution payloads', () => {
    const snapshot = compactRemoteSnapshot(
      'taskboard',
      {
        savedAt: 1,
        tasks: [
          {
            id: 'task-1',
            name: 'Task one',
            status: 'active',
            description: 'x'.repeat(2_000),
            sequence: { giant: 'y'.repeat(100_000) },
            latestRun: { actionSnapshot: { giant: 'z'.repeat(100_000) } },
            todoSummary: { total: 2, completed: 1 },
            recentPreviewFirstMessage: 'Repair the stalled task',
            recentPreviewLatestMessage: 'Checking computer metrics',
            recentPreviewLatestKind: 'tool',
            recentPreviewLatestIsReasoning: true,
            repairMonitorSummary: 'Codex 42 tokens · CPU 12% · memory 34%',
            repairMonitor: {
              sampledAt: '2026-08-02T12:00:00.000Z',
              severity: 'warning',
              provider: { name: 'codex', totalTokens: 42, secret: 'drop-me' },
              resources: { cpuPercent: 12, memoryPercent: 34, privateData: 'drop-me' },
              progress: { completed: 1, total: 2, percent: 50, internal: 'drop-me' },
              warnings: ['disk 85%'],
              summary: 'Codex 42 tokens · CPU 12% · memory 34%',
              internalState: 'drop-me',
            },
          },
        ],
      },
      123
    );

    expect(snapshot).toMatchObject({
      savedAt: 123,
      tasks: [
        {
          id: 'task-1',
          name: 'Task one',
          status: 'active',
          todoSummary: { total: 2, completed: 1 },
          recentPreviewFirstMessage: 'Repair the stalled task',
          recentPreviewLatestMessage: 'Checking computer metrics',
          recentPreviewLatestKind: 'tool',
          recentPreviewLatestIsReasoning: true,
          repairMonitorSummary: 'Codex 42 tokens · CPU 12% · memory 34%',
          repairMonitor: {
            sampledAt: '2026-08-02T12:00:00.000Z',
            severity: 'warning',
            provider: { name: 'codex', totalTokens: 42 },
            resources: { cpuPercent: 12, memoryPercent: 34 },
            progress: { completed: 1, total: 2, percent: 50 },
            warnings: ['disk 85%'],
            summary: 'Codex 42 tokens · CPU 12% · memory 34%',
          },
        },
      ],
    });
    expect((snapshot.tasks as Array<Record<string, unknown>>)[0]).not.toHaveProperty('sequence');
    expect((snapshot.tasks as Array<Record<string, unknown>>)[0]).not.toHaveProperty('latestRun');
    expect((snapshot.tasks as Array<Record<string, unknown>>)[0]).not.toHaveProperty(
      'repairMonitor.internalState'
    );
    expect(JSON.stringify(snapshot).length).toBeLessThan(2_000);
  });

  it('expires old or future-dated cache records', () => {
    const now = Date.now();
    expect(isRemoteSnapshotFresh(now - 1_000, now)).toBe(true);
    expect(isRemoteSnapshotFresh(now - 7 * 60 * 60 * 1_000, now)).toBe(false);
    expect(isRemoteSnapshotFresh(now + 120_000, now)).toBe(false);
  });
});
