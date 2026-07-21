import type { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

import { mergeConversationPreservingLocalState } from './sessionConversationStore';

const buildTool = (id: string, overrides: Partial<ToolExecutionRecord> = {}): ToolExecutionRecord =>
  ({
    id,
    toolName: 'p1_desktop',
    displayName: 'Desktop Click',
    arguments: { action: 'click' },
    result: null,
    isError: false,
    timestamp: new Date('2026-07-21T12:00:00.000Z'),
    filePath: '',
    metadata: { isExecuting: true },
    ...overrides,
  }) as ToolExecutionRecord;

const buildConversation = (
  toolExecutions: ToolExecutionRecord[],
  overrides: Partial<SessionConversation> = {}
): SessionConversation =>
  ({
    id: 'session-1',
    agentId: 'agent-1',
    agentName: 'Agent',
    sessionPath: '/sessions/session-1',
    startTime: new Date('2026-07-21T12:00:00.000Z'),
    lastActivity: new Date('2026-07-21T12:00:00.000Z'),
    title: 'Session',
    messages: [],
    toolExecutions,
    sessionContext: {},
    ...overrides,
  }) as SessionConversation;

describe('mergeConversationPreservingLocalState tool executions', () => {
  it('preserves existing tool pills when a sparse refresh omits tool executions', () => {
    const existing = buildConversation([buildTool('execution-1')]);
    const incoming = buildConversation([], {
      lastActivity: new Date('2026-07-21T12:00:01.000Z'),
    });

    const merged = mergeConversationPreservingLocalState(existing, incoming);

    expect(merged.toolExecutions).toHaveLength(1);
    expect(merged.toolExecutions?.[0]?.id).toBe('execution-1');
  });

  it('updates a matching execution without discarding rich existing fields', () => {
    const existing = buildConversation([
      buildTool('execution-1', {
        result: { content: [{ type: 'text', text: 'proof' }] } as ToolExecutionRecord['result'],
        metadata: { isExecuting: true, screenshotPath: '/proof.png' },
      }),
    ]);
    const incoming = buildConversation([
      buildTool('execution-1', {
        arguments: {},
        result: null,
        metadata: { isExecuting: false, status: 'completed' },
      }),
    ]);

    const merged = mergeConversationPreservingLocalState(existing, incoming);
    const execution = merged.toolExecutions?.[0];

    expect(execution?.arguments).toEqual({ action: 'click' });
    expect(execution?.result).toEqual({ content: [{ type: 'text', text: 'proof' }] });
    expect(execution?.metadata).toMatchObject({
      isExecuting: false,
      screenshotPath: '/proof.png',
      status: 'completed',
    });
  });
});
