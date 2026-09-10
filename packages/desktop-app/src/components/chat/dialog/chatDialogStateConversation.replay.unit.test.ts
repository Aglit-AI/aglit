import type { ToolExecutionRecord } from '@aglit-ai/types';

jest.mock('./useToolApproval', () => ({ resolveToolApprovalSignal: () => null }));
jest.mock('../../../utils/externalLinks', () => ({ openExternalUrl: jest.fn() }));

import { buildConversationFromEvents } from './chatDialogStateConversation';
import type { SessionEvent } from './chatDialogStateHistory';

describe('tool completion across history hydration and stream replay', () => {
  const timestamp = new Date();
  const context = {
    sessionId: 'manager-chat',
    agentId: 'manager',
    agentName: 'Manager',
    sessionPath: '',
    startTime: timestamp,
    sessionContext: {},
  };
  const start: SessionEvent = {
    kind: 'tool_start',
    timestamp,
    payload: { id: 'wait-1', toolName: 'p1_system', arguments: { action: 'wait' } },
  };
  const snapshot: SessionEvent = {
    kind: 'tool_snapshot',
    timestamp,
    record: {
      id: 'wait-1',
      toolName: 'p1_system',
      arguments: { action: 'wait' },
      result: 'Wait finished',
      isError: false,
      timestamp,
      filePath: '',
      metadata: { isExecuting: false },
    } as ToolExecutionRecord,
  };

  it.each([
    [start, snapshot],
    [snapshot, start],
  ])(
    'keeps the saved outcome when a start is replayed before or after hydration (%#)',
    (...events) => {
      const result = buildConversationFromEvents(context, events);
      expect(result.toolExecutions).toHaveLength(1);
      expect(result.toolExecutions[0]).toMatchObject({
        result: 'Wait finished',
        metadata: { isExecuting: false },
      });
    }
  );

  it('preserves an unrelated active execution', () => {
    const result = buildConversationFromEvents(context, [
      snapshot,
      start,
      { ...start, payload: { ...start.payload, id: 'other-work' } },
    ]);
    expect(
      result.toolExecutions.find(tool => tool.id === 'other-work')?.metadata?.isExecuting
    ).toBe(true);
    expect(result.toolExecutions.find(tool => tool.id === 'wait-1')?.result).toBe('Wait finished');
  });
});
