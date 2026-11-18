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
): Promise<{ resolved: string[]; failed: string[]; firstError?: string }> {
  const resolved: string[] = [];
  const failed: string[] = [];
  let firstError: string | undefined;
  const snapshot = [...new Map(items.map(item => [approvalItemKey(item), item])).values()];
  for (const item of snapshot) {
    if (!isCurrent()) break;
    try {
      await decide(item);
      resolved.push(approvalItemKey(item));
    } catch (error) {
      failed.push(approvalItemKey(item));
      if (error instanceof Error && error.message) firstError ??= error.message;
    }
  }
  return { resolved, failed, firstError };
}
