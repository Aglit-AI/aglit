/// <reference types="jest" />

import { compactTaskForList } from './task-list-output';

describe('compactTaskForList', () => {
  it('keeps latest-run status even when proof paths are missing', () => {
    const compacted = compactTaskForList({
      id: 'task-1',
      latestRun: {
        id: 'run-1',
        taskId: 'task-1',
        status: 'running',
        startedAt: '2026-09-17T01:00:00.000Z',
        logs: 'omit-me',
      },
    } as any);

    expect(compacted.latestRun).toEqual({
      id: 'run-1',
      taskId: 'task-1',
      status: 'running',
      startedAt: '2026-09-17T01:00:00.000Z',
    });
  });

  it('keeps proof fields when present', () => {
    const compacted = compactTaskForList({
      id: 'task-1',
      latestRun: {
        id: 'run-1',
        proofFramePath: '/session-assets/aglit-agle-agent/sess/iphone/a.png',
        status: 'succeeded',
      },
    } as any);
    expect(compacted.latestRun?.proofFramePath).toBe(
      '/session-assets/aglit-agle-agent/sess/iphone/a.png'
    );
  });
});
