import { isNativeApprovalPausedAction, type SessionPausedAction } from '@aglit-ai/types';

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

export const deriveSessionActivityState = (
  entry: SessionActivityEntry | undefined,
  options?: { optimisticRunActive?: boolean }
): SessionActivityState => {
  const isStopped = entry?.status === 'stopped';
  const isEnded = entry?.status === 'ended';
  const canShowRunControls = options?.optimisticRunActive === true || (!isStopped && !isEnded);
  const isAwaitingUserMessage = !isStopped && !isEnded && entry?.awaitingUserMessage === true;
  const hasActiveStatus =
    entry?.status === 'active' && entry?.prewarm !== true && !isAwaitingUserMessage;
  const hasActivePausedAction = isNativeApprovalPausedAction(entry?.pausedAction);
  const isRunActive =
    canShowRunControls &&
    Boolean(
      options?.optimisticRunActive === true ||
      hasActiveStatus ||
      entry?.isStreaming === true ||
      entry?.hasPendingApproval === true ||
      hasActivePausedAction ||
      false
    );

  return {
    hasSessionRecord: Boolean(entry),
    isStopped,
    isEnded,
    isAwaitingUserMessage,
    isRunActive,
    canShowRunControls,
  };
};
