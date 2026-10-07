import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import {
  approvalItemKey,
  decideApprovalSnapshot,
  pendingApprovalItems,
  type PendingApprovalItem,
} from './pendingApprovalGroups';
const target = {
  sessionId: 'chat',
  agentId: 'agent',
  deviceId: 'device',
  workspaceId: 'workspace',
};
const approval = (id: string): SessionPausedAction =>
  ({
    id,
    type: 'tool',
    status: 'pending',
    createdAt: new Date(),
    agentId: 'agent',
    sessionId: 'chat',
    tool: { name: 'p1_file', arguments: { action: 'view' } },
  }) as SessionPausedAction;
const conversation = (approvals: SessionPausedAction[]): SessionConversation =>
  ({
    id: 'chat',
    agentId: 'agent',
    sessionContext: { deviceId: 'device', workspaceId: 'workspace' },
    pendingApprovals: approvals,
  }) as SessionConversation;
const item = (id: string): PendingApprovalItem => ({ ...target, approval: approval(id) });

describe('pending approval groups', () => {
  it('shows all unresolved native requests once and excludes manual/resolved/foreign requests', () => {
    const manual = { ...approval('manual'), type: 'manual' } as SessionPausedAction;
    const resolved = { ...approval('resolved'), status: 'approved' } as SessionPausedAction;
    const foreign = { ...approval('foreign'), sessionId: 'other-chat' };
    expect(
      pendingApprovalItems(
        conversation([approval('a'), approval('a'), approval('b'), manual, resolved, foreign]),
        target
      ).map(row => row.approval.id)
    ).toEqual(['a', 'b']);
  });
  it('rejects a colliding chat belonging to another device or agent', () => {
    expect(() =>
      pendingApprovalItems(conversation([approval('a')]), { ...target, deviceId: 'other' })
    ).toThrow('owner changed');
    expect(() =>
      pendingApprovalItems(conversation([approval('a')]), { ...target, agentId: 'other' })
    ).toThrow('owner changed');
  });
  it('an authoritative empty list overrides an old pausedAction', () => {
    expect(
      pendingApprovalItems({ ...conversation([]), pausedAction: approval('old') }, target)
    ).toEqual([]);
  });
  it('bulk approval uses a deduplicated click snapshot and reports partial failures independently', async () => {
    const source = [item('a'), item('a'), item('b'), item('c')];
    const calls: string[] = [];
    const result = await decideApprovalSnapshot(source, async row => {
      calls.push(row.approval.id);
      if (row.approval.id === 'a') source.push(item('later'));
      if (row.approval.id === 'b') throw Error('denied');
    });
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(result.resolved).toEqual([approvalItemKey(item('a')), approvalItemKey(item('c'))]);
    expect(result.failed).toEqual([approvalItemKey(item('b'))]);
  });
  it('stops remaining decisions when the account or workspace changes', async () => {
    let current = true;
    const calls: string[] = [];
    await decideApprovalSnapshot(
      [item('a'), item('b')],
      async row => {
        calls.push(row.approval.id);
        current = false;
      },
      () => current
    );
    expect(calls).toEqual(['a']);
  });
});
