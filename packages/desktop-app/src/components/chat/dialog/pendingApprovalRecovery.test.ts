import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import {
  buildPendingApprovalFromExecution,
  selectPendingApprovalCandidate,
} from './pendingApprovalRecovery';

const buildPausedAction = (overrides: Partial<SessionPausedAction> = {}): SessionPausedAction => ({
  id: 'approval-1',
  type: 'tool',
  status: 'pending',
  createdAt: new Date('2026-02-16T08:00:00.000Z'),
  agentId: 'agent-1',
  sessionId: 'session-1',
  tool: {
    name: 'p1_system',
    arguments: {},
  },
  ...overrides,
});

const buildExecution = (overrides: Partial<ToolExecutionRecord> = {}): ToolExecutionRecord => ({
  id: 'tool-exec-1',
  toolName: 'p1_system',
  displayName: 'System',
  arguments: {},
  result: null,
  isError: false,
  timestamp: new Date('2026-02-16T08:00:00.000Z'),
  filePath: '',
  metadata: {},
  requiresApproval: true,
  approvalStatus: 'pending',
  ...overrides,
});

describe('pendingApprovalRecovery', () => {
  it('prefers the current paused action when it is pending', () => {
    const candidate = selectPendingApprovalCandidate({
      agentId: 'agent-1',
      sessionId: 'session-1',
      currentPausedAction: buildPausedAction({ id: 'live-paused-action' }),
    });

    expect(candidate?.id).toBe('live-paused-action');
    expect(candidate?.status).toBe('pending');
  });

  it('builds pending approval from the latest pending tool execution', () => {
    const first = buildExecution({ id: 'older-exec' });
    const latest = buildExecution({
      id: 'latest-exec',
      arguments: {
        x_aglit_ai_approval_request: 'Can I continue with this tool call?',
      },
      metadata: {
        message: 'Need approval',
        resolvedToolId: 'p1_code',
      },
      toolName: 'p1_code',
    });

    const candidate = selectPendingApprovalCandidate({
      agentId: 'agent-1',
      sessionId: 'session-1',
      toolExecutions: [first, latest],
    });

    expect(candidate?.id).toBe('latest-exec');
    expect(candidate?.approvalRequest).toBe('Can I continue with this tool call?');
    expect(candidate?.tool?.resolvedId).toBe('p1_code');
  });

  it('does not recover from tool executions when fallback is disabled', () => {
    const candidate = selectPendingApprovalCandidate({
      agentId: 'agent-1',
      sessionId: 'session-1',
      toolExecutions: [buildExecution({ id: 'pending-exec' })],
      allowToolExecutionFallback: false,
    });

    expect(candidate).toBeNull();
  });

  it('ignores created events that were later resolved in the same buffer', () => {
    const keep = buildPausedAction({ id: 'keep' });
    const drop = buildPausedAction({ id: 'drop' });

    const candidate = selectPendingApprovalCandidate({
      agentId: 'agent-1',
      sessionId: 'session-1',
      bufferedEvents: [
        { type: 'paused_action_created', data: keep },
        { type: 'paused_action_created', data: drop },
        {
          type: 'paused_action_resolved',
          data: buildPausedAction({
            id: 'drop',
            status: 'approved',
            updatedAt: new Date('2026-02-16T08:00:05.000Z'),
          }),
        },
      ],
    });

    expect(candidate?.id).toBe('keep');
  });

  it('skips resolved tool execution ids', () => {
    const candidate = buildPendingApprovalFromExecution({
      execution: buildExecution({ id: 'resolved-id' }),
      agentId: 'agent-1',
      sessionId: 'session-1',
      isResolvedApproval: id => id === 'resolved-id',
    });

    expect(candidate).toBeNull();
  });

  it('does not resurrect tool execution fallback when buffered events resolved the same id', () => {
    const candidate = selectPendingApprovalCandidate({
      agentId: 'agent-1',
      sessionId: 'session-1',
      toolExecutions: [buildExecution({ id: 'approval-1' })],
      bufferedEvents: [
        {
          type: 'paused_action_resolved',
          data: buildPausedAction({
            id: 'approval-1',
            status: 'approved',
            updatedAt: new Date('2026-02-16T08:00:10.000Z'),
          }),
        },
      ],
    });

    expect(candidate).toBeNull();
  });
});
