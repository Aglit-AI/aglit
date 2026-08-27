import type { SessionPausedAction } from '@aglit-ai/types';

export interface SessionActivityEntry {
  status?: 'active' | 'stopped' | 'ended';
  isStreaming?: boolean;
  hasPendingApproval?: boolean;
  prewarm?: boolean;
  awaitingUserMessage?: boolean;
  pausedAction?: SessionPausedAction | null;
}

export interface SessionActivityState {
  hasSessionRecord: boolean;
  isStopped: boolean;
  isEnded: boolean;
  isAwaitingUserMessage: boolean;
  isRunActive: boolean;
  canShowRunControls: boolean;
}

const INACTIVE_AWAITING_SYSTEM_ACTIONS = new Set([
  'reply_to_user',
  'respond_to_user',
  'request_clarification',
]);

const isInactiveAwaitingUserAction = (
  pausedAction: SessionPausedAction | null | undefined
): boolean => {
  const tool = pausedAction?.tool;
  if (!tool || tool.name !== 'p1_system') {
    return false;
  }
  const args = tool.arguments;
  const action = typeof args?.action === 'string' ? args.action : null;
  const hasFinalMessage = typeof args?.finalMessage === 'string' && args.finalMessage.length > 0;
  return Boolean(
    (action && INACTIVE_AWAITING_SYSTEM_ACTIONS.has(action)) || (!action && hasFinalMessage)
  );
};

export const deriveSessionActivityState = (
  entry: SessionActivityEntry | undefined,
  options?: { optimisticRunActive?: boolean }
): SessionActivityState => {
  const isStopped = entry?.status === 'stopped';
  const isEnded = entry?.status === 'ended';
  const canShowRunControls = options?.optimisticRunActive === true || (!isStopped && !isEnded);
  const hasInactiveAwaitingAction = isInactiveAwaitingUserAction(entry?.pausedAction);
  const hasInactiveAwaitingUserState =
    entry?.awaitingUserMessage === true &&
    entry?.hasPendingApproval !== true &&
    (hasInactiveAwaitingAction || (entry?.isStreaming !== true && entry.pausedAction == null));
  const hasActiveStatus =
    entry?.status === 'active' && entry?.prewarm !== true && !hasInactiveAwaitingUserState;
  const hasActivePausedAction =
    entry?.pausedAction != null && !isInactiveAwaitingUserAction(entry.pausedAction);
  const isRunActive =
    canShowRunControls &&
    Boolean(
      options?.optimisticRunActive === true ||
      hasActiveStatus ||
      entry?.isStreaming === true ||
      entry?.hasPendingApproval === true ||
      hasActivePausedAction
    );

  return {
    hasSessionRecord: Boolean(entry),
    isStopped,
    isEnded,
    isAwaitingUserMessage: !isStopped && !isEnded && entry?.awaitingUserMessage === true,
    isRunActive,
    canShowRunControls,
  };
};
