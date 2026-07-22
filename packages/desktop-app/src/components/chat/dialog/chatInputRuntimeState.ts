import {
  deriveSessionActivityState,
  type ActiveSessionEntry,
} from '../../../stores/sessionStreamingStore';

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

export const deriveChatInputRuntimeState = ({
  isVoiceMode,
  message,
  isVisiblePendingApprovalPending,
  canSend,
  hasPendingApprovalForMessage,
  activeSessionEntry,
  streamKeySessionEntry,
}: ChatInputRuntimeStateDerivationParams) => {
  // The active-session store is the sole owner of composer lifecycle state. UI request flags,
  // rendered tool records, and transient stream text may lag or briefly disappear during
  // reconciliation, so they must never select Send versus Stop.
  const authoritativeSessionEntry = activeSessionEntry ?? streamKeySessionEntry;
  const activity = deriveSessionActivityState(
    authoritativeSessionEntry as ActiveSessionEntry | undefined
  );
  const sessionIsActive = activity.isRunActive;
  const hasActiveRunSignals = !activity.isAwaitingUserMessage && sessionIsActive;
  const stopAvailable = hasActiveRunSignals;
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
