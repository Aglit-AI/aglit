import {
  isApprovalInRequestedScope,
  resolvePendingApprovalIdempotently,
} from './remote-access-tool-approval';

describe('isApprovalInRequestedScope', () => {
  const approval = { agentId: 'agent-owner', sessionId: 'session-owner' };

  it('accepts only the persisted agent and session owner', () => {
    expect(isApprovalInRequestedScope(approval, 'agent-owner', 'session-owner')).toBe(true);
    expect(isApprovalInRequestedScope(approval, 'agent-other', 'session-owner')).toBe(false);
    expect(isApprovalInRequestedScope(approval, 'agent-owner', 'session-other')).toBe(false);
    expect(isApprovalInRequestedScope(approval, 'agent-owner', '')).toBe(false);
  });
});

describe('resolvePendingApprovalIdempotently', () => {
  it('treats concurrent duplicate approval requests as one resolution and one idempotent success', async () => {
    const toolExecutionId = 'approval-1';
    let pending = true;
    const resolve = jest.fn(async () => {
      await Promise.resolve();
      if (!pending) {
        throw new Error(`Pending approval entry not found for toolExecutionId ${toolExecutionId}`);
      }
      pending = false;
    });

    await expect(
      Promise.all([
        resolvePendingApprovalIdempotently({
          toolExecutionId,
          resolve,
          hadPendingApproval: true,
          hasPendingApproval: () => pending,
        }),
        resolvePendingApprovalIdempotently({
          toolExecutionId,
          resolve,
          hadPendingApproval: true,
          hasPendingApproval: () => pending,
        }),
      ])
    ).resolves.toEqual(['resolved', 'already_resolved']);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('does not hide ownership or agent mismatch failures', async () => {
    await expect(
      resolvePendingApprovalIdempotently({
        toolExecutionId: 'approval-1',
        resolve: async () => {
          throw new Error('Pending approval agent mismatch for toolExecutionId approval-1');
        },
        hadPendingApproval: true,
        hasPendingApproval: () => true,
      })
    ).rejects.toThrow('agent mismatch');
  });

  it('does not hide a missing-entry error while the approval remains pending', async () => {
    await expect(
      resolvePendingApprovalIdempotently({
        toolExecutionId: 'approval-1',
        resolve: async () => {
          throw new Error('Pending approval entry not found for toolExecutionId approval-1');
        },
        hadPendingApproval: true,
        hasPendingApproval: () => true,
      })
    ).rejects.toThrow('entry not found');
  });

  it('does not claim idempotent success when only stale persisted approval data was rehydrated', async () => {
    await expect(
      resolvePendingApprovalIdempotently({
        toolExecutionId: 'approval-1',
        resolve: async () => {
          throw new Error('Pending approval entry not found for toolExecutionId approval-1');
        },
        hadPendingApproval: false,
        hasPendingApproval: () => false,
      })
    ).rejects.toThrow('entry not found');
  });
});
