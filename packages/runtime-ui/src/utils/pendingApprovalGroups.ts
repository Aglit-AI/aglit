import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { isNativeApprovalPausedAction } from '@aglit-ai/types';
import type { ApprovalOwnerScope } from '../api/sessionRequestScope';

export type ApprovalChatTarget = {
  sessionId: string;
  employeeId: string;
  deviceId?: string;
  title?: string;
  ticketId?: string;
  taskId?: string;
};
export type PendingApprovalItem = ApprovalChatTarget & { approval: SessionPausedAction };
export const approvalItemKey = (item: PendingApprovalItem): string =>
  JSON.stringify([item.deviceId, item.employeeId, item.sessionId, item.approval.id]);
export const approvalOwnerScope = (target: ApprovalChatTarget): ApprovalOwnerScope | undefined =>
  target.deviceId && target.employeeId
    ? { deviceId: target.deviceId, employeeId: target.employeeId }
    : undefined;

export function pendingApprovalItems(
  conversation: SessionConversation,
  target: ApprovalChatTarget
): PendingApprovalItem[] {
  if (
    conversation.id !== target.sessionId ||
    conversation.employeeId !== target.employeeId ||
    (target.deviceId && conversation.sessionContext?.deviceId !== target.deviceId)
  ) {
    throw new Error('Approval chat owner changed. Refresh the list.');
  }
  const approvals =
    [...(conversation.pendingApprovals ?? []), ...(conversation.pausedAction ? [conversation.pausedAction] : [])];
  const unique = new Map<string, PendingApprovalItem>();
  for (const approval of approvals) {
    if (
      (!isNativeApprovalPausedAction(approval) && approval.type !== 'manual') ||
      approval.status !== 'pending' ||
      (approval.sessionId && approval.sessionId !== target.sessionId) ||
      (approval.employeeId && approval.employeeId !== target.employeeId)
    )
      continue;
    const item = { ...target, title: target.title?.trim() || conversation.title?.trim(), approval };
    const key = approvalItemKey(item);
    // A stale pausedAction must never re-enable an ended execution.
    if (!unique.get(key)?.approval.executionDisconnected) unique.set(key, item);
  }
  // Filter after deduplication so a stale pausedAction cannot revive an ended tool.
  return [...unique.values()].filter(({ approval }) =>
    approval.type === 'manual' || !approval.executionDisconnected
  ).sort((a, b) =>
    new Date(a.approval.createdAt).getTime() - new Date(b.approval.createdAt).getTime()
  );
}
