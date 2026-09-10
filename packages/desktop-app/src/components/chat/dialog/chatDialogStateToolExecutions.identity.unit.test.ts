import type { ToolExecutionRecord } from '@aglit-ai/types';
jest.mock('../../../utils/debugFlags', () => ({ ENABLE_SESSION_DEBUG_LOGS: false }));
import { dedupeToolExecutions } from './chatDialogStateToolExecutions';

const tool = (id: string, overrides: Partial<ToolExecutionRecord> = {}) =>
  ({
    id,
    toolName: 'p1_system',
    arguments: { action: 'wait' },
    result: null,
    timestamp: new Date('2026-09-10T07:47:21.081Z'),
    filePath: '',
    isError: false,
    metadata: { isExecuting: true },
    ...overrides,
  }) as ToolExecutionRecord;

describe('tool identity during history hydration', () => {
  it('retains hydrated assignment presentation when completed text is replayed', () => {
    const employeeTask = { handoff: { task_id: 'task', employee_name: 'Agle' } };
    const enriched = tool('assignment', {
      result: 'Started',
      metadata: { isExecuting: false, employeeTask },
    });
    const replay = tool('assignment', { result: 'Started', metadata: { isExecuting: false } });
    for (const records of [
      [enriched, replay],
      [replay, enriched],
    ]) {
      expect(dedupeToolExecutions(records)[0].metadata?.employeeTask).toEqual(employeeTask);
    }
  });
  it('preserves distinct calls to the same tool within one second', () => {
    expect(dedupeToolExecutions([tool('first'), tool('second')]).map(t => t.id)).toEqual([
      'first',
      'second',
    ]);
  });

  it('keeps one completed execution when its start and finish cross timestamp buckets', () => {
    const records = dedupeToolExecutions([
      tool('wait'),
      tool('wait', {
        timestamp: new Date('2026-09-10T07:47:23.081Z'),
        result: 'Wait finished',
        metadata: { isExecuting: false },
      }),
    ]);
    expect(records).toHaveLength(1);
    expect(records[0].result).toBe('Wait finished');
  });

  it('prefers a real result over a transport-specific start placeholder', () => {
    const records = dedupeToolExecutions([
      tool('wait', {
        toolName: 'mcp__aglit__p1_system',
        result: 'Wait finished',
        metadata: { isExecuting: false },
      }),
      tool('wait'),
    ]);
    expect(records).toHaveLength(1);
    expect(records[0].result).toBe('Wait finished');
  });

  it('does not restore a pending-execution sentinel over a completed result', () => {
    const records = dedupeToolExecutions([
      tool('wait', {
        toolName: 'mcp__aglit__p1_system',
        result: 'Wait finished',
        metadata: { isExecuting: false },
      }),
      tool('wait', { result: 'PENDING_EXECUTION', approvalStatus: 'approved' }),
    ]);
    expect(records).toHaveLength(1);
    expect(records[0].result).toBe('Wait finished');
  });
});
