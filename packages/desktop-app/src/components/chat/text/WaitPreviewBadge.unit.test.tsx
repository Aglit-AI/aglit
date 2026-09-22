import type { ToolExecutionRecord } from '@aglit-ai/types';

import { formatWaitPillLabel } from './WaitPreviewBadge';

const execution = (overrides: Partial<ToolExecutionRecord> = {}): ToolExecutionRecord =>
  ({
    id: 'wait-1',
    toolId: 'p1_system',
    toolName: 'p1_system',
    arguments: { action: 'wait', seconds: 30 },
    metadata: { isExecuting: true, toolReason: 'Waiting for browser' },
    timestamp: new Date('2026-09-22T20:00:00.000Z'),
    ...overrides,
  }) as ToolExecutionRecord;

describe('formatWaitPillLabel', () => {
  it('shows only the tool reason and countdown while waiting', () => {
    expect(formatWaitPillLabel(execution(), Date.parse('2026-09-22T20:00:05.000Z'))).toBe(
      'Waiting for browser (25s)'
    );
  });

  it('does not append a duplicate completion label after waiting', () => {
    expect(
      formatWaitPillLabel(
        execution({ metadata: { isExecuting: false, toolReason: 'Waiting for browser' } }),
        Date.parse('2026-09-22T20:00:30.000Z')
      )
    ).toBe('Waiting for browser');
  });

  it('falls back to a concise wait label when no reason is available', () => {
    expect(
      formatWaitPillLabel(
        execution({ metadata: { isExecuting: true } }),
        Date.parse('2026-09-22T20:00:10.000Z')
      )
    ).toBe('Wait (20s)');
  });
});
