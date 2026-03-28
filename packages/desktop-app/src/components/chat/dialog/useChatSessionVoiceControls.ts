import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';

import { runtimeAPI } from '../../../api/runtime-api';
import type { View } from '../../../stores/pageStore';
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

type VoiceRecordingState =
  | 'idle'
  | 'starting'
  | 'connecting'
  | 'recording'
  | 'processing'
  | 'error';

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
      if (windowed || !hasElectronOverlay) {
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

  return { handleHeaderMicToggle };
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
      const initResult = await runtimeAPI.initSession({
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

      const sendResult = await runtimeAPI.sendMessage(reportPrompt, lucasAgentId, lucasSessionId);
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

export type UseChatSettingsVoiceControlsParams = {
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
