import type { ToolExecutionRecord } from '@aglit-ai/types';

import { dedupeTimelineTools, sortTimelineRecordsByTimestamp } from './timelineModel';

describe('sortTimelineRecordsByTimestamp', () => {
  it('orders records by timestamp while preserving original order for ties', () => {
    const records = [
      { id: 'user-2', timestamp: '2026-07-07T12:00:02.000Z' },
      { id: 'thought-1', timestamp: '2026-07-07T12:00:01.000Z' },
      { id: 'user-1', timestamp: '2026-07-07T12:00:00.000Z' },
      { id: 'same-a', timestamp: '2026-07-07T12:00:03.000Z' },
      { id: 'same-b', timestamp: '2026-07-07T12:00:03.000Z' },
    ];

    expect(sortTimelineRecordsByTimestamp(records).map(record => record.id)).toEqual([
      'user-1',
      'thought-1',
      'user-2',
      'same-a',
      'same-b',
    ]);
  });

  it('keeps records without valid timestamps after timestamped records', () => {
    const records = [
      { id: 'missing' },
      { id: 'dated', timestamp: '2026-07-07T12:00:00.000Z' },
      { id: 'invalid', timestamp: 'not-a-date' },
    ];

    expect(sortTimelineRecordsByTimestamp(records).map(record => record.id)).toEqual([
      'dated',
      'missing',
      'invalid',
    ]);
  });
});

describe('dedupeTimelineTools', () => {
  it('preserves authoritative result and presentation metadata across a sparse snapshot', () => {
    const authoritative = {
      id: 'tool-1',
      toolName: 'p1_todo',
      arguments: { action: 'view' },
      result: { items: [{ id: 'todo-1', content: 'Keep preview visible', status: 'pending' }] },
      metadata: {
        appIcon: '/browser-icon.png',
        title: 'Authoritative title',
        afterFrame: { path: '/session-assets/frame.png' },
      },
    } as unknown as ToolExecutionRecord;
    const sparse = {
      id: 'tool-1',
      toolName: 'p1_todo',
      result: {},
      metadata: { isExecuting: false },
      toolExecutionContext: { status: 'completed' },
    } as unknown as ToolExecutionRecord;

    const [merged] = dedupeTimelineTools([authoritative, sparse]);

    expect(merged.result).toEqual(authoritative.result);
    expect(merged.metadata).toMatchObject({
      appIcon: '/browser-icon.png',
      title: 'Authoritative title',
      afterFrame: { path: '/session-assets/frame.png' },
      isExecuting: false,
    });
    expect(merged.toolExecutionContext?.status).toBe('completed');
  });
});
