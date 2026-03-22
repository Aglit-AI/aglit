import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';

import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { chatAPI } from '../../../api/chat-api';
import { executeTool } from '../../../hooks/useToolsAPI';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import type { View } from '../../../stores/pageStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import { ensureAskPrefix } from '../../../utils/messagePrefix';
import {
  getChatLaunchError,
  getChatLaunchSessionId,
  resolveLatestChatSessionId,
} from '../../../utils/chatLaunchResult';
import {
  getStoredAudioDevice,
  getStoredAudioOutputDevice,
  storeAudioDevice,
  storeAudioOutputDevice,
} from '../voice/VoiceWaveButton';
import { ROOT_AGENT_ID } from './types';
import type { ChatUIMode } from './types';

type HandleStreamPayload = {
  message: string;
  suppressUserMessageLog?: boolean;
  recordUserMessage?: boolean;
};

type VoiceRecordingState =
  | 'idle'
  | 'starting'
  | 'connecting'
  | 'recording'
  | 'processing'
  | 'error';

type DebugWindow = Window & {
  __lastSendPressedAt?: number;
  __firstOutputLogged?: boolean;
  __firstTextDeltaLogged?: boolean;
};

export type UseChatSessionControlsParams = {
  agentId: string | null | undefined;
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
    agentId,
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
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId ?? undefined, trimmed),
      });
    },
    [agentId, handleStream, resolvedAgent?.name, setMessage]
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
      const agentIdentifier = resolvedAgent?.id ?? agentId ?? null;
      try {
        await chatAPI.stopChat(targetSessionId);
      } catch (stopApiError) {
        console.warn(
          '⚠️ [abortStreaming] stopChat API failed, falling back to p1_system stop_session:',
          stopApiError
        );
        await executeTool({
          toolName: 'p1_system',
          args: { action: 'stop_session', sessionId: targetSessionId },
          agentId: agentIdentifier ?? 'root-agent',
          x_aglit_ai_tool_reason: 'UI: Stop session fallback',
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
    agentId,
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
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId) {
      return;
    }
    if (targetAgentId) {
      try {
        await sessionEventsManager.forceReconnect(targetSessionId, targetAgentId);
      } catch (error) {
        console.warn('[ChatDialogController] Failed to force reconnect session stream', {
          targetSessionId,
          targetAgentId,
          error,
        });
      }
    }
    await hydrateSession(targetSessionId, { force: true });
    setErrorBanner(null);
  }, [
    agentId,
    currentSession?.agentId,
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
    if (typeof document === 'undefined' || !isOpen) {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && sessionIdRef.current) {
        void reconnectSession();
        const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
        if (targetAgentId) {
          void sessionEventsManager
            .subscribeToSession(sessionIdRef.current!, targetAgentId)
            .catch(err => {
              console.warn(
                '[ChatDialogController] Failed to resubscribe on visibility change',
                err
              );
            });
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [agentId, currentSession?.agentId, isOpen, reconnectSession, resolvedAgent?.id, sessionIdRef]);

  return {
    handleExamplePhraseClick,
    markSessionStoppedLocally,
    abortStreaming,
    clearErrorBanner,
    reconnectSession,
  };
};

export type UseChatVoiceControlsParams = {
  agentId: string | null | undefined;
  mode: ChatUIMode;
  isOpen: boolean;
  isVoiceMode: boolean;
  setIsVoiceMode: Dispatch<SetStateAction<boolean>>;
  recordingState: VoiceRecordingState;
  startRecording: (overrideSessionId?: string) => Promise<void>;
  stopRecording: () => Promise<null>;
  setIdle: () => void;
  hasElectronOverlay: boolean;
  windowed: boolean;
  ensureSessionForVoice: () => Promise<string | null>;
  setPreferredUIMode: (mode: 'text' | 'voice') => Promise<void>;
  setVoiceTranscription: Dispatch<SetStateAction<string | null>>;
  stopTTSPlayback: () => void;
  showError: (message: string) => void;
  voiceModeTransitioningRef: MutableRefObject<boolean>;
  voiceModeOverrideRef: MutableRefObject<{ value: boolean; timestamp: number } | null>;
  skipIntroOnToggleRef: MutableRefObject<boolean>;
  autoSpeakStartRef: MutableRefObject<boolean>;
  voiceTranscriptionTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  sessionIdForStreams: string | null;
  setDictating: (sessionId: string, value: boolean) => void;
  voiceSessionId: string | null;
  voiceCommand: 'start' | 'stop' | null;
  clearVoiceCommand: (sessionId: string) => void;
  dictationCommand: 'start' | 'stop' | null;
  clearDictationCommand: (sessionId: string) => void;
  isMicMuted: boolean;
  setIsMicMuted: Dispatch<SetStateAction<boolean>>;
};

export const useChatVoiceControls = ({
  agentId,
  mode,
  isOpen,
  isVoiceMode,
  setIsVoiceMode,
  recordingState,
  startRecording,
  stopRecording,
  setIdle,
  hasElectronOverlay,
  windowed,
  ensureSessionForVoice,
  setPreferredUIMode,
  setVoiceTranscription,
  stopTTSPlayback,
  showError,
  voiceModeTransitioningRef,
  voiceModeOverrideRef,
  skipIntroOnToggleRef,
  autoSpeakStartRef,
  voiceTranscriptionTimerRef,
  sessionIdForStreams,
  setDictating,
  voiceSessionId,
  voiceCommand,
  clearVoiceCommand,
  dictationCommand,
  clearDictationCommand,
  isMicMuted,
  setIsMicMuted,
}: UseChatVoiceControlsParams) => {
  const startVoiceSession = useCallback(async () => {
    if (recordingState !== 'idle' && recordingState !== 'error') {
      return;
    }

    if (voiceModeTransitioningRef.current) {
      return;
    }

    if (recordingState === 'error') {
      setIdle();
    }

    if (!agentId || agentId.trim().length === 0) {
      console.error('❌ [startVoiceSession] Cannot start voice chat - no agentId');
      showError('Cannot start voice chat: No agent selected');
      return;
    }

    voiceModeTransitioningRef.current = true;
    try {
      if (!isVoiceMode) {
        if (mode !== 'voice') {
          skipIntroOnToggleRef.current = true;
        }
        setIsVoiceMode(true);
      }
      const ensuredSessionId = await ensureSessionForVoice();
      if (!ensuredSessionId) {
        showError('Cannot start voice chat: session init failed');
        if (mode !== 'voice') {
          setIsVoiceMode(false);
        }
        return;
      }
      setPreferredUIMode('voice').catch(err => {
        console.warn('[ChatDialog] Failed to persist UI mode preference:', err);
      });
      setVoiceTranscription(null);
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
      if (windowed) {
        await startRecording(ensuredSessionId);
      } else if (!hasElectronOverlay) {
        await startRecording(ensuredSessionId);
      }
    } catch (error) {
      console.error('❌ Failed to start live chat:', error);
      showError(`Failed to start live chat: ${error}`);
      if (mode !== 'voice') {
        setIsVoiceMode(false);
      }
    } finally {
      voiceModeTransitioningRef.current = false;
    }
  }, [
    agentId,
    ensureSessionForVoice,
    hasElectronOverlay,
    isVoiceMode,
    mode,
    recordingState,
    setIdle,
    setIsVoiceMode,
    setPreferredUIMode,
    setVoiceTranscription,
    showError,
    skipIntroOnToggleRef,
    startRecording,
    voiceModeTransitioningRef,
    voiceTranscriptionTimerRef,
    windowed,
  ]);

  const stopVoiceSession = useCallback(async () => {
    if (voiceModeTransitioningRef.current) {
      return;
    }

    voiceModeTransitioningRef.current = true;
    try {
      if (recordingState === 'recording' || recordingState === 'connecting') {
        await stopRecording();
      }
      stopTTSPlayback();
      setVoiceTranscription(null);
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
      voiceModeOverrideRef.current = { value: false, timestamp: Date.now() };
      setIsVoiceMode(false);
      setPreferredUIMode('text').catch(err => {
        console.warn('[ChatDialog] Failed to persist UI mode preference:', err);
      });
    } catch (error) {
      console.error('❌ Failed to stop live chat:', error);
      setIsVoiceMode(false);
    } finally {
      voiceModeTransitioningRef.current = false;
      setIdle();
    }
  }, [
    recordingState,
    setIdle,
    setIsVoiceMode,
    setPreferredUIMode,
    setVoiceTranscription,
    stopRecording,
    stopTTSPlayback,
    voiceModeOverrideRef,
    voiceModeTransitioningRef,
    voiceTranscriptionTimerRef,
  ]);

  useEffect(() => {
    if (!voiceSessionId) return;
    if (voiceCommand === 'start') {
      void startVoiceSession();
      clearVoiceCommand(voiceSessionId);
    } else if (voiceCommand === 'stop') {
      void stopVoiceSession();
      clearVoiceCommand(voiceSessionId);
    }
  }, [clearVoiceCommand, startVoiceSession, stopVoiceSession, voiceCommand, voiceSessionId]);

  const startDictation = useCallback(async () => {
    if (recordingState !== 'idle') {
      return;
    }
    try {
      const ensuredSessionId = await ensureSessionForVoice();
      if (!ensuredSessionId) {
        console.warn('[ChatDialog] Dictation start skipped: no session available');
        return;
      }
      setDictating(ensuredSessionId, true);
      await startRecording(ensuredSessionId);
    } catch (error) {
      console.error('❌ Failed to start dictation:', error);
      if (sessionIdForStreams) {
        setDictating(sessionIdForStreams, false);
      }
    }
  }, [ensureSessionForVoice, recordingState, sessionIdForStreams, setDictating, startRecording]);

  const stopDictation = useCallback(async () => {
    try {
      if (recordingState === 'recording' || recordingState === 'connecting') {
        await stopRecording();
      }
      if (sessionIdForStreams) {
        setDictating(sessionIdForStreams, false);
      }
    } catch (error) {
      console.error('❌ Failed to stop dictation:', error);
    } finally {
      setIdle();
    }
  }, [recordingState, sessionIdForStreams, setDictating, setIdle, stopRecording]);

  useEffect(() => {
    if (!voiceSessionId) return;
    if (dictationCommand === 'start') {
      void startDictation();
      clearDictationCommand(voiceSessionId);
    } else if (dictationCommand === 'stop') {
      void stopDictation();
      clearDictationCommand(voiceSessionId);
    }
  }, [clearDictationCommand, dictationCommand, startDictation, stopDictation, voiceSessionId]);

  useEffect(() => {
    if (!isOpen) {
      autoSpeakStartRef.current = false;
      return;
    }

    if (mode !== 'voice') {
      autoSpeakStartRef.current = false;
      return;
    }

    if (!agentId || agentId.trim().length === 0) {
      return;
    }

    if (!autoSpeakStartRef.current && recordingState === 'idle') {
      autoSpeakStartRef.current = true;
      void startVoiceSession();
    }
  }, [agentId, autoSpeakStartRef, isOpen, mode, recordingState, startVoiceSession]);

  useEffect(() => {
    const shouldSkip = isVoiceMode && mode !== 'voice';
    if (shouldSkip) {
      skipIntroOnToggleRef.current = true;
    }
    if (!isVoiceMode) {
      skipIntroOnToggleRef.current = false;
    }
  }, [isVoiceMode, mode, skipIntroOnToggleRef]);

  const handleHeaderMicToggle = useCallback(async () => {
    if (isMicMuted || recordingState === 'idle') {
      try {
        setIsMicMuted(false);
        await startRecording();
      } catch (error) {
        console.error('Failed to resume recording:', error);
      }
    } else if (recordingState === 'recording' || recordingState === 'connecting') {
      try {
        setIsMicMuted(true);
        await stopRecording();
      } catch (error) {
        console.error('Failed to mute recording:', error);
      }
    }
  }, [isMicMuted, recordingState, setIsMicMuted, startRecording, stopRecording]);

  return {
    handleHeaderMicToggle,
  };
};

type UseChatHeaderActionsParams = {
  agentId: string;
  agentName?: string | null;
  resolvedAgentName: string;
  agentNavigationId?: string | null;
  currentSessionId: string | null;
  sessionIdForStreams: string | null;
  sessionId: string | null;
  setCurrentView: (view: View) => void;
  showInfo: (message: string, durationMs?: number) => void;
  showError: (message: string) => void;
};

export const useChatHeaderActions = ({
  agentId,
  agentName,
  resolvedAgentName,
  agentNavigationId,
  currentSessionId,
  sessionIdForStreams,
  sessionId,
  setCurrentView,
  showInfo,
  showError,
}: UseChatHeaderActionsParams) => {
  const buildLucasIssueReportPrompt = useCallback(() => {
    const sourceSessionId = currentSessionId ?? sessionIdForStreams ?? sessionId ?? 'unknown';
    const sourceAgentName = resolvedAgentName || agentName || agentId;
    return [
      'Please triage and fix a custom tool/agent issue I just hit.',
      '',
      'Issue context:',
      `- Source agent: ${sourceAgentName}`,
      `- Source agentId: ${agentId}`,
      `- Source sessionId: ${sourceSessionId}`,
      '',
      'Action requested:',
      '- Ask me focused follow-up questions to reproduce.',
      '- Identify likely root cause and impacted tool/agent code.',
      '- Propose and implement a concrete fix plan.',
    ].join('\n');
  }, [agentId, agentName, currentSessionId, resolvedAgentName, sessionId, sessionIdForStreams]);

  const handleReportIssue = useCallback(async () => {
    const lucasAgentId = ROOT_AGENT_ID;
    const reportPrompt = buildLucasIssueReportPrompt();

    try {
      const initResult = await chatAPI.initSession({
        agentId: lucasAgentId,
        userInitiated: true,
        focus: false,
      });
      const lucasSessionId =
        getChatLaunchSessionId(initResult) ?? (await resolveLatestChatSessionId(lucasAgentId));
      if (!lucasSessionId) {
        throw new Error(getChatLaunchError(initResult, 'Failed to initialize Lucas chat'));
      }

      const electronAPI = (
        window as Window & {
          electronAPI?: {
            avatarMode?: {
              enable?: (
                agentId: string,
                sessionId: string | null,
                mode: 'text' | 'voice',
                options?: {
                  agentName?: string;
                  skipMinimize?: boolean;
                  skipIntroPhrase?: boolean;
                  summonMessage?: string;
                }
              ) => Promise<{ success: boolean; error?: string }>;
            };
          };
        }
      ).electronAPI;

      if (electronAPI?.avatarMode?.enable) {
        const overlayResult = await electronAPI.avatarMode.enable(
          lucasAgentId,
          lucasSessionId,
          'text',
          {
            agentName: 'Lucas',
            skipMinimize: true,
            skipIntroPhrase: true,
            summonMessage: reportPrompt,
          }
        );
        if (overlayResult?.success) {
          setCurrentView('chat');
          return;
        }
      }

      const sendResult = await chatAPI.sendMessage(reportPrompt, lucasAgentId, lucasSessionId);
      if (!sendResult?.success) {
        throw new Error(sendResult?.error || 'Failed to send issue report to Lucas');
      }

      setCurrentView('chat');
      showInfo('Started a Lucas issue-report chat.', 5000);
    } catch (error) {
      console.error('[ChatDialog] Failed to start Lucas issue-report chat:', error);
      showError('Failed to start a Lucas issue-report chat.');
    }
  }, [buildLucasIssueReportPrompt, setCurrentView, showError, showInfo]);

  const handleAgentClick = useCallback(() => {
    setCurrentView('agents');
    if (agentNavigationId) {
      window.dispatchEvent(
        new CustomEvent('chat-dialog:navigate-agent', { detail: { agentId: agentNavigationId } })
      );
    }
  }, [agentNavigationId, setCurrentView]);

  return {
    handleReportIssue,
    handleAgentClick,
  };
};

export const useChatAudioControls = () => {
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState<string | undefined>(
    () => getStoredAudioDevice() ?? undefined
  );
  const [selectedAudioOutputDeviceId, setSelectedAudioOutputDeviceId] = useState<
    string | undefined
  >(() => getStoredAudioOutputDevice() ?? undefined);

  const handleAudioDeviceSelect = useCallback((deviceId: string) => {
    setSelectedAudioDeviceId(deviceId);
    storeAudioDevice(deviceId);
  }, []);

  const handleAudioOutputDeviceSelect = useCallback((deviceId: string) => {
    setSelectedAudioOutputDeviceId(deviceId);
    storeAudioOutputDevice(deviceId);
  }, []);

  return {
    selectedAudioDeviceId,
    selectedAudioOutputDeviceId,
    handleAudioDeviceSelect,
    handleAudioOutputDeviceSelect,
  };
};

type UseChatSettingsVoiceControlsParams = {
  setTTSVolume: (value: number) => void;
  ttsVolume: number;
  isVoiceMode: boolean;
  isMicMuted: boolean;
  recordingState: VoiceRecordingState;
  micAudioLevel: number;
  isWakeWordListening: boolean;
  isApprovalListening: boolean;
  handleHeaderMicToggle: () => Promise<void>;
  selectedAudioDeviceId: string | undefined;
  selectedAudioOutputDeviceId: string | undefined;
  handleAudioDeviceSelect: (deviceId: string) => void;
  handleAudioOutputDeviceSelect: (deviceId: string) => void;
};

export const useChatSettingsVoiceControls = ({
  setTTSVolume,
  ttsVolume,
  isVoiceMode,
  isMicMuted,
  recordingState,
  micAudioLevel,
  isWakeWordListening,
  isApprovalListening,
  handleHeaderMicToggle,
  selectedAudioDeviceId,
  selectedAudioOutputDeviceId,
  handleAudioDeviceSelect,
  handleAudioOutputDeviceSelect,
}: UseChatSettingsVoiceControlsParams) => {
  const handleTtsVolumeChange = useCallback(
    (value: number) => {
      const clamped = Math.min(1, Math.max(0, value));
      setTTSVolume(clamped);
    },
    [setTTSVolume]
  );

  const voiceControls = useMemo(
    () => ({
      isVoiceMode,
      isMicMuted,
      recordingState,
      micAudioLevel,
      isWakeWordListening,
      isApprovalListening,
      selectedAudioDeviceId,
      onSelectDevice: handleAudioDeviceSelect,
      onToggleMic: handleHeaderMicToggle,
      ttsVolume,
      onTtsVolumeChange: handleTtsVolumeChange,
      selectedAudioOutputDeviceId,
      onSelectAudioOutputDevice: handleAudioOutputDeviceSelect,
    }),
    [
      handleAudioDeviceSelect,
      handleAudioOutputDeviceSelect,
      handleHeaderMicToggle,
      handleTtsVolumeChange,
      isApprovalListening,
      isMicMuted,
      isVoiceMode,
      isWakeWordListening,
      micAudioLevel,
      recordingState,
      selectedAudioDeviceId,
      selectedAudioOutputDeviceId,
      ttsVolume,
    ]
  );

  return {
    handleTtsVolumeChange,
    voiceControls,
  };
};
