export type SessionRuntimeEntry = {
  status?: 'active' | 'stopped' | 'ended';
  isStreaming?: boolean;
  hasPendingApproval?: boolean;
  awaitingUserMessage?: boolean;
  pausedAction?: unknown;
};

export type ChatInputRuntimeStateDerivationParams = {
  loading: boolean;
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

const isSessionEntryActive = (entry: SessionRuntimeEntry | undefined): boolean => {
  if (!entry || entry.status === 'stopped' || entry.status === 'ended') {
    return false;
  }
  return Boolean(
    entry.isStreaming === true ||
    entry.hasPendingApproval === true ||
    entry.pausedAction != null ||
    entry.status === 'active'
  );
};

const hasActivePendingApproval = (entry: SessionRuntimeEntry | undefined): boolean =>
  Boolean(
    entry && entry.status !== 'stopped' && entry.status !== 'ended' && entry.hasPendingApproval
  );

const hasLiveStreaming = (entry: SessionRuntimeEntry | undefined): boolean =>
  Boolean(entry && entry.status !== 'stopped' && entry.status !== 'ended' && entry.isStreaming);

export const deriveChatInputRuntimeState = ({
  loading,
  awaitingUserMessage,
  isChatActive,
  wasManuallyStoppedSession,
  effectivePendingApprovalPending,
  currentSessionHasPausedAction = false,
  isVoiceMode,
  message,
  isVisiblePendingApprovalPending,
  canSend,
  hasPendingApprovalForMessage,
  activeSessionEntry,
  streamKeySessionEntry,
}: ChatInputRuntimeStateDerivationParams) => {
  const sessionIsActive = isSessionEntryActive(activeSessionEntry);
  const streamSessionActive = isSessionEntryActive(streamKeySessionEntry);
  const hasPendingApprovalHint =
    effectivePendingApprovalPending ||
    currentSessionHasPausedAction ||
    hasActivePendingApproval(activeSessionEntry) ||
    hasActivePendingApproval(streamKeySessionEntry);
  const hasActiveRunSignals =
    !awaitingUserMessage &&
    Boolean(
      loading || hasPendingApprovalHint || sessionIsActive || streamSessionActive || isChatActive
    );
  const hasLiveRunSignals =
    !awaitingUserMessage &&
    Boolean(
      loading ||
      hasLiveStreaming(activeSessionEntry) ||
      hasLiveStreaming(streamKeySessionEntry) ||
      isChatActive
    );
  const stopAvailable = !wasManuallyStoppedSession && hasLiveRunSignals;
  const showQueuePendingButton = Boolean(
    !isVisiblePendingApprovalPending &&
    message.trim().length > 0 &&
    (isVoiceMode || hasActiveRunSignals)
  );
  const sendDisabled = !canSend && !hasPendingApprovalForMessage;

  return {
    sessionIsActive,
    stopAvailable,
    showQueuePendingButton,
    sendDisabled,
  };
};
