import type { ToolExecutionRecord } from '@aglit-ai/types';

import {
  compareToolsByTimelineAsc,
  dedupeTimelineTools,
  resolveToolTimelineTimestamp,
  sortTimelineRecordsByTimestamp,
  splitGappedOriginalAsk,
  isComposerDeliveryExecution,
} from './timelineModel';

describe('composer delivery visibility', () => {
  it.each(['p1_chat', 'mcp__aglit__p1_chat', 'p1_chat_queue_message'])(
    'hides UI delivery chrome for %s without removing its audit data',
    toolId => {
      const tool = {
        toolId,
        arguments: { action: 'queue_message', __userInitiated: true, message: 'Hello' },
      } as unknown as ToolExecutionRecord;
      expect(isComposerDeliveryExecution(tool)).toBe(true);
      expect(tool.arguments).toEqual({
        action: 'queue_message',
        __userInitiated: true,
        message: 'Hello',
      });
    }
  );

  it('keeps assistant queue actions visible', () => {
    expect(
      isComposerDeliveryExecution({
        toolId: 'p1_chat',
        arguments: { action: 'queue_message', message: 'Hello' },
      } as unknown as ToolExecutionRecord)
    ).toBe(false);
  });
});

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

  it('does not reorder old messages when a resumed follow-up resets timeline sequence', () => {
    const records = [
      {
        id: 'old-user',
        role: 'user',
        timestamp: '2026-09-01T23:08:50.000Z',
        metadata: { timelineSequence: 1 },
      },
      {
        id: 'old-reasoning',
        role: 'assistant',
        timestamp: '2026-09-01T23:11:48.000Z',
        metadata: { timelineSequence: 31 },
      },
      {
        id: 'old-final',
        role: 'assistant',
        timestamp: '2026-09-02T01:32:56.000Z',
        metadata: { timelineSequence: 430 },
      },
      {
        id: 'resumed-follow-up',
        role: 'user',
        timestamp: '2026-09-02T11:14:27.000Z',
        metadata: { timelineSequence: 3 },
      },
    ];

    expect(sortTimelineRecordsByTimestamp(records).map(record => record.id)).toEqual([
      'old-user',
      'old-reasoning',
      'old-final',
      'resumed-follow-up',
    ]);
  });
});

describe('splitGappedOriginalAsk', () => {
  it('keeps a pinned original ask out of the scroll window while older history remains', () => {
    const originalAsk = {
      id: 'ask',
      role: 'user',
      timestamp: '2026-09-03T07:13:56.094Z',
    };
    const followUp = {
      id: 'follow-up',
      role: 'user',
      timestamp: '2026-09-03T20:09:46.099Z',
    };
    const latest = {
      id: 'latest',
      role: 'assistant',
      timestamp: '2026-09-03T20:09:47.000Z',
    };

    const split = splitGappedOriginalAsk([originalAsk, followUp, latest], true);

    expect(split.pinnedOriginalAsk?.id).toBe('ask');
    expect(split.timelineMessages.map(message => message.id)).toEqual(['follow-up', 'latest']);
  });

  it('leaves the original ask in the timeline once older history is fully loaded', () => {
    const originalAsk = {
      id: 'ask',
      role: 'user',
      timestamp: '2026-09-03T07:13:56.094Z',
    };
    const latest = {
      id: 'latest',
      role: 'assistant',
      timestamp: '2026-09-03T20:09:47.000Z',
    };

    const split = splitGappedOriginalAsk([originalAsk, latest], false);

    expect(split.pinnedOriginalAsk).toBeNull();
    expect(split.timelineMessages.map(message => message.id)).toEqual(['ask', 'latest']);
  });
});

describe('resolveToolTimelineTimestamp', () => {
  it('uses millisecond tool-use filenames instead of rounding to the second', () => {
    const tool = {
      id: 'respond-1',
      toolName: 'p1_system',
      timestamp: new Date('2026-09-03T04:42:01.900Z'),
      metadata: {
        toolUseFileName: '2026-09-03T04-42-01-585Z_respond-1.json',
      },
    } as unknown as ToolExecutionRecord;

    expect(resolveToolTimelineTimestamp(tool)).toBe(Date.parse('2026-09-03T04:42:01.585Z'));
  });

  it('prefers millisecond JSON timestamps over second-only filenames', () => {
    const tool = {
      id: 'respond-1',
      toolName: 'p1_system',
      timestamp: new Date('2026-09-03T04:42:01.585Z'),
      metadata: {
        toolUseFileName: '2026-09-03T04-42-01Z_respond-1.json',
      },
    } as unknown as ToolExecutionRecord;

    expect(resolveToolTimelineTimestamp(tool)).toBe(Date.parse('2026-09-03T04:42:01.585Z'));
  });

  it('prefers startedAt milliseconds when present', () => {
    const tool = {
      id: 'title-1',
      toolName: 'p1_system',
      timestamp: new Date('2026-09-03T04:42:01.900Z'),
      metadata: {
        startedAt: '2026-09-03T04:42:01.484Z',
        toolUseFileName: '2026-09-03T04-42-01Z_title-1.json',
      },
    } as unknown as ToolExecutionRecord;

    expect(resolveToolTimelineTimestamp(tool)).toBe(Date.parse('2026-09-03T04:42:01.484Z'));
  });
});

describe('compareToolsByTimelineAsc', () => {
  it('keeps same-second tools ordered by timeline sequence', () => {
    const title = {
      id: 'title-1',
      toolName: 'p1_system',
      timestamp: new Date('2026-09-03T04:42:01.000Z'),
      metadata: {
        sequence: 4,
        toolUseFileName: '2026-09-03T04-42-01Z_title-1.json',
      },
    } as unknown as ToolExecutionRecord;
    const reply = {
      id: 'respond-1',
      toolName: 'p1_system',
      timestamp: new Date('2026-09-03T04:42:01.000Z'),
      metadata: {
        sequence: 6,
        toolUseFileName: '2026-09-03T04-42-01Z_respond-1.json',
      },
    } as unknown as ToolExecutionRecord;

    expect([reply, title].sort(compareToolsByTimelineAsc).map(tool => tool.id)).toEqual([
      'title-1',
      'respond-1',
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
