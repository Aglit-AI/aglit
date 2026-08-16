import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveAssistantCardTimestamp } from './assistantCardTimestamp';

const createTool = (overrides: Partial<ToolExecutionRecord>): ToolExecutionRecord =>
  ({
    id: 'tool-1',
    toolName: 'p1_file',
    arguments: {},
    result: {},
    isError: false,
    timestamp: new Date('2026-08-16T05:00:00.000Z'),
    filePath: '',
    presentation: {},
    ...overrides,
  }) as ToolExecutionRecord;

describe('resolveAssistantCardTimestamp', () => {
  const messageTimestamp = new Date('2026-08-16T04:59:00.000Z');

  it('keeps the original timestamp when the card has no tools', () => {
    expect(resolveAssistantCardTimestamp(messageTimestamp, [])).toBe(messageTimestamp);
  });

  it('uses the newest tool activity timestamp', () => {
    const timestamp = resolveAssistantCardTimestamp(messageTimestamp, [
      createTool({ metadata: { updatedAt: '2026-08-16T05:04:00.000Z' } }),
    ]);

    expect(timestamp.toISOString()).toBe('2026-08-16T05:04:00.000Z');
  });

  it('derives completion activity from start time and duration', () => {
    const timestamp = resolveAssistantCardTimestamp(messageTimestamp, [
      createTool({
        timestamp: new Date('2026-08-16T05:00:00.000Z'),
        duration: 90_000,
      }),
    ]);

    expect(timestamp.toISOString()).toBe('2026-08-16T05:01:30.000Z');
  });

  it('never moves a card earlier than its message timestamp', () => {
    const timestamp = resolveAssistantCardTimestamp(messageTimestamp, [
      createTool({ timestamp: new Date('2026-08-16T04:55:00.000Z') }),
    ]);

    expect(timestamp.toISOString()).toBe(messageTimestamp.toISOString());
  });
});
