import type { RuntimeApi } from '@aglit-ai/types';

export type OversightItem = RuntimeApi.ApprovalOversightItem;
export type OversightApproval = RuntimeApi.ApprovalOversightApproval;
export type OversightResult = RuntimeApi.ApprovalOversightDecisionResult;

export const oversightKey = (row: OversightItem) =>
  JSON.stringify([row.deviceId, row.employeeId, row.sessionId, row.id]);
