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
        },
      ],
    });
    expect((snapshot.tasks as Array<Record<string, unknown>>)[0]).not.toHaveProperty('sequence');
    expect((snapshot.tasks as Array<Record<string, unknown>>)[0]).not.toHaveProperty('latestRun');
    expect(JSON.stringify(snapshot).length).toBeLessThan(2_000);
  });

  it('expires old or future-dated cache records', () => {
    const now = Date.now();
    expect(isRemoteSnapshotFresh(now - 1_000, now)).toBe(true);
    expect(isRemoteSnapshotFresh(now - 7 * 60 * 60 * 1_000, now)).toBe(false);
    expect(isRemoteSnapshotFresh(now + 120_000, now)).toBe(false);
  });
});
