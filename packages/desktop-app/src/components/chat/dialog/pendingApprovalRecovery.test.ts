import type { SessionPausedAction } from '@aglit-ai/types';
import { selectPendingApprovalCandidate } from './pendingApprovalRecovery';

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

  it('does not resurrect already resolved approvals from buffered events', () => {
    const candidate = selectPendingApprovalCandidate({
      agentId: 'agent-1',
      sessionId: 'session-1',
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
