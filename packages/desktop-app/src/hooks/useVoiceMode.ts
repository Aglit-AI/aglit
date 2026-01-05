/**
 * useVoiceMode.ts - Centralized Voice Mode Hook
 *
 * PURPOSE:
 * This hook consolidates all voice-related logic that is currently scattered across
 * ChatDialog.tsx. VoiceChatContainer should use this hook directly instead of
 * receiving voice-related props from ChatDialog.
 *
 * CURRENT PROBLEM (ChatDialog.tsx):
 * - ChatDialog has ~100 lines of sync effects (lines 2494-2595) that push state TO voiceSessionStore
 * - This is backwards - VoiceChatContainer should OWN this state
 * - ChatDialog shouldn't need to know about phonemes, TTS, transcriptions, etc.
 *
 * MIGRATION PLAN:
 *
 * Phase 1: Create useVoiceMode hook (this file) that encapsulates:
 *   - useAudioRecorder (microphone capture, WebSocket, transcriptions)
 *   - useVoicePlayback (TTS audio playback, phoneme timing)
 *   - voiceSessionStore sync (no more manual effect chains)
 *   - Voice-specific state (voiceTranscription, voiceAssistantResponse, etc.)
 *
 * Phase 2: VoiceChatContainer uses useVoiceMode directly:
 *   - No more prop drilling from ChatDialog
 *   - Container owns its audio pipeline
 *   - Reads/writes directly to voiceSessionStore
 *
 * Phase 3: ChatDialog becomes thin:
 *   - Only passes: sessionId, agentId, onSendMessage callback
 *   - Doesn't sync to voiceSessionStore
 *   - Doesn't manage phonemes, TTS, transcriptions
 *
 * ============================================================================
 * STATE OWNERSHIP AFTER REFACTOR:
 * ============================================================================
 *
 * VoiceChatContainer / useVoiceMode OWNS:
 * ├── Microphone Recording (from useAudioRecorder)
 * │   ├── recordingState: 'idle' | 'connecting' | 'recording' | 'processing' | 'error'
 * │   ├── micAudioLevel: number (0-1)
 * │   ├── startRecording, stopRecording, cancelRecording
 * │   ├── isWebSocketConnected
 * │   └── connectWebSocket, disconnectWebSocket
 * │
 * ├── TTS Playback (from useVoicePlayback)
 * │   ├── isTTSPlaying: boolean
 * │   ├── ttsAudioLevel: number (0-1)
 * │   ├── currentPhonemeSchedule: TTSPhoneme[]
 * │   ├── ttsAudioStartTime: number | null
 * │   ├── queueTTSAudio, stopTTSPlayback
 * │   └── playTTSAudioFromUrl (fetches and queues)
 * │
 * ├── Transcription State
 * │   ├── voiceTranscription: string | null (user's speech)
 * │   ├── voiceAssistantResponse: string | null (LLM response)
 * │   ├── speakerSegments: SpeakerSegment[] (diarization)
 * │   └── voiceError: string | null
 * │
 * ├── Wake Word
 * │   └── isWakeWordListening: boolean
 * │
 * └── Auto-sync to voiceSessionStore (internal, no explicit effects)
 *
 * ChatDialog ONLY passes:
 * ├── sessionId: string | null
 * ├── agentId: string
 * ├── agent: ApiAgent (for intro phrases, wake words, etc.)
 * ├── onSendMessage: (text: string) => void
 * ├── streamingOutput: string | null (for thinking animation)
 * ├── loading: boolean (session loading state)
 * └── pendingToolApproval, approval callbacks (unchanged)
 *
 * ============================================================================
 * FILES TO MODIFY:
 * ============================================================================
 *
 * 1. /Users/allen/Projects/aglit-ai/packages/desktop-app/src/hooks/useVoiceMode.ts
 *    - Create this hook (you're reading it now)
 *
 * 2. /Users/allen/Projects/aglit-ai/packages/desktop-app/src/components/chat/voice/VoiceChatContainer.tsx
 *    - Import and use useVoiceMode instead of reading from store
 *    - Remove props that are now handled by the hook:
 *      - isRecording, isProcessing, isTTSPlaying (from hook)
 *      - audioLevel, micAudioLevel, ttsAudioLevel (from hook)
 *      - phonemeSchedule, audioStartTime (from hook)
 *      - voiceTranscription, voiceAssistantResponse, voiceError (from hook)
 *      - speakerSegments, lastUserMessage (from hook)
 *      - isWakeWordListening (from hook)
 *    - Keep props that ChatDialog legitimately needs to pass:
 *      - sessionId, agentId, agentName
 *      - streamingText (ChatDialog owns this from useChatDialogController)
 *      - loading (ChatDialog owns session state)
 *      - pendingToolApproval, approval callbacks
 *      - suggestedFollowUps, onSuggestionSelect
 *      - introductionPhrases (from agent config)
 *      - liveStreams, onStreamClick
 *      - avatarModelOverride, avatarSceneOverride, initialSceneState
 *
 * 3. /Users/allen/Projects/aglit-ai/packages/desktop-app/src/components/chat/dialog/ChatDialog.tsx
 *    - Remove useVoicePlayback (moves to useVoiceMode)
 *    - Remove useAudioRecorder (moves to useVoiceMode)
 *    - Remove all sync effects to voiceSessionStore (lines 2494-2595)
 *    - Remove voice-specific state:
 *      - voiceTranscription, voiceAssistantResponse
 *      - currentPhonemeSchedule
 *      - isWakeWordListening
 *    - Keep handleMicrophoneClick (controls isVoiceMode toggle)
 *    - Pass minimal props to VoiceChatContainer
 *
 * 4. /Users/allen/Projects/aglit-ai/packages/desktop-app/src/stores/voiceSessionStore.ts
 *    - No changes needed - useVoiceMode will sync to it internally
 *
 * ============================================================================
 * MIGRATION STEPS:
 * ============================================================================
 *
 * Step 1: Implement useVoiceMode hook skeleton (done - this file)
 *
 * Step 2: Move useAudioRecorder call from ChatDialog to useVoiceMode
 *         - All callbacks (onTranscription, onEvent, etc.) move here
 *         - Hook manages voiceTranscription, voiceAssistantResponse internally
 *
 * Step 3: Move useVoicePlayback call from ChatDialog to useVoiceMode
 *         - Hook manages phonemeSchedule, ttsAudioStartTime internally
 *         - playTTSAudioFromUrl becomes part of hook's return value
 *
 * Step 4: Auto-sync to voiceSessionStore inside useVoiceMode
 *         - All 15+ sync effects become internal to the hook
 *         - External code doesn't need to know about the store
 *
 * Step 5: Update VoiceChatContainer
 *         - Call useVoiceMode with minimal config
 *         - Remove storeState reads, use hook return values
 *         - Keep props for ChatDialog-owned state (loading, streamingText)
 *
 * Step 6: Simplify ChatDialog
 *         - Remove voice hooks, state, and sync effects
 *         - Pass only necessary props to VoiceChatContainer
 *         - handleMicrophoneClick now just toggles isVoiceMode
 *
 * ============================================================================
 * CAUTION: Other agents are editing ChatDialog.tsx
 * ============================================================================
 *
 * Before making changes:
 * 1. Check git status for conflicts
 * 2. Coordinate with other agents
 * 3. Make atomic changes that don't break intermediate states
 *
 * The safest approach:
 * - Implement useVoiceMode fully first (Step 1-4)
 * - Then update VoiceChatContainer (Step 5)
 * - Finally update ChatDialog (Step 6) - this is the risky part
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';

import { useAudioRecorder, type SpeakerSegment, type VoiceEvent } from './useAudioRecorder';
import { useVoicePlayback } from './useVoicePlayback';
import { useVoiceSessionStore, type TTSPhoneme } from '../stores/voiceSessionStore';
import { resolveSessionAssetSrc } from '../utils/sessionAssetUtils';
import { fetchArrayBufferWithSignedHeaders } from '../components/shared/SecureMedia';

// Re-export types for consumers
export type { SpeakerSegment, VoiceEvent, TTSPhoneme };

export interface UseVoiceModeOptions {
  /** Agent ID - required for voice chat */
  agentId: string;
  /** Chat session ID (null if lazy session not yet created) */
  sessionId: string | null;
  /** Agent name for intent classification context */
  agentName?: string;
  /** Wake words from agent config */
  wakeWords?: string[];
  /** Enable voice server loop (LLM runs on server, not client) */
  serverLoop?: boolean;
  /** Specific audio input device ID */
  audioDeviceId?: string;
  /** Disable audio recording (e.g., overlay window handles it) */
  disabled?: boolean;
  /** Disable TTS playback (e.g., window not focused) */
  ttsDisabled?: boolean;
  /** Whether this is running in windowed (overlay) mode */
  windowed?: boolean;
  /** Whether window has focus */
  windowFocused?: boolean;
  /** Callback when transcription is complete (to send as message) */
  onTranscriptionComplete?: (text: string) => void;
  /** Callback when session should abort (stop command validated) */
  onSessionAbort?: () => void;
  /** Callback when pending approval changes */
  onPendingApprovalChange?: (approval: SessionPausedAction | null) => void;
}

export interface UseVoiceModeResult {
  // Recording state
  recordingState: 'idle' | 'connecting' | 'recording' | 'processing' | 'error';
  micAudioLevel: number;
  isWebSocketConnected: boolean;

  // Recording controls
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<null>;
  connectWebSocket: () => Promise<void>;
  disconnectWebSocket: () => void;
  sendTextMessage: (text: string) => void;
  setIdle: () => void;

  // TTS state
  isTTSPlaying: boolean;
  ttsAudioLevel: number;
  currentPhonemeSchedule: TTSPhoneme[];
  ttsAudioStartTime: number | null;
  isWebSocketTTSPlaying: boolean;
  effectiveTTSPlaying: boolean; // Combined file-based and WebSocket TTS

  // TTS controls
  playTTSAudioFromUrl: (audioPath: string) => Promise<void>;
  stopTTSPlayback: () => void;
  queueTTSAudio: (buffer: ArrayBuffer) => void;

  // Transcription state
  voiceTranscription: string | null;
  voiceAssistantResponse: string | null;
  speakerSegments: SpeakerSegment[];
  voiceError: string | null;

  // Wake word
  isWakeWordListening: boolean;

  // Voice session ID (for store sync)
  voiceSessionId: string;
}

// Constants for early endpoint detection
const EARLY_ENDPOINT_DEBOUNCE_MS = 150;
const EARLY_ENDPOINT_MIN_CHARS = 3;
const EARLY_ENDPOINT_SHORT_WORDS = 1;
const EARLY_ENDPOINT_MAX_SHORT_CHARS = 12;

const normalizeSpokenText = (value: string): string =>
  value.toLowerCase().replace(/\s+/g, ' ').trim();

const shouldEndpointPartial = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed.length < EARLY_ENDPOINT_MIN_CHARS) return false;
  if (/[.!?]\s*$/.test(trimmed)) return true;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (
    words.length <= EARLY_ENDPOINT_SHORT_WORDS &&
    trimmed.length <= EARLY_ENDPOINT_MAX_SHORT_CHARS
  ) {
    return true;
  }
  return false;
};

/**
 * useVoiceMode - Centralized voice mode hook
 *
 * Consolidates:
 * - useAudioRecorder (mic capture, WebSocket, STT)
 * - useVoicePlayback (TTS audio playback)
 * - voiceSessionStore sync
 * - Voice-specific state management
 *
 * @example
 * // In VoiceChatContainer:
 * const voice = useVoiceMode({
 *   agentId,
 *   sessionId,
 *   agentName: agent?.name,
 *   wakeWords: agent?.wakeWords,
 *   serverLoop: true,
 *   onTranscriptionComplete: (text) => sendMessage(text),
 * });
 *
 * // Now use voice.recordingState, voice.isTTSPlaying, etc. directly
 */
export function useVoiceMode(options: UseVoiceModeOptions): UseVoiceModeResult {
  const {
    agentId,
    sessionId,
    agentName,
    wakeWords,
    serverLoop = false,
    audioDeviceId,
    disabled = false,
    ttsDisabled = false,
    windowed = false,
    windowFocused = true,
    onTranscriptionComplete,
    onSessionAbort,
    onPendingApprovalChange,
  } = options;

  // Generate stable fallback session ID for voice mode
  const fallbackVoiceSessionId = useMemo(() => crypto.randomUUID(), []);
  const voiceSessionId = sessionId ?? fallbackVoiceSessionId;

  // Voice-specific state (owned by this hook)
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);
  const [voiceAssistantResponse, setVoiceAssistantResponse] = useState<string | null>(null);
  const [isWakeWordListening, setIsWakeWordListening] = useState(false);
  const [currentPhonemeSchedule, _setCurrentPhonemeSchedule] = useState<TTSPhoneme[]>([]);

  // Refs for debouncing and early commit
  const voiceTranscriptionTimerRef = useRef<NodeJS.Timeout | null>(null);
  const partialCommitTimerRef = useRef<number | null>(null);
  const lastPartialRef = useRef<string>('');
  const earlyCommitRef = useRef<{ text: string; timestamp: number } | null>(null);
  const bargeInUntilRef = useRef<number>(0);

  // TTS playback
  const {
    queueAudio: queueTTSAudio,
    stopPlayback: stopTTSPlayback,
    isPlaying: isTTSPlaying,
    audioLevel: ttsAudioLevel,
    audioStartTime: ttsAudioStartTime,
  } = useVoicePlayback({
    debug: false,
    disabled: ttsDisabled || (!windowed && !windowFocused),
  });

  // Audio recorder
  const {
    recordingState,
    audioLevel: micAudioLevel,
    startRecording,
    stopRecording,
    setIdle,
    error: voiceError,
    speakerSegments,
    llmResponse,
    isWebSocketConnected,
    isWebSocketTTSPlaying,
    connectWebSocket,
    disconnectWebSocket,
    sendTextMessage,
  } = useAudioRecorder({
    sessionId: voiceSessionId,
    agentId,
    agentName,
    debug: false,
    disabled,
    isTTSPlaying,
    enableIntentClassification: true,
    serverLoop,
    wakeWords,
    deviceId: audioDeviceId,
    onTranscription: (text) => {
      const trimmed = text.trim();
      if (!trimmed || trimmed.length < 2) return;

      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      bargeInUntilRef.current = 0;
      setVoiceTranscription(trimmed);

      // Start timer to fade out transcription after 5 seconds
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
      }
      voiceTranscriptionTimerRef.current = setTimeout(() => {
        setVoiceTranscription(null);
      }, 5000);

      // Clear previous assistant response
      setVoiceAssistantResponse(null);

      // Check for early commit dedup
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

      // Send transcription to chat API (if not server loop)
      if (!serverLoop) {
        onTranscriptionComplete?.(trimmed);
      }
    },
    onPartialTranscription: (text) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      setVoiceTranscription(trimmed);

      // Clear fade timer while user is still speaking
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
        setVoiceAssistantResponse(null);
        if (!serverLoop) {
          onTranscriptionComplete?.(trimmed);
        }
      }, EARLY_ENDPOINT_DEBOUNCE_MS);
    },
    onTTSAudio: (buffer) => {
      queueTTSAudio(buffer);
    },
    onEvent: (event) => {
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

      if (event.type === 'session_stop_command') {
        onSessionAbort?.();
      }

      if (event.type === 'voice_approval_result') {
        if (event.spokenResponse) {
          setVoiceAssistantResponse(event.spokenResponse);
        }
      }

      if (event.type === 'session_paused') {
        const pausedData = (event as { data?: SessionPausedAction }).data;
        if (pausedData?.id) {
          onPendingApprovalChange?.(pausedData);
        } else {
          setVoiceAssistantResponse('Waiting for approval...');
        }
      }

      if (event.type === 'wake_word_listening') {
        setIsWakeWordListening(event.active === true);
      }

      if (event.type === 'wake_word_detected') {
        setIsWakeWordListening(false);
      }
    },
  });

  // Combined TTS state
  const effectiveTTSPlaying = isTTSPlaying || isWebSocketTTSPlaying;

  // Sync LLM response to voiceAssistantResponse
  useEffect(() => {
    if (llmResponse) {
      setVoiceAssistantResponse(llmResponse);
    }
  }, [llmResponse]);

  // Play TTS from URL (fetches audio and queues it)
  const playTTSAudioFromUrl = useCallback(
    async (audioPath: string) => {
      if (Date.now() < bargeInUntilRef.current) return;

      const resolved =
        resolveSessionAssetSrc([audioPath]) ??
        (audioPath.startsWith('/session-assets/') ? audioPath : null);
      if (!resolved) return;

      try {
        const audioBuffer = await fetchArrayBufferWithSignedHeaders(resolved);
        queueTTSAudio(audioBuffer);
      } catch (err) {
        console.error('[useVoiceMode] playTTSAudioFromUrl error:', err);
      }
    },
    [queueTTSAudio]
  );

  // ============================================================================
  // SYNC TO voiceSessionStore (internal - replaces ~15 effects in ChatDialog)
  // ============================================================================
  const voiceStoreActions = useVoiceSessionStore.getState();

  // Sync recording state
  useEffect(() => {
    if (!voiceSessionId) return;
    const mappedState =
      recordingState === 'connecting'
        ? 'recording'
        : recordingState === 'error'
          ? 'idle'
          : (recordingState as 'idle' | 'recording' | 'processing');
    voiceStoreActions.setRecordingState(voiceSessionId, mappedState);
  }, [voiceSessionId, recordingState, voiceStoreActions]);

  // Sync mic audio level
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setMicAudioLevel(voiceSessionId, micAudioLevel);
  }, [voiceSessionId, micAudioLevel, voiceStoreActions]);

  // Sync TTS playback state
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setTTSPlaying(voiceSessionId, effectiveTTSPlaying);
  }, [voiceSessionId, effectiveTTSPlaying, voiceStoreActions]);

  // Sync TTS audio level
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setTTSAudioLevel(voiceSessionId, ttsAudioLevel);
  }, [voiceSessionId, ttsAudioLevel, voiceStoreActions]);

  // Sync phoneme schedule
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setPhonemeSchedule(voiceSessionId, currentPhonemeSchedule, ttsAudioStartTime);
  }, [voiceSessionId, currentPhonemeSchedule, ttsAudioStartTime, voiceStoreActions]);

  // Sync transcription
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setVoiceTranscription(voiceSessionId, voiceTranscription);
  }, [voiceSessionId, voiceTranscription, voiceStoreActions]);

  // Sync assistant response
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setVoiceAssistantResponse(voiceSessionId, voiceAssistantResponse);
  }, [voiceSessionId, voiceAssistantResponse, voiceStoreActions]);

  // Sync speaker segments
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setSpeakerSegments(voiceSessionId, speakerSegments);
  }, [voiceSessionId, speakerSegments, voiceStoreActions]);

  // Sync voice error
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setVoiceError(voiceSessionId, voiceError);
  }, [voiceSessionId, voiceError, voiceStoreActions]);

  // Sync wake word listening state
  useEffect(() => {
    if (!voiceSessionId) return;
    voiceStoreActions.setWakeWordListening(voiceSessionId, isWakeWordListening);
  }, [voiceSessionId, isWakeWordListening, voiceStoreActions]);

  // Cleanup session store on unmount
  useEffect(() => {
    return () => {
      if (voiceSessionId) {
        voiceStoreActions.clearSession(voiceSessionId);
      }
    };
  }, [voiceSessionId, voiceStoreActions]);

  return {
    // Recording state
    recordingState,
    micAudioLevel,
    isWebSocketConnected,

    // Recording controls
    startRecording,
    stopRecording,
    connectWebSocket,
    disconnectWebSocket,
    sendTextMessage,
    setIdle,

    // TTS state
    isTTSPlaying,
    ttsAudioLevel,
    currentPhonemeSchedule,
    ttsAudioStartTime,
    isWebSocketTTSPlaying,
    effectiveTTSPlaying,

    // TTS controls
    playTTSAudioFromUrl,
    stopTTSPlayback,
    queueTTSAudio,

    // Transcription state
    voiceTranscription,
    voiceAssistantResponse,
    speakerSegments,
    voiceError,

    // Wake word
    isWakeWordListening,

    // Voice session ID
    voiceSessionId,
  };
}

export default useVoiceMode;
