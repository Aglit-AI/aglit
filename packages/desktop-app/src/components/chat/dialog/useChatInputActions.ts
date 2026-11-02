import { mobileNativeRuntimeBridge } from '../../../api/private-native-runtime';
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { ChatAttachmentPayload } from './types';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { ensureAskPrefix } from '../../../utils/messagePrefix';
import { resolveChatSendText } from './chatInputSessionActivity';
import {
  clearChatDraftAfterProgrammaticSend,
  deriveChatInputRuntimeState,
  resolveChatInputRuntimeSessionIds,
  restoreChatDraftAfterFailedSend,
} from './chatInputRuntimeState';

type HandleStreamPayload = {
  message: string;
  suppressUserMessageLog?: boolean;
  recordUserMessage?: boolean;
  attachments?: ChatAttachmentPayload[] | null;
  voiceMode?: boolean;
  clientMessageId?: string;
  onDeliveryFailure?: () => void;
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
  onQueuedUserMessage?: () => void;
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
};

export const useChatInputRuntimeState = ({
  sessionIdForStreams,
  currentSessionId,
  sessionId,
  loading,
  localSendPending,
  hasExecutingToolExecution,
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
  const { effectiveSessionId, streamSessionId } = resolveChatInputRuntimeSessionIds({
    sessionIdForStreams,
    currentSessionId,
    sessionId,
  });
  const activeSessionEntry = useSessionStreamingStore(state =>
    effectiveSessionId ? state.activeSessions[effectiveSessionId] : undefined
  );
  const streamKeySessionEntry = useSessionStreamingStore(state =>
    streamSessionId ? state.activeSessions[streamSessionId] : undefined
  );
  const { sessionIsActive, stopAvailable, showQueuePendingButton, sendDisabled } =
    deriveChatInputRuntimeState({
      loading,
      localSendPending,
      hasExecutingToolExecution,
      awaitingUserMessage,
      isChatActive,
      wasManuallyStoppedSession,
      effectivePendingApprovalPending,
      currentSessionHasPausedAction,
      isVoiceMode,
      message,
      isVisiblePendingApprovalPending,
      canSend,
      hasPendingApprovalForMessage,
      activeSessionEntry,
      streamKeySessionEntry,
    });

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
  onQueuedUserMessage,
}: UseChatInputActionsParams) => {
  const handleSendMessage = useCallback(
    async (options?: {
      attachments?: ChatAttachmentPayload[] | null;
      clientMessageId?: string;
      message?: string;
      onDeliveryFailure?: () => void;
    }) => {
      const trimmed = (options?.message ?? message).trim();

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;
      const clientMessageId = options?.clientMessageId?.trim() || undefined;
      const sendText = resolveChatSendText(trimmed, Boolean(attachments?.length));
      if (!sendText) return;
      let deliveryFailureReported = false;
      const restoreDraft = () => {
        if (deliveryFailureReported) return;
        deliveryFailureReported = true;
        setMessage(current => restoreChatDraftAfterFailedSend(current, trimmed));
        options?.onDeliveryFailure?.();
      };

      setMessage(current => clearChatDraftAfterProgrammaticSend(current, trimmed));
      try {
        await handleStream({
          message: ensureAskPrefix(resolvedAgentName ?? agentId ?? undefined, sendText),
          attachments,
          ...(clientMessageId ? { clientMessageId } : {}),
          onDeliveryFailure: restoreDraft,
        });
      } catch (error) {
        restoreDraft();
        throw error;
      }
    },
    [resolvedAgentName, agentId, handleStream, message, setMessage]
  );

  const sendTextMessage = useCallback(
    async (
      text: string,
      options?: {
        attachments?: ChatAttachmentPayload[] | null;
        clearMatchingDraft?: boolean;
      }
    ) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      let clearedMatchingDraft = false;
      if (options?.clearMatchingDraft) {
        setMessage(current => {
          const nextDraft = clearChatDraftAfterProgrammaticSend(current, trimmed);
          clearedMatchingDraft = nextDraft !== current;
          return nextDraft;
        });
      }

      const restoreMatchingDraft = () => {
        if (!clearedMatchingDraft) return;
        setMessage(current => restoreChatDraftAfterFailedSend(current, trimmed));
      };

      try {
        await handleStream({
          message: ensureAskPrefix(resolvedAgentName ?? agentId ?? undefined, trimmed),
          attachments,
          onDeliveryFailure: restoreMatchingDraft,
        });
      } catch (error) {
        restoreMatchingDraft();
        throw error;
      }
    },
    [resolvedAgentName, agentId, handleStream, setMessage]
  );

  // An explicit retry is an ordinary user request. Only the backend scheduler may originate
  // internal recovery with a durable controller lease and verified provenance.
  const restartWithMessage = useCallback(
    async (text: string) => sendTextMessage(text),
    [sendTextMessage]
  );

  const sendVoiceMessage = useCallback(
    async (text: string, options?: { attachments?: ChatAttachmentPayload[] | null }) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      const restoreSpokenDraft = () => {
        setMessage(current => restoreChatDraftAfterFailedSend(current, trimmed));
      };
      try {
        await handleStream({
          message: ensureAskPrefix(resolvedAgentName ?? agentId ?? undefined, trimmed),
          voiceMode: true,
          attachments,
          onDeliveryFailure: restoreSpokenDraft,
        });
      } catch (error) {
        restoreSpokenDraft();
        throw error;
      }
    },
    [resolvedAgentName, agentId, handleStream, setMessage]
  );

  const handleQueueMessage = useCallback(
    async (messageOverride?: string) => {
      const trimmed = (messageOverride ?? message).trim();
      if (!trimmed) {
        return;
      }

      const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSessionId ?? null;
      if (!activeSessionId) {
        showError('Start the session before queuing a message.');
        return;
      }

      const storeState = useSessionStreamingStore.getState();
      onQueuedUserMessage?.();
      const isSessionActive = storeState.isActive(activeSessionId);
      if (mobileNativeRuntimeBridge()) {
        if (isSessionActive) {
          showError('Wait for the current phone task to finish before sending another message.');
          return;
        }
        await sendTextMessage(trimmed, { clearMatchingDraft: true });
        return;
      }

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
      });
    },
    [
      agentId,
      currentSessionId,
      handleStream,
      message,
      queueMessageToSession,
      sendTextMessage,
      onQueuedUserMessage,
      resolvedAgentName,
      sessionId,
      sessionIdRef,
      setMessage,
      showError,
    ]
  );

  const handleQueuePendingMessage = useCallback(
    async (messageOverride?: string) => {
      const trimmed = (messageOverride ?? message).trim();
      if (!trimmed) {
        return;
      }

      const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSessionId ?? null;
      if (!activeSessionId) {
        showError('No active session to queue message for.');
        return;
      }

      const storeState = useSessionStreamingStore.getState();
      onQueuedUserMessage?.();
      const isSessionActive = storeState.isActive(activeSessionId);
      if (mobileNativeRuntimeBridge()) {
        if (isSessionActive) {
          showError('Wait for the current phone task to finish before sending another message.');
          return;
        }
        await sendTextMessage(trimmed, { clearMatchingDraft: true });
        return;
      }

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
      });
    },
    [
      agentId,
      currentSessionId,
      handleStream,
      message,
      queueMessageToSession,
      sendTextMessage,
      onQueuedUserMessage,
      resolvedAgentName,
      sessionId,
      sessionIdRef,
      setMessage,
      showError,
    ]
  );

  return {
    handleSendMessage,
    sendTextMessage,
    restartWithMessage,
    sendVoiceMessage,
    handleQueueMessage,
    handleQueuePendingMessage,
  };
};
