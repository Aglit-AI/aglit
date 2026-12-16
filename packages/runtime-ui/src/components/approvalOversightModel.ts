import type { RuntimeApi } from '@aglit-ai/types';

export type OversightItem = RuntimeApi.ApprovalOversightItem;
export type OversightApproval = RuntimeApi.ApprovalOversightApproval;
export type OversightResult = RuntimeApi.ApprovalOversightDecisionResult;
/**
 * Card content the computer includes with its inventory, so a card renders with no
 * extra read. Absent when the computer did not include it; the card then reads it.
 */
export type NotificationPreview = { employeeName?: string; firstMessage?: string; requester?: string; model?: string; effort?: string; };
type ProjectedCardDetail = NotificationPreview & { lastReply?: string; lastReplyTruncated?: boolean; reviewReply?: true; lastReplyAt?: string; raisedAt?: string; finishedAt?: string };
export type ReviewChat = Pick<RuntimeApi.ApprovalOversightContext,
  'deviceId' | 'employeeId' | 'sessionId' | 'taskId' | 'taskName' | 'ticketId'> & ProjectedCardDetail & {
    /** Raw to-do records (normalize before use). */
    todos?: unknown[];
  };
export type SendNotificationAction = (
  work: (requestId: string) => Promise<void>, failureLabel?: string, retryKey?: string
) => void;

export type OpenTodoChat = Omit<ReviewChat, 'todos'> & {
    openTodoCount: number;
    stopReason?: 'reminder' | 'reassignment';
    waitingForResource?: 'pipeline' | 'shared';
    /** The first unfinished to-dos, raw (normalize before use). */
    openTodos?: unknown[];
  };

export const oversightKey = (row: OversightItem) =>
  JSON.stringify([row.deviceId, row.employeeId, row.sessionId, row.id]);
