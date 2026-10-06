/// <reference types="jest" />

import { compactTaskForList, summarizeTaskForNavigation } from './task-list-output';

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


describe('agent task navigation summary', () => {
  it('preserves actionable attention in bounded navigation output', () => {
    expect(summarizeTaskForNavigation({ id: 'task', status: 'active', attentionReason: 'Owner: finish proof and mark complete' } as any))
      .toMatchObject({ attentionReason: 'Owner: finish proof and mark complete' });
    expect(summarizeTaskForNavigation({ id: 'task', status: 'completed', attentionReason: null } as any))
      .toMatchObject({ attentionReason: null });
  });
  it.each([null, 0, 50])('preserves canonical progress and its nullable percentage %s', percentageComplete => {
    const progress = { percentageComplete, completed: percentageComplete === null ? null : percentageComplete / 25,
      total: percentageComplete === null ? null : 4, basis: 'original_acceptance_todos',
      reason: percentageComplete === null ? 'original_acceptance_scope_unavailable' : null };
    const task = { id: 'task', status: 'completed', percentageComplete, progress } as any;
    expect(summarizeTaskForNavigation(task)).toEqual(expect.objectContaining({ percentageComplete, progress }));
  });

  it('bounds long handoffs while preserving paused ownership, project and original run identity', () => {
    const task = { id: 'task', name: 'Deliver outcome', status: 'paused', requestedByEmail: 'owner@example.com',
      parentTaskId: 'project', chatSessionId: 'original-chat', latestRunStatus: 'running',
      latestRunChatSessionId: 'original-chat', description: 'x'.repeat(12000),
      sequence: { tool: { config: { arguments: { message: 'y'.repeat(12000) } } } },
      latestRun: { logs: 'z'.repeat(12000) }, projectReference: { status: 'project', projectId: 'project' } } as any;
    const summary = summarizeTaskForNavigation(task);
    expect(summary).toMatchObject({ id: 'task', status: 'paused', requestedByEmail: 'owner@example.com',
      parentTaskId: 'project', chatSessionId: 'original-chat', latestRunStatus: 'running', descriptionTruncated: true });
    expect(String(summary.description)).toHaveLength(1200);
    expect(summary.sequence).toBeUndefined();
    expect(summary.latestRun).toBeUndefined();
    expect(JSON.stringify(summary).length).toBeLessThan(2000);
    expect(task.description.length).toBe(12000);
  });
});
