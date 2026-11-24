import { isNativeApprovalPausedAction, type SessionPausedAction } from '@aglit-ai/types';

export interface SessionActivityEntry {
  status?: 'active' | 'stopped' | 'ended';
  executionStatus?:
    | 'running'
    | 'queued'
    | 'resuming'
    | 'interrupted'
    | 'unfinished'
    | 'blocked'
    | 'completed'
    | string;
  isStreaming?: boolean;
  providerProcessAlive?: boolean;
  /** A terminal event ended this turn; a resident provider may still be alive. */
  turnEnded?: boolean;
  hasPendingApproval?: boolean;
  prewarm?: boolean;
  awaitingUserMessage?: boolean;
  pausedAction?: SessionPausedAction | null;
}

export interface SessionActivityState {
  hasSessionRecord: boolean;
  isStopped: boolean;
  isEnded: boolean;
  isUnfinished: boolean;
  isNeedsAttention: boolean;
  isAwaitingUserMessage: boolean;
  isRunActive: boolean;
  canShowRunControls: boolean;
}

export const hasPendingNativeUserInput = (
  // Accepts the session store's and the wire (history summary) paused action.
  action: Pick<SessionPausedAction, 'status'> & { type?: string; userInputRequest?: unknown } | null | undefined
): boolean =>
  action?.status === 'pending' && action.type === 'manual' && action.userInputRequest != null;

export const deriveSessionActivityState = (
  entry: SessionActivityEntry | undefined,
  options?: { optimisticRunActive?: boolean }
): SessionActivityState => {
  const durableExecutionStatus = entry?.executionStatus?.trim().toLowerCase();
  const hasDurableExecutionActiveStatus =
    durableExecutionStatus === 'running' ||
    durableExecutionStatus === 'queued' ||
    durableExecutionStatus === 'resuming';
  const hasDurableUnfinishedStatus =
    hasDurableExecutionActiveStatus ||
    durableExecutionStatus === 'interrupted' ||
    durableExecutionStatus === 'unfinished' ||
    durableExecutionStatus === 'blocked';
  const hasDurableStatus = hasDurableUnfinishedStatus || durableExecutionStatus === 'completed';
  const hasDurableCompletedStatus = durableExecutionStatus === 'completed';
  const hasLiveProviderProcess = entry?.providerProcessAlive === true && entry?.turnEnded !== true;
  const awaitingUserMessage = entry?.awaitingUserMessage === true || hasPendingNativeUserInput(entry?.pausedAction);
  const isEnded =
    !hasLiveProviderProcess &&
    (hasDurableCompletedStatus || (!hasDurableUnfinishedStatus && entry?.status === 'ended'));
  const isStopped =
    !hasLiveProviderProcess &&
    !isEnded &&
    (!hasDurableUnfinishedStatus || entry?.turnEnded === true) &&
    !awaitingUserMessage &&
    (entry?.status === 'stopped' || entry?.turnEnded === true);
  const isUnfinished = !isEnded && (hasDurableUnfinishedStatus || (!isStopped && Boolean(entry)));
  const hasActivePausedAction = isNativeApprovalPausedAction(entry?.pausedAction);
  const isAwaitingUserMessage = !isStopped && !isEnded &&
    awaitingUserMessage;
  const isNeedsAttention =
    durableExecutionStatus === 'blocked' ||
    isAwaitingUserMessage ||
    entry?.hasPendingApproval === true;
  const isClarificationWait =
    isAwaitingUserMessage &&
    (!hasLiveProviderProcess || entry?.status === 'stopped') &&
    !hasActivePausedAction &&
    entry?.hasPendingApproval !== true;
  const hasActiveStatus =
    entry?.status === 'active' && entry?.prewarm !== true && !isClarificationWait;
  const hasLiveRunSignal =
    entry?.isStreaming === true || entry?.hasPendingApproval === true || hasActivePausedAction;
  const canShowRunControls =
    options?.optimisticRunActive === true ||
    (!isStopped &&
      !isEnded &&
      entry?.turnEnded !== true &&
      !isClarificationWait &&
      (!hasDurableStatus ||
        hasLiveProviderProcess ||
        hasDurableExecutionActiveStatus ||
        hasLiveRunSignal));
  const isRunActive =
    !isClarificationWait &&
    canShowRunControls &&
    Boolean(
      options?.optimisticRunActive === true ||
      hasLiveProviderProcess ||
      hasDurableExecutionActiveStatus ||
      hasLiveRunSignal ||
      (!hasDurableStatus && (hasActiveStatus || hasLiveRunSignal)) ||
      false
    );

  return {
    hasSessionRecord: Boolean(entry),
    isStopped,
    isEnded,
    isUnfinished,
    isNeedsAttention,
    isAwaitingUserMessage,
    isRunActive,
    canShowRunControls,
  };
};
