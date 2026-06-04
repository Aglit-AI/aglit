import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { ChatAttachmentPayload } from './types';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { ensureAskPrefix } from '../../../utils/messagePrefix';

type HandleStreamPayload = {
  message: string;
  suppressUserMessageLog?: boolean;
  recordUserMessage?: boolean;
  attachments?: ChatAttachmentPayload[] | null;
  voiceMode?: boolean;
};

export type UseChatInputActionsParams = {
  agentId: string | null | undefined;
  resolvedAgentName: string | null | undefined;
  message: string;
  setMessage: Dispatch<SetStateAction<string>>;
  sessionId: string | null;
  sessionIdRef: MutableRefObject<string | null>;
  currentSessionId: string | null | undefined;
  showError: (message: string) => void;
  handleStream: (payload: HandleStreamPayload) => Promise<void>;
  queueMessageToSession: (
    text: string,
    options: {
      sessionId?: string | null;
      clearInput?: boolean;
      toolReason: string;
      toast?: string;
      noSessionMessage?: string;
    }
  ) => Promise<boolean>;
};

export type UseChatInputRuntimeStateParams = {
  sessionIdForStreams: string | null;
  currentSessionId: string | null;
  sessionId: string | null;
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
};

const isSessionEntryActive = (
  entry:
    | {
        status?: 'active' | 'stopped' | 'ended';
        isStreaming?: boolean;
        hasPendingApproval?: boolean;
        awaitingUserMessage?: boolean;
        pausedAction?: unknown;
      }
    | undefined
): boolean => {
  if (!entry || entry.status === 'stopped' || entry.status === 'ended') {
    return false;
  }
  return Boolean(
    entry.isStreaming === true ||
    entry.hasPendingApproval === true ||
    entry.pausedAction != null ||
    (entry.status === 'active' && entry.awaitingUserMessage !== true)
  );
};

export const useChatInputRuntimeState = ({
  sessionIdForStreams,
  currentSessionId,
  sessionId,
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
}: UseChatInputRuntimeStateParams) => {
  const effectiveSessionId = sessionIdForStreams ?? currentSessionId ?? sessionId ?? null;
  const activeSessionEntry = useSessionStreamingStore(state =>
    effectiveSessionId ? state.activeSessions[effectiveSessionId] : undefined
  );
  const streamKeySessionEntry = useSessionStreamingStore(state =>
    sessionIdForStreams ? state.activeSessions[sessionIdForStreams] : undefined
  );
  const sessionIsActive = isSessionEntryActive(activeSessionEntry);
  const hasPendingApprovalHint =
    effectivePendingApprovalPending ||
    currentSessionHasPausedAction ||
    activeSessionEntry?.hasPendingApproval === true ||
    streamKeySessionEntry?.hasPendingApproval === true;
  const streamSessionActive = isSessionEntryActive(streamKeySessionEntry);
  const hasActiveRunSignals =
    !awaitingUserMessage &&
    Boolean(
      loading || hasPendingApprovalHint || sessionIsActive || streamSessionActive || isChatActive
    );
  const stopAvailable = !wasManuallyStoppedSession && hasActiveRunSignals;
  const showQueuePendingButton = Boolean(
    !isVisiblePendingApprovalPending &&
    (isVoiceMode ? message.trim().length > 0 : isChatActive && !awaitingUserMessage)
  );
  const sendDisabled = !canSend && !hasPendingApprovalForMessage;

  return {
    effectiveSessionId,
    sessionIsActive,
    stopAvailable,
    showQueuePendingButton,
    sendDisabled,
  };
};

export const useChatInputActions = ({
  agentId,
  resolvedAgentName,
  message,
  setMessage,
  sessionId,
  sessionIdRef,
  currentSessionId,
  showError,
  handleStream,
  queueMessageToSession,
}: UseChatInputActionsParams) => {
  const handleSendMessage = useCallback(
    async (options?: { attachments?: ChatAttachmentPayload[] | null }) => {
      const trimmed = message.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      setMessage('');
      await handleStream({
        message: ensureAskPrefix(resolvedAgentName ?? agentId ?? undefined, trimmed),
        attachments,
      });
    },
    [resolvedAgentName, agentId, handleStream, message, setMessage]
  );

  const sendTextMessage = useCallback(
    async (text: string, options?: { attachments?: ChatAttachmentPayload[] | null }) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      await handleStream({
        message: ensureAskPrefix(resolvedAgentName ?? agentId ?? undefined, trimmed),
        attachments,
      });
    },
    [resolvedAgentName, agentId, handleStream]
  );

  const restartWithMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      await handleStream({
        message: ensureAskPrefix(resolvedAgentName ?? agentId ?? undefined, trimmed),
        suppressUserMessageLog: true,
        recordUserMessage: false,
      });
    },
    [resolvedAgentName, agentId, handleStream]
  );

  const sendVoiceMessage = useCallback(
    async (text: string, options?: { attachments?: ChatAttachmentPayload[] | null }) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      await handleStream({
        message: ensureAskPrefix(resolvedAgentName ?? agentId ?? undefined, trimmed),
        voiceMode: true,
        attachments,
      });
    },
    [resolvedAgentName, agentId, handleStream]
  );

  const handleQueueMessage = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      return;
    }

    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSessionId ?? null;
    if (!activeSessionId) {
      showError('Start the session before queuing a message.');
      return;
    }

    const storeState = useSessionStreamingStore.getState();
    const isSessionActive = storeState.isActive(activeSessionId);

    if (!isSessionActive) {
      console.log(
        '📤 [ChatDialog] Session inactive, queueing message as follow-up:',
        activeSessionId
      );
      await queueMessageToSession(trimmed, {
        sessionId: activeSessionId,
        clearInput: true,
        toolReason: 'UI: Resume inactive session with follow-up message',
      });
      return;
    }
    await queueMessageToSession(trimmed, {
      sessionId: activeSessionId,
      clearInput: true,
      toolReason: 'UI: Queue message for next tool response',
      toast: 'Message queued for next tool response.',
    });
  }, [
    agentId,
    currentSessionId,
    handleStream,
    message,
    queueMessageToSession,
    resolvedAgentName,
    sessionId,
    sessionIdRef,
    setMessage,
    showError,
  ]);

  const handleQueuePendingMessage = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      return;
    }

    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSessionId ?? null;
    if (!activeSessionId) {
      showError('No active session to queue message for.');
      return;
    }

    const storeState = useSessionStreamingStore.getState();
    const isSessionActive = storeState.isActive(activeSessionId);

    if (!isSessionActive) {
      console.log(
        '📤 [ChatDialog] Session inactive, queueing pending message as follow-up:',
        activeSessionId
      );
      await queueMessageToSession(trimmed, {
        sessionId: activeSessionId,
        clearInput: true,
        toolReason: 'UI: Resume inactive session with pending follow-up message',
      });
      return;
    }
    await queueMessageToSession(trimmed, {
      sessionId: activeSessionId,
      clearInput: true,
      toolReason: 'UI: Queue pending message for next tool response',
      toast: 'Message queued for next tool response.',
    });
  }, [
    agentId,
    currentSessionId,
    handleStream,
    message,
    queueMessageToSession,
    resolvedAgentName,
    sessionId,
    sessionIdRef,
    setMessage,
    showError,
  ]);

  return {
    handleSendMessage,
    sendTextMessage,
    restartWithMessage,
    sendVoiceMessage,
    handleQueueMessage,
    handleQueuePendingMessage,
  };
};
