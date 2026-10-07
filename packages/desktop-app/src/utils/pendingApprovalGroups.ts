import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { isNativeApprovalPausedAction } from '@aglit-ai/types';
import type { ApprovalOwnerScope } from '../api/sessionRequestScope';

export type ApprovalChatTarget = {
  sessionId: string;
  agentId: string;
  deviceId?: string;
  workspaceId?: string;
  title?: string;
  ticketId?: string;
  taskId?: string;
};
export type PendingApprovalItem = ApprovalChatTarget & { approval: SessionPausedAction };
export const approvalItemKey = (item: PendingApprovalItem): string =>
  JSON.stringify([item.deviceId, item.workspaceId, item.agentId, item.sessionId, item.approval.id]);
export const approvalOwnerScope = (target: ApprovalChatTarget): ApprovalOwnerScope | undefined =>
  target.deviceId && target.workspaceId && target.agentId
    ? { deviceId: target.deviceId, workspaceId: target.workspaceId, agentId: target.agentId }
    : undefined;

export function pendingApprovalItems(
  conversation: SessionConversation,
  target: ApprovalChatTarget
): PendingApprovalItem[] {
  if (
    conversation.id !== target.sessionId ||
    conversation.agentId !== target.agentId ||
    (target.deviceId && conversation.sessionContext?.deviceId !== target.deviceId) ||
    (target.workspaceId && conversation.sessionContext?.workspaceId !== target.workspaceId)
  ) {
    throw new Error('Approval chat owner changed. Refresh the list.');
  }
  const approvals =
    conversation.pendingApprovals ?? (conversation.pausedAction ? [conversation.pausedAction] : []);
  const unique = new Map<string, PendingApprovalItem>();
  for (const approval of approvals) {
    if (
      !isNativeApprovalPausedAction(approval) ||
      approval.status !== 'pending' ||
      (approval.sessionId && approval.sessionId !== target.sessionId) ||
      (approval.agentId && approval.agentId !== target.agentId)
    )
      continue;
    const item = { ...target, approval };
    unique.set(approvalItemKey(item), item);
  }
  return [...unique.values()];
}

/** Approve only the displayed snapshot; new requests require another user decision. */
export async function decideApprovalSnapshot(
  items: readonly PendingApprovalItem[],
  decide: (item: PendingApprovalItem) => Promise<void>,
  isCurrent: () => boolean = () => true
): Promise<{ resolved: string[]; failed: string[] }> {
  const resolved: string[] = [];
  const failed: string[] = [];
  const snapshot = [...new Map(items.map(item => [approvalItemKey(item), item])).values()];
  for (const item of snapshot) {
    if (!isCurrent()) break;
    try {
      await decide(item);
      resolved.push(approvalItemKey(item));
    } catch {
      failed.push(approvalItemKey(item));
    }
  }
  return { resolved, failed };
}
