export type DeferredToolStatus = 'pending' | 'completed' | 'failed';

export type DeferredPendingReceipt = {
  status: 'pending';
  toolExecutionId: string;
  toolName: string;
  timeoutMs: number;
  nextAction: {
    tool: 'p1_system';
    action: 'wait';
    tool_execution_id: string;
  };
  recoveryTimeoutMs?: number;
  sessionAssetPath?: string;
};

export type DeferredActionResult = {
  action: 'view_tool_result';
  status: DeferredToolStatus;
  toolExecutionId: string;
  toolName: string;
  isExecuting: boolean;
  isError: boolean;
  nextStepHint?: string;
  fallbackHint?: string;
  orphanedExecution?: true;
  response?: Record<string, unknown>;
};

export type DeferredActionAudit = Omit<
  DeferredActionResult,
  'response' | 'nextStepHint' | 'fallbackHint'
>;

export const buildDeferredPendingReceipt = (params: {
  toolExecutionId: string;
  toolName: string;
  timeoutMs: number;
  recoveryTimeoutMs?: number | null;
  sessionAssetPath?: string | null;
}): DeferredPendingReceipt => ({
  status: 'pending',
  toolExecutionId: params.toolExecutionId,
  toolName: params.toolName,
  timeoutMs: params.timeoutMs,
  nextAction: {
    tool: 'p1_system',
    action: 'wait',
    tool_execution_id: params.toolExecutionId,
  },
  ...(typeof params.recoveryTimeoutMs === 'number'
    ? { recoveryTimeoutMs: params.recoveryTimeoutMs }
    : {}),
  ...(params.sessionAssetPath ? { sessionAssetPath: params.sessionAssetPath } : {}),
});

export const buildDeferredActionResult = (
  params: Omit<DeferredActionResult, 'action'>
): DeferredActionResult => ({
  action: 'view_tool_result',
  ...params,
});

export const buildDeferredActionAudit = (result: DeferredActionResult): DeferredActionAudit => {
  const {
    response: _response,
    nextStepHint: _nextStepHint,
    fallbackHint: _fallbackHint,
    ...audit
  } = result;
  return audit;
};

const isPendingApprovalStatus = (value: unknown): boolean =>
  value === 'pending' || value === 'pending_approval' || value === 'PENDING_APPROVAL';

export const isPendingNativeApprovalRecord = (
  parsed: Record<string, unknown> | null | undefined
): boolean => {
  if (!parsed || typeof parsed !== 'object') {
    return false;
  }
  const metadata =
    parsed.metadata && typeof parsed.metadata === 'object'
      ? (parsed.metadata as Record<string, unknown>)
      : {};
  const response =
    parsed.response && typeof parsed.response === 'object'
      ? (parsed.response as Record<string, unknown>)
      : {};
  return (
    isPendingApprovalStatus(metadata.approvalStatus) ||
    // A deferred execution's `pending` receipt is not a user decision.
    response.status === 'pending_approval' ||
    response.status === 'PENDING_APPROVAL' ||
    parsed.content === 'PENDING_APPROVAL'
  );
};
