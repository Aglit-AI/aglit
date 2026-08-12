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
        toolReason: 'Inspect the current browser page',
        afterFrame: { path: '/session-assets/frame.png' },
      },
      presentation: {
        resolvedToolId: 'p1_browser',
        displayName: 'Browser',
        actionLabel: 'Inspect browser page',
      },
    } as unknown as ToolExecutionRecord;
    const sparse = {
      id: 'tool-1',
      toolName: 'p1_todo',
      result: {},
      metadata: { isExecuting: false },
      presentation: { resolvedToolId: 'p1_browser' },
      toolExecutionContext: { status: 'completed' },
    } as unknown as ToolExecutionRecord;

    const [merged] = dedupeTimelineTools([authoritative, sparse]);

    expect(merged.result).toEqual(authoritative.result);
    expect(merged.metadata).toMatchObject({
      appIcon: '/browser-icon.png',
      title: 'Authoritative title',
      toolReason: 'Inspect the current browser page',
      afterFrame: { path: '/session-assets/frame.png' },
      isExecuting: false,
    });
    expect(merged.presentation).toMatchObject({
      resolvedToolId: 'p1_browser',
      displayName: 'Browser',
      actionLabel: 'Inspect browser page',
    });
    expect(merged.toolExecutionContext?.status).toBe('completed');
  });

  it('deep-merges completed result metadata without dropping persisted frames', () => {
    const authoritative = {
      id: 'tool-2',
      toolName: 'p1_browser',
      result: {
        _meta: {
          latestFramePath: '/session-assets/browser/frame.png',
          appIcon: '/icons/chrome.svg',
        },
      },
    } as unknown as ToolExecutionRecord;
    const completedSnapshot = {
      id: 'tool-2',
      toolName: 'p1_browser',
      result: {
        content: [{ type: 'text', text: 'completed' }],
        _meta: { result: { title: 'Example Domain' } },
      },
      metadata: { isExecuting: false },
    } as unknown as ToolExecutionRecord;

    const [merged] = dedupeTimelineTools([authoritative, completedSnapshot]);

    expect(merged.result).toMatchObject({
      content: [{ type: 'text', text: 'completed' }],
      _meta: {
        latestFramePath: '/session-assets/browser/frame.png',
        appIcon: '/icons/chrome.svg',
        result: { title: 'Example Domain' },
      },
    });
  });
});
