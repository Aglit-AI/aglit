import type { RuntimeApi } from '@aglit-ai/types';

export type OversightItem = RuntimeApi.ApprovalOversightItem;
export type OversightApproval = RuntimeApi.ApprovalOversightApproval;
export type OversightResult = RuntimeApi.ApprovalOversightDecisionResult;
export type OpenTodoChat = Pick<RuntimeApi.ApprovalOversightContext,
  'deviceId' | 'employeeId' | 'sessionId' | 'taskId' | 'taskName' | 'ticketId'> & {
    openTodoCount: number;
  };

export const oversightKey = (row: OversightItem) =>
  JSON.stringify([row.deviceId, row.employeeId, row.sessionId, row.id]);
