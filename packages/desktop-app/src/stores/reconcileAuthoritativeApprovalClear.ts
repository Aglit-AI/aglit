import type { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

type ApprovalClearState = {
  sessionContext?: SessionConversation['sessionContext'];
  toolExecutions: ToolExecutionRecord[];
};

export const reconcileAuthoritativeApprovalClear = (
  existing: SessionConversation,
  incoming: SessionConversation,
  sessionContext: ApprovalClearState['sessionContext'],
  toolExecutions: ApprovalClearState['toolExecutions']
): ApprovalClearState => {
  const isAuthoritativeClear =
    Object.prototype.hasOwnProperty.call(incoming, 'pausedAction') &&
    incoming.pausedAction === null;
  if (!isAuthoritativeClear) return { sessionContext, toolExecutions };

  // A null pausedAction resolves one exact approval identity. Historical executions unrelated to
  // that request remain visible, while stale sessionStorage state cannot restore its controls.
  const resolvedApprovalId =
    existing.pausedAction?.status === 'pending' ? existing.pausedAction.id : null;
  return {
    sessionContext:
      sessionContext?.hasPendingApproval === true
        ? { ...sessionContext, hasPendingApproval: false }
        : sessionContext,
    toolExecutions: resolvedApprovalId
      ? toolExecutions.filter(execution => execution.id !== resolvedApprovalId)
      : toolExecutions,
  };
};
