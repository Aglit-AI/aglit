import {
  deriveSessionActivityState,
  type SessionActivityEntry,
} from '../../../stores/sessionActivityState';

export type SessionRuntimeEntry = SessionActivityEntry;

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
    authoritativeSessionEntry as SessionActivityEntry | undefined
  );
  const sessionIsActive = activity.isRunActive || activity.isAwaitingUserMessage;
  const hasActiveRunSignals = activity.isRunActive && !activity.isAwaitingUserMessage;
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
