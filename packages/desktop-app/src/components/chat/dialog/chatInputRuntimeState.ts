import {
  deriveSessionActivityState,
  type SessionActivityEntry,
} from '../../../stores/sessionActivityState';

export type SessionRuntimeEntry = SessionActivityEntry;

export type ChatInputRuntimeStateDerivationParams = {
  loading: boolean;
  hasExecutingToolExecution?: boolean;
  awaitingUserMessage: boolean;
  isChatActive: boolean;
  wasManuallyStoppedSession: boolean;
  effectivePendingApprovalPending: boolean;
  currentSessionHasPausedAction?: boolean;
  isVoiceMode: boolean;
  message: string;
  isVisiblePendingApprovalPending: boolean;
  canSend: boolean;
  hasPendingApprovalForMessage: boolean;
  activeSessionEntry?: SessionRuntimeEntry;
  streamKeySessionEntry?: SessionRuntimeEntry;
};

export const resolveChatInputRuntimeSessionIds = ({
  sessionIdForStreams,
  currentSessionId,
  sessionId,
}: {
  sessionIdForStreams: string | null;
  currentSessionId: string | null;
  sessionId: string | null;
}) => ({
  effectiveSessionId: currentSessionId ?? sessionId ?? sessionIdForStreams ?? null,
  streamSessionId: sessionIdForStreams,
});

export const restoreChatDraftAfterFailedSend = (currentDraft: string, sentDraft: string): string =>
  currentDraft.trim().length > 0 ? currentDraft : sentDraft;

export const clearChatDraftAfterProgrammaticSend = (
  currentDraft: string,
  sentDraft: string
): string => (currentDraft.trim() === sentDraft.trim() ? '' : currentDraft);

export const shouldQueueFollowUpForSession = (entry: SessionRuntimeEntry | undefined): boolean =>
  deriveSessionActivityState(entry).isRunActive;

export const canQueueActiveFollowUp = ({
  entry,
  message,
  isConnectionDegraded,
  hasPendingAttachments,
  isPublicLayout,
}: {
  entry: SessionRuntimeEntry | undefined;
  message: string;
  isConnectionDegraded: boolean;
  hasPendingAttachments: boolean;
  isPublicLayout: boolean;
}): boolean =>
  Boolean(
    message.trim() &&
    shouldQueueFollowUpForSession(entry) &&
    !isConnectionDegraded &&
    !hasPendingAttachments &&
    !isPublicLayout
  );

export const canSendChatMessage = ({
  loading,
  queueing,
  awaitingUserMessage,
  wasManuallyStoppedSession,
}: {
  loading: boolean;
  queueing: boolean;
  awaitingUserMessage: boolean;
  wasManuallyStoppedSession: boolean;
}): boolean => !queueing && (!loading || awaitingUserMessage || wasManuallyStoppedSession);

export const hasActiveToolExecution = ({
  awaitingUserMessage,
  sessionEnded,
  sessionStopped,
  executions,
}: {
  awaitingUserMessage: boolean;
  sessionEnded: boolean;
  sessionStopped: boolean;
  executions: Array<{ toolExecutionContext?: { status?: string }; metadata?: unknown }>;
}): boolean =>
  !awaitingUserMessage &&
  !sessionEnded &&
  !sessionStopped &&
  executions.some(execution => {
    const metadata = execution.metadata;
    return (
      execution.toolExecutionContext?.status === 'executing' ||
      (typeof metadata === 'object' &&
        metadata !== null &&
        'isExecuting' in metadata &&
        metadata.isExecuting === true)
    );
  });

export const deriveChatInputRuntimeState = ({
  loading,
  hasExecutingToolExecution = false,
  awaitingUserMessage,
  isChatActive,
  wasManuallyStoppedSession,
  isVoiceMode,
  message,
  isVisiblePendingApprovalPending,
  canSend,
  hasPendingApprovalForMessage,
  activeSessionEntry,
  streamKeySessionEntry,
}: ChatInputRuntimeStateDerivationParams) => {
  // The active-session store remains authoritative once it catches up. The explicit local
  // send/stop latch bridges the short interval between dispatching a turn and receiving the
  // first active-session update, so follow-ups switch from Send to Stop immediately.
  const authoritativeSessionEntry = activeSessionEntry ?? streamKeySessionEntry;
  const activity = deriveSessionActivityState(
    authoritativeSessionEntry as SessionActivityEntry | undefined
  );
  const optimisticRunActive =
    isChatActive &&
    (loading || (hasExecutingToolExecution && !activity.isEnded && !activity.isStopped)) &&
    !awaitingUserMessage &&
    !wasManuallyStoppedSession &&
    !activity.isAwaitingUserMessage;
  const sessionIsActive =
    activity.isUnfinished || activity.isAwaitingUserMessage || optimisticRunActive;
  const hasActiveRunSignals =
    (activity.isRunActive && !activity.isAwaitingUserMessage) || optimisticRunActive;
  const stopAvailable = hasActiveRunSignals;
  const showQueuePendingButton = Boolean(
    !isVisiblePendingApprovalPending &&
    message.trim().length > 0 &&
    (isVoiceMode || hasActiveRunSignals)
  );
  const sendDisabled = !canSend && !hasPendingApprovalForMessage && !showQueuePendingButton;

  return {
    sessionIsActive,
    stopAvailable,
    showQueuePendingButton,
    sendDisabled,
  };
};
