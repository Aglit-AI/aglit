import {
  deriveSessionActivityState,
  type SessionActivityEntry,
} from '../../../stores/sessionActivityState';
import type { Dispatch, SetStateAction } from 'react';
import type { ChatAttachmentPayload } from './types';

export type SessionRuntimeEntry = SessionActivityEntry;

export type ChatInputRuntimeStateDerivationParams = {
  loading: boolean;
  localSendPending?: boolean;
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

type AutoLaunchPayload = {
  message: string;
  clientMessageId?: string;
  attachments?: ChatAttachmentPayload[] | null;
  onDeliveryFailure?: () => void;
};

/** Clear the submitted draft before slow file reads, retaining recovery and newer edits. */
export const prepareChatSend = async <T>(
  sentDraft: string,
  setMessage: Dispatch<SetStateAction<string>>,
  prepare: () => Promise<T>
): Promise<T> => {
  setMessage(current => clearChatDraftAfterProgrammaticSend(current, sentDraft));
  try {
    return await prepare();
  } catch (error) {
    setMessage(current => restoreChatDraftAfterFailedSend(current, sentDraft));
    throw error;
  }
};

export const sendAutoLaunchMessage = async (
  payload: AutoLaunchPayload,
  setMessage: Dispatch<SetStateAction<string>>,
  handleStream: (payload: AutoLaunchPayload) => Promise<void>
): Promise<void> => {
  const sentDraft = payload.message.trim();
  let deliveryFailureReported = false;
  setMessage(current => clearChatDraftAfterProgrammaticSend(current, sentDraft));
  const restoreDraft = () => {
    if (deliveryFailureReported) return;
    deliveryFailureReported = true;
    setMessage(current => restoreChatDraftAfterFailedSend(current, sentDraft));
    payload.onDeliveryFailure?.();
  };
  try {
    await handleStream({ ...payload, onDeliveryFailure: restoreDraft });
  } catch (error) {
    restoreDraft();
    throw error;
  }
};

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
  executions: Array<{
    toolExecutionContext?: { status?: string };
    metadata?: unknown;
  }>;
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
  localSendPending = false,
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
    localSendPending ||
    (isChatActive &&
      !activity.isEnded &&
      !activity.isStopped &&
      (loading || hasExecutingToolExecution) &&
      !awaitingUserMessage &&
      !wasManuallyStoppedSession &&
      !activity.isAwaitingUserMessage);
  const sessionIsActive =
    activity.isUnfinished || activity.isAwaitingUserMessage || optimisticRunActive;
  // Canonical activity already distinguishes an input wait from a live provider or
  // approval. A stale input-wait flag must not hide Stop after dispatch catches up.
  const hasActiveRunSignals = activity.isRunActive || optimisticRunActive;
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
