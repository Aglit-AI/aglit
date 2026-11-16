import {
  useCallback,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';

import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { runtimeAPI } from '../../../api/runtime-api';
import { executeTool } from '../../../hooks/useToolsAPI';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import { scheduleForegroundResume } from '../../../utils/foregroundResume';
import { ensureAskPrefix } from '../../../utils/messagePrefix';

type HandleStreamPayload = {
  message: string;
  suppressUserMessageLog?: boolean;
  recordUserMessage?: boolean;
};

type DebugWindow = Window & {
  __lastSendPressedAt?: number;
  __firstOutputLogged?: boolean;
  __firstTextDeltaLogged?: boolean;
};

export type UseChatSessionControlsParams = {
  employeeId: string | null | undefined;
  resolvedAgent: { id: string; name?: string } | null;
  currentSession: SessionConversation | null;
  sessionId: string | null;
  storeSessionKey: string | null;
  sessionIdRef: MutableRefObject<string | null>;
  isOpen: boolean;
  errorBanner: string | null;
  setErrorBanner: Dispatch<SetStateAction<string | null>>;
  hydrateSession: (sessionId: string, options?: { force?: boolean }) => Promise<void>;
  setMessage: Dispatch<SetStateAction<string>>;
  handleStream: (payload: HandleStreamPayload) => Promise<void>;
  storeMarkSessionStoppedLocally: (
    sessionId: string,
    options?: { suppressEnded?: boolean }
  ) => void;
  clearPausedAction: (sessionId: string) => void;
  setPendingToolApproval: Dispatch<SetStateAction<SessionPausedAction | null>>;
  setApprovingToolId: Dispatch<SetStateAction<string | null>>;
  setRejectingToolId: Dispatch<SetStateAction<string | null>>;
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  setLocallyAborted: Dispatch<SetStateAction<boolean>>;
  activeStreamControllerRef: MutableRefObject<AbortController | null>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setSlowTextFillerPending: Dispatch<SetStateAction<boolean>>;
  setSlowTextFillerText: Dispatch<SetStateAction<string>>;
  setStreamingOutput: Dispatch<SetStateAction<string>>;
  syntheticFillerTextRef: MutableRefObject<string | null>;
  clearStopLatch: () => void;
};

export const useChatSessionControls = (params: UseChatSessionControlsParams) => {
  const {
    employeeId,
    resolvedAgent,
    currentSession,
    sessionId,
    storeSessionKey,
    sessionIdRef,
    isOpen,
    errorBanner,
    setErrorBanner,
    hydrateSession,
    setMessage,
    handleStream,
    storeMarkSessionStoppedLocally,
    clearPausedAction,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    setCurrentSession,
    setLocallyAborted,
    activeStreamControllerRef,
    setLoading,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    syntheticFillerTextRef,
    clearStopLatch,
  } = params;

  const handleExamplePhraseClick = useCallback(
    (phrase: string) => {
      const clickedAt = performance.now();
      console.log(`⏱️ [FE:TIMING] Example phrase clicked at ${new Date().toISOString()}`);
      const debugWindow = window as DebugWindow;
      debugWindow.__lastSendPressedAt = clickedAt;
      debugWindow.__firstOutputLogged = false;
      debugWindow.__firstTextDeltaLogged = false;

      const trimmed = phrase.trim();
      if (!trimmed) {
        return;
      }
      setMessage('');
      void handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? employeeId ?? undefined, trimmed),
      });
    },
    [employeeId, handleStream, resolvedAgent?.name, setMessage]
  );

  const markSessionStoppedLocally = useCallback(
    (targetSessionId: string | null) => {
      if (!targetSessionId) {
        return;
      }

      storeMarkSessionStoppedLocally(targetSessionId, { suppressEnded: true });
      clearPausedAction(targetSessionId);
      setPendingToolApproval(null);
      setApprovingToolId(null);
      setRejectingToolId(null);

      const liveStreamStoreState = useLiveStreamStore.getState();
      const existingStreams = liveStreamStoreState.streams[targetSessionId];
      if (existingStreams) {
        Object.values(existingStreams).forEach(entry => {
          if (!entry) {
            return;
          }
          const nextStatus = entry.status === 'error' ? 'error' : 'ended';
          if (entry.status !== nextStatus) {
            liveStreamStoreState.updateStream(targetSessionId, {
              ...entry,
              status: nextStatus,
              updatedAt: Date.now(),
            });
          }
        });
      }
      setCurrentSession(prevState =>
        prevState && prevState.id === targetSessionId
          ? {
              ...prevState,
              lastActivity: new Date(),
            }
          : prevState
      );
    },
    [
      clearPausedAction,
      setApprovingToolId,
      setCurrentSession,
      setRejectingToolId,
      setPendingToolApproval,
      storeMarkSessionStoppedLocally,
    ]
  );

  const abortStreaming = useCallback(async () => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      console.warn('⚠️ [abortStreaming] No session ID to stop');
      return;
    }

    useRemoteNewChatLaunchStore.getState().clearLaunch(targetSessionId);
    markSessionStoppedLocally(targetSessionId);
    setLocallyAborted(true);

    const controller = activeStreamControllerRef.current;
    if (controller) {
      try {
        controller.abort();
      } catch (abortError) {
        console.warn('⚠️ [abortStreaming] Failed to abort active stream controller:', abortError);
      }
      activeStreamControllerRef.current = null;
    }

    setLoading(false);
    setSlowTextFillerPending(false);
    setSlowTextFillerText('');
    setStreamingOutput('');
    syntheticFillerTextRef.current = null;
    clearStopLatch();

    try {
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog(`🛑 [abortStreaming] Stopping session: ${targetSessionId}`);
      }
      const employeeIdentifier = resolvedAgent?.id ?? employeeId ?? null;
      try {
        await runtimeAPI.stopChat(targetSessionId, { source: 'stop_button' });
      } catch (stopApiError) {
        console.warn(
          '⚠️ [abortStreaming] stopRuntime API failed, falling back to p1_system stop_session:',
          stopApiError
        );
        await executeTool({
          toolName: 'p1_system',
          args: { action: 'stop_session', sessionId: targetSessionId },
          employeeId: employeeIdentifier ?? 'root-agent',
          x_aglit_ai_tool_reason: 'Stop session fallback from Console',
        });
      }
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog(`✅ [abortStreaming] Stop request sent for session: ${targetSessionId}`);
      }
    } catch (error) {
      console.error('❌ [abortStreaming] Failed to stop session:', error);
    }
  }, [
    resolvedAgent?.id,
    employeeId,
    currentSession?.id,
    sessionId,
    storeSessionKey,
    clearStopLatch,
    markSessionStoppedLocally,
    activeStreamControllerRef,
    setLoading,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    setLocallyAborted,
    sessionIdRef,
    syntheticFillerTextRef,
  ]);

  const clearErrorBanner = useCallback(() => setErrorBanner(null), [setErrorBanner]);

  const reconnectSession = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
    const targetEmployeeId = currentSession?.employeeId ?? employeeId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId) {
      return;
    }
    if (targetEmployeeId) {
      try {
        await sessionEventsManager.forceReconnect(targetSessionId, targetEmployeeId);
      } catch (error) {
        console.warn('[ChatDialogController] Failed to force reconnect session stream', {
          targetSessionId,
          targetEmployeeId,
          error,
        });
      }
    }
    await hydrateSession(targetSessionId, { force: true });
    setErrorBanner(null);
  }, [
    employeeId,
    currentSession?.employeeId,
    hydrateSession,
    resolvedAgent?.id,
    setErrorBanner,
    storeSessionKey,
    sessionIdRef,
  ]);

  useEffect(() => {
    if (!errorBanner || !isOpen) {
      return;
    }
    const timer = setTimeout(() => {
      void reconnectSession();
    }, 10000);
    return () => clearTimeout(timer);
  }, [errorBanner, isOpen, reconnectSession]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isOpen) {
      return;
    }

    let pendingResumeReconnect: ReturnType<typeof scheduleForegroundResume> | null = null;

    const scheduleSessionResumeReconnect = (source: string) => {
      if (!sessionIdRef.current) {
        return;
      }
      pendingResumeReconnect?.cancel();
      pendingResumeReconnect = scheduleForegroundResume(() => {
        if (!sessionIdRef.current) {
          return;
        }
        void reconnectSession();
        const targetEmployeeId = currentSession?.employeeId ?? employeeId ?? resolvedAgent?.id ?? null;
        if (targetEmployeeId) {
          void sessionEventsManager
            .subscribeToSession(sessionIdRef.current!, targetEmployeeId)
            .catch(err => {
              console.warn(`[ChatDialogController] Failed to resubscribe on ${source}`, err);
            });
        }
      });
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        scheduleSessionResumeReconnect('visibility change');
      }
    };

    const handleMobileAppStateChange = (event: Event) => {
      const detail = (event as CustomEvent<{ state?: string }>).detail;
      if (!detail || detail.state === 'active') {
        scheduleSessionResumeReconnect('mobile app foreground');
      }
    };

    document?.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('aglitMobileAppStateChange', handleMobileAppStateChange);
    return () => {
      pendingResumeReconnect?.cancel();
      document?.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('aglitMobileAppStateChange', handleMobileAppStateChange);
    };
  }, [employeeId, currentSession?.employeeId, isOpen, reconnectSession, resolvedAgent?.id, sessionIdRef]);

  return {
    handleExamplePhraseClick,
    markSessionStoppedLocally,
    abortStreaming,
    clearErrorBanner,
    reconnectSession,
  };
};

export {
  type UseChatSettingsVoiceControlsParams,
  type UseChatVoiceControlsParams,
  useChatAudioControls,
  useChatHeaderActions,
  useChatSettingsVoiceControls,
  useChatVoiceControls,
} from './useChatSessionVoiceControls';
