/**
 * useVoiceSession - Voice Mode State and Logic
 *
 * Consolidates all voice-related state and hooks that were scattered in ChatDialog.
 * This hook manages:
 * - TTS playback (useVoicePlayback)
 * - Audio recording (useAudioRecorder)
 * - Voice transcription state
 * - Phoneme scheduling for lip sync
 * - Voice WebSocket connection
 *
 * ChatDialog passes this hook's output to VoiceChatContainer for rendering.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { SpeakerSegment } from '../../../hooks/useAudioRecorder';
import { useAudioRecorder } from '../../../hooks/useAudioRecorder';
import { useVoicePlayback } from '../../../hooks/useVoicePlayback';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { fetchArrayBufferWithSignedHeaders } from '../../shared/SecureMedia';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import type { TTSPhoneme } from './types';

// Voice-specific constants and helpers (inline to avoid util files)
const EARLY_ENDPOINT_DEBOUNCE_MS = 150;
const EARLY_ENDPOINT_MIN_CHARS = 3;
const EARLY_ENDPOINT_SHORT_WORDS = 1;
const EARLY_ENDPOINT_MAX_SHORT_CHARS = 12;

const normalizeSpokenText = (value: string): string =>
  value.toLowerCase().replace(/\s+/g, ' ').trim();

const shouldEndpointPartial = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed.length < EARLY_ENDPOINT_MIN_CHARS) {
    return false;
  }
  if (/[.!?]$/.test(trimmed)) {
    return true;
  }
  const words = trimmed.split(/\s+/);
  if (words.length <= EARLY_ENDPOINT_SHORT_WORDS && trimmed.length <= EARLY_ENDPOINT_MAX_SHORT_CHARS) {
    return true;
  }
  return false;
};

/** Voice WebSocket event types that need external handling */
export type VoiceExternalEvent =
  | { type: 'session_stop_command' }
  | { type: 'voice_approval_result'; spokenResponse?: string }
  | { type: 'session_paused'; data?: unknown };

export interface UseVoiceSessionOptions {
  /** Whether voice mode is active */
  enabled: boolean;
  /** Session ID for voice (fallback generated if not yet created) */
  voiceSessionId: string;
  /** Agent ID */
  agentId: string;
  /** Agent name for context */
  agentName?: string;
  /** Agent wake words */
  wakeWords?: string[];
  /** Selected audio input device */
  audioDeviceId?: string;
  /** Whether window is focused (for audio control) */
  windowFocused: boolean;
  /** Whether this is the overlay window */
  isOverlayWindow: boolean;
  /** Whether overlay exists (main window should disable audio) */
  hasOverlay: boolean;
  /** Whether voice server loop is enabled */
  serverLoopEnabled: boolean;
  /** Callback to send a message */
  onSendMessage: (text: string) => Promise<void>;
  /** Callback for events that need external handling (session_stop_command, voice_approval_result, session_paused) */
  onExternalEvent?: (event: VoiceExternalEvent) => void;
}

export interface VoiceSessionState {
  // Recording state
  recordingState: 'idle' | 'starting' | 'connecting' | 'recording' | 'processing' | 'error';
  micAudioLevel: number;
  speakerSegments: SpeakerSegment[];
  isWakeWordListening: boolean;
  isWebSocketConnected: boolean;
  isWebSocketTTSPlaying: boolean;
  llmResponse: string | null;

  // TTS state
  isTTSPlaying: boolean;
  ttsAudioLevel: number;
  ttsAudioStartTime: number | null;
  phonemeSchedule: TTSPhoneme[];

  // Transcription state
  voiceTranscription: string | null;
  voiceAssistantResponse: string | null;
  voiceError: string | null;
  lastUserMessage: string | null;

  // Greeting trigger (increment to trigger greeting in VoiceChatContainer)
  greetingTrigger: number;

  // Actions
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  setIdle: () => void;
  playTTSAudio: (audioPath: string, phonemes?: TTSPhoneme[]) => Promise<void>;
  queueTTSAudio: (buffer: ArrayBuffer) => void;
  stopTTSPlayback: () => void;
  setVoiceTranscription: (text: string | null) => void;
  setVoiceAssistantResponse: (text: string | null) => void;
  setLastUserMessage: (text: string | null) => void;
  setPhonemeSchedule: (phonemes: TTSPhoneme[]) => void;
  triggerGreeting: () => void;
  clearBargeIn: () => void;
  /** Check if barge-in is currently active (TTS playback should be blocked) */
  isBargeInActive: () => boolean;
  /** Reset voice state (for session changes) */
  resetVoiceRefs: () => void;

  // WebSocket
  connectWebSocket: () => void;
  disconnectWebSocket: () => void;
}

export function useVoiceSession(options: UseVoiceSessionOptions): VoiceSessionState {
  const {
    enabled,
    voiceSessionId,
    agentId,
    agentName,
    wakeWords,
    audioDeviceId,
    windowFocused,
    isOverlayWindow,
    hasOverlay,
    serverLoopEnabled,
    onSendMessage,
    onExternalEvent,
  } = options;

  // TTS playback
  const {
    queueAudio: queueTTSAudio,
    stopPlayback: stopTTSPlayback,
    isPlaying: isTTSPlaying,
    audioLevel: ttsAudioLevel,
    audioStartTime: ttsAudioStartTime,
  } = useVoicePlayback({
    debug: false,
    disabled: !isOverlayWindow && !windowFocused,
  });

  // Voice state
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);
  const [voiceAssistantResponse, setVoiceAssistantResponse] = useState<string | null>(null);
  const [lastUserMessage, setLastUserMessage] = useState<string | null>(null);
  const [phonemeSchedule, setPhonemeSchedule] = useState<TTSPhoneme[]>([]);
  const [isWakeWordListening, setIsWakeWordListening] = useState(false);

  // Refs for voice processing
  const voiceTranscriptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bargeInUntilRef = useRef<number>(0);
  const partialCommitTimerRef = useRef<number | null>(null);
  const lastPartialRef = useRef<string>('');
  const earlyCommitRef = useRef<{ text: string; timestamp: number } | null>(null);
  const playedSpeakAudioRef = useRef<Set<string>>(new Set());

  // Greeting trigger state
  const [greetingTrigger, setGreetingTrigger] = useState(0);
  const triggerGreeting = useCallback(() => {
    setGreetingTrigger(prev => prev + 1);
  }, []);

  // Audio recorder
  const {
    startRecording,
    stopRecording,
    setIdle,
    recordingState,
    audioLevel: micAudioLevel,
    speakerSegments,
    error: voiceError,
    llmResponse,
    isWebSocketConnected,
    isWebSocketTTSPlaying,
    connectWebSocket,
    disconnectWebSocket,
  } = useAudioRecorder({
    sessionId: voiceSessionId,
    agentId,
    agentName: agentName ?? agentId,
    deviceId: audioDeviceId,
    debug: false,
    disabled: !isOverlayWindow && hasOverlay,
    isTTSPlaying,
    enableIntentClassification: enabled,
    serverLoop: serverLoopEnabled,
    wakeWords,
    onTranscription: text => {
      const trimmed = text.trim();
      if (!trimmed || trimmed.length < 2) return;

      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      bargeInUntilRef.current = 0;
      setVoiceTranscription(trimmed);

      // Start timer to fade out transcription
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
      }
      voiceTranscriptionTimerRef.current = setTimeout(() => {
        setVoiceTranscription(null);
      }, 5000);

      setVoiceAssistantResponse(null);

      // Check for early commit match
      const normalizedFinal = normalizeSpokenText(trimmed);
      const earlyCommit = earlyCommitRef.current;
      if (earlyCommit) {
        const normalizedEarly = normalizeSpokenText(earlyCommit.text);
        if (
          Date.now() - earlyCommit.timestamp < 5000 &&
          (normalizedFinal.startsWith(normalizedEarly) ||
            normalizedEarly.startsWith(normalizedFinal))
        ) {
          earlyCommitRef.current = null;
          return;
        }
      }

      if (!serverLoopEnabled) {
        void onSendMessage(trimmed);
      }
    },
    onPartialTranscription: text => {
      const trimmed = text.trim();
      if (!trimmed) return;

      setVoiceTranscription(trimmed);

      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }

      lastPartialRef.current = trimmed;

      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }

      if (!shouldEndpointPartial(trimmed)) return;

      partialCommitTimerRef.current = window.setTimeout(() => {
        partialCommitTimerRef.current = null;
        if (lastPartialRef.current !== trimmed) return;
        if (Date.now() < bargeInUntilRef.current) return;

        earlyCommitRef.current = { text: trimmed, timestamp: Date.now() };
        if (!serverLoopEnabled) {
          void onSendMessage(trimmed);
        }
      }, EARLY_ENDPOINT_DEBOUNCE_MS);
    },
    onEvent: event => {
      // Handle interrupt - stop TTS only, don't abort session
      if (event.type === 'interrupt') {
        bargeInUntilRef.current = Date.now() + 2000;
        if (partialCommitTimerRef.current !== null) {
          window.clearTimeout(partialCommitTimerRef.current);
          partialCommitTimerRef.current = null;
        }
        earlyCommitRef.current = null;
        stopTTSPlayback();
        setVoiceAssistantResponse(null);
      }
      // Handle wake word listening state
      if (event.type === 'wake_word_listening') {
        setIsWakeWordListening(event.active ?? false);
      } else if (event.type === 'wake_word_detected') {
        setIsWakeWordListening(false);
      }

      // Forward external events that need higher-level handling
      if (event.type === 'session_stop_command') {
        onExternalEvent?.({ type: 'session_stop_command' });
      } else if (event.type === 'voice_approval_result') {
        if (event.spokenResponse) {
          setVoiceAssistantResponse(event.spokenResponse);
        }
        onExternalEvent?.({ type: 'voice_approval_result', spokenResponse: event.spokenResponse });
      } else if (event.type === 'session_paused') {
        onExternalEvent?.({ type: 'session_paused', data: (event as { data?: unknown }).data });
      }
    },
    onTTSAudio: buffer => {
      queueTTSAudio(buffer);
    },
  });

  // TTS playback function
  const playTTSAudio = useCallback(
    async (audioPath: string, phonemes?: TTSPhoneme[]) => {
      if (Date.now() < bargeInUntilRef.current) return;
      if (playedSpeakAudioRef.current.has(audioPath)) return;

      const resolved =
        resolveSessionAssetSrc([audioPath]) ??
        (audioPath.startsWith('/session-assets/') ? audioPath : null);
      if (!resolved) return;

      try {
        playedSpeakAudioRef.current.add(audioPath);
        if (phonemes && phonemes.length > 0) {
          setPhonemeSchedule(phonemes);
        }
        const audioBuffer = await fetchArrayBufferWithSignedHeaders(resolved);
        queueTTSAudio(audioBuffer);
      } catch (err) {
        console.error('[useVoiceSession] playTTSAudio error:', err);
        playedSpeakAudioRef.current.delete(audioPath);
      }
    },
    [queueTTSAudio]
  );

  // Clear barge-in state
  const clearBargeIn = useCallback(() => {
    bargeInUntilRef.current = 0;
  }, []);

  // Check if barge-in is active
  const isBargeInActive = useCallback(() => {
    return Date.now() < bargeInUntilRef.current;
  }, []);

  // Reset voice refs (for session changes)
  const resetVoiceRefs = useCallback(() => {
    lastPartialRef.current = '';
    earlyCommitRef.current = null;
    if (partialCommitTimerRef.current !== null) {
      window.clearTimeout(partialCommitTimerRef.current);
      partialCommitTimerRef.current = null;
    }
  }, []);

  // Clear phoneme schedule when TTS stops
  useEffect(() => {
    if (!isTTSPlaying) {
      // Keep schedule briefly for smooth transition
      const timer = setTimeout(() => {
        setPhonemeSchedule([]);
      }, 200);
      return () => clearTimeout(timer);
    }
  }, [isTTSPlaying]);

  // Reset state when disabled
  useEffect(() => {
    if (!enabled) {
      setVoiceTranscription(null);
      setVoiceAssistantResponse(null);
      setPhonemeSchedule([]);
      setIsWakeWordListening(false);
      playedSpeakAudioRef.current.clear();
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
    }
  }, [enabled]);

  // ============================================================================
  // SYNC STATE TO voiceSessionStore
  // This enables VoiceChatContainer and other components to read state directly
  // from the store instead of receiving props, eliminating prop drilling.
  // ============================================================================
  const storeActions = useVoiceSessionStore.getState();

  // Sync recording state (map from useAudioRecorder states to store states)
  useEffect(() => {
    if (!voiceSessionId) return;
    // Map connecting/error to simpler store states
    const mappedState = recordingState === 'connecting'
      ? 'recording'
      : recordingState === 'error'
        ? 'idle'
        : recordingState as 'idle' | 'recording' | 'processing';
    storeActions.setRecordingState(voiceSessionId, mappedState);
  }, [voiceSessionId, recordingState, storeActions]);

  // Sync mic audio level (throttled via store's debounceMs)
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setMicAudioLevel(voiceSessionId, micAudioLevel);
  }, [voiceSessionId, micAudioLevel, storeActions]);

  // Sync TTS playback state
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setTTSPlaying(voiceSessionId, isTTSPlaying);
  }, [voiceSessionId, isTTSPlaying, storeActions]);

  // Sync TTS audio level
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setTTSAudioLevel(voiceSessionId, ttsAudioLevel);
  }, [voiceSessionId, ttsAudioLevel, storeActions]);

  // Sync phoneme schedule
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setPhonemeSchedule(voiceSessionId, phonemeSchedule, ttsAudioStartTime);
  }, [voiceSessionId, phonemeSchedule, ttsAudioStartTime, storeActions]);

  // Sync transcription
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setVoiceTranscription(voiceSessionId, voiceTranscription);
  }, [voiceSessionId, voiceTranscription, storeActions]);

  // Sync assistant response
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setVoiceAssistantResponse(voiceSessionId, voiceAssistantResponse);
  }, [voiceSessionId, voiceAssistantResponse, storeActions]);

  // Sync last user message
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setLastUserMessage(voiceSessionId, lastUserMessage);
  }, [voiceSessionId, lastUserMessage, storeActions]);

  // Sync speaker segments
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setSpeakerSegments(voiceSessionId, speakerSegments);
  }, [voiceSessionId, speakerSegments, storeActions]);

  // Sync voice error
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setVoiceError(voiceSessionId, voiceError);
  }, [voiceSessionId, voiceError, storeActions]);

  // Sync wake word listening state
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setWakeWordListening(voiceSessionId, isWakeWordListening);
  }, [voiceSessionId, isWakeWordListening, storeActions]);

  // Sync session metadata (agentId, agentName)
  useEffect(() => {
    if (!voiceSessionId) return;
    storeActions.setSessionMetadata(voiceSessionId, agentId, agentName ?? null);
  }, [voiceSessionId, agentId, agentName, storeActions]);

  // Cleanup on unmount or session change
  useEffect(() => {
    return () => {
      if (voiceSessionId) {
        storeActions.clearSession(voiceSessionId);
      }
    };
  }, [voiceSessionId, storeActions]);

  return {
    // Recording
    recordingState,
    micAudioLevel,
    speakerSegments,
    isWakeWordListening,
    isWebSocketConnected,
    isWebSocketTTSPlaying,
    llmResponse,

    // TTS
    isTTSPlaying,
    ttsAudioLevel,
    ttsAudioStartTime,
    phonemeSchedule,

    // Transcription
    voiceTranscription,
    voiceAssistantResponse,
    voiceError,
    lastUserMessage,

    // Greeting
    greetingTrigger,

    // Actions
    startRecording,
    stopRecording,
    setIdle,
    playTTSAudio,
    queueTTSAudio,
    stopTTSPlayback,
    setVoiceTranscription,
    setVoiceAssistantResponse,
    setLastUserMessage,
    setPhonemeSchedule,
    triggerGreeting,
    clearBargeIn,
    isBargeInActive,
    resetVoiceRefs,

    // WebSocket
    connectWebSocket,
    disconnectWebSocket,
  };
}
