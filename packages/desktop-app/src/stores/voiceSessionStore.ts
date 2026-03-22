/**
 * Voice Session Store
 *
 * Zustand store for voice/avatar mode state management.
 * Eliminates prop drilling between ChatDialog and VoiceChat.
 *
 * State is keyed by sessionId to support multiple concurrent voice sessions.
 * Uses crossWindowSync for overlay window support.
 */
import { useCallback } from 'react';
import { create } from 'zustand';

import type { SessionPausedAction } from '@aglit-ai/types';

import { crossWindowSync } from './crossWindowSync';

// Approval handler callbacks (stored outside zustand for function references)
export interface ApprovalHandlers {
  onApproveTool: () => void;
  onRejectTool: () => void;
  onApproveAllTools: () => void;
  onViewApprovalDetails: () => void;
}

// Session-keyed map of approval handlers (not synced, functions can't be serialized)
const approvalHandlersMap = new Map<string, ApprovalHandlers>();

// TTS player callbacks (stored outside zustand for function references)
export type TTSPlayerFn = (audioPath: string) => Promise<void>;
const ttsPlayerMap = new Map<string, TTSPlayerFn>();

/**
 * Register TTS player for a voice session.
 * Called by ChatDialog to provide the audio playback function.
 */
export function registerTTSPlayer(sessionId: string, player: TTSPlayerFn): void {
  ttsPlayerMap.set(sessionId, player);
}

/**
 * Unregister TTS player when session ends.
 */
export function unregisterTTSPlayer(sessionId: string): void {
  ttsPlayerMap.delete(sessionId);
}

/**
 * Get TTS player for a session.
 */
export function getTTSPlayer(sessionId: string): TTSPlayerFn | undefined {
  return ttsPlayerMap.get(sessionId);
}

/**
 * Register approval handlers for a voice session.
 * Called by ChatDialog to provide the handlers that VoiceChat will invoke.
 */
export function registerApprovalHandlers(sessionId: string, handlers: ApprovalHandlers): void {
  approvalHandlersMap.set(sessionId, handlers);
}

/**
 * Unregister approval handlers when session ends.
 */
export function unregisterApprovalHandlers(sessionId: string): void {
  approvalHandlersMap.delete(sessionId);
}

/**
 * Get approval handlers for a session.
 */
export function getApprovalHandlers(sessionId: string): ApprovalHandlers | undefined {
  return approvalHandlersMap.get(sessionId);
}

// Phoneme data for lip sync
export interface TTSPhoneme {
  phoneme: string;
  start: number;
  end: number;
}

// Speaker segment from STT
export interface SpeakerSegment {
  speaker: string;
  text: string;
  start: number;
  end: number;
}

export type RecordingState = 'idle' | 'recording' | 'processing';

export interface VoiceSessionState {
  // Recording state
  recordingState: RecordingState;
  micAudioLevel: number;
  // Voice mode UI state
  isVoiceMode: boolean;
  // Voice command trigger (start/stop) set by UI components
  voiceCommand: 'start' | 'stop' | null;
  // Text mode dictation (mic input without switching to voice mode)
  isDictating: boolean;
  dictationCommand: 'start' | 'stop' | null;

  // TTS playback
  isTTSPlaying: boolean;
  ttsAudioLevel: number;
  phonemeSchedule: TTSPhoneme[] | null;
  audioStartTime: number | null;

  // Transcription
  voiceTranscription: string | null;
  lastUserMessage: string | null;
  speakerSegments: SpeakerSegment[];
  voiceError: string | null;

  // Wake word
  isWakeWordListening: boolean;
  summonGreeting: string | null;
  pendingWakeWordMessage: string | null;
  lastSummonKey: string | null;
  lastSummonAt: number | null;
  wakeWordMessageDispatched: boolean;

  // Approval state (for avatar approval dialog)
  pendingApproval: SessionPausedAction | null;
  isApproving: boolean;
  isRejecting: boolean;

  // Session metadata
  agentName: string | null;
  agentId: string | null;
  isLoading: boolean;
  streamingOutput: string | null;
  textTimelineStreamingOutput: string | null;
  textTimelineStreamingIsSyntheticFiller: boolean;
  textTimelineExamplePhrases: string[];
  textTimelinePendingApprovalOverride: SessionPausedAction | null;
  textTimelineHasOlderHistory: boolean;
  textTimelineLoadingOlderHistory: boolean;
  textTimelineLoadOlderHistoryRequestNonce: number;
  textTimelineAssistantDialogOpenRequestNonce: number;
  textTimelineTodoDialogOpenRequestNonce: number;
  textTimelineApprovalDialogOpenRequestNonce: number;
  textTimelineExamplePhraseSelectRequestNonce: number;
  textTimelineExamplePhraseSelectValue: string | null;

  // UI configuration (set by parent, read by VoiceChat)
  voiceServerLoopEnabled: boolean;
  isCompact: boolean;
  greetingTrigger: number;

  // Action triggers (set by VoiceChat, consumed by ChatDialog)
  // These replace callback props - ChatDialog listens and handles
  pendingStreamClick: string | null;
  pendingSuggestion: string | null;
  showReasoningDialog: boolean;

  // Queued message filler trigger (set by controller, consumed by VoiceChat)
  pendingQueuedMessageFiller: string | null;
}

interface VoiceSessionActions {
  // Recording
  setRecordingState: (sessionId: string, state: RecordingState) => void;
  setMicAudioLevel: (sessionId: string, level: number) => void;
  setVoiceMode: (sessionId: string, enabled: boolean) => void;
  requestVoiceStart: (sessionId: string) => void;
  requestVoiceStop: (sessionId: string) => void;
  clearVoiceCommand: (sessionId: string) => void;
  // Dictation (text mode mic input)
  setDictating: (sessionId: string, enabled: boolean) => void;
  requestDictationStart: (sessionId: string) => void;
  requestDictationStop: (sessionId: string) => void;
  clearDictationCommand: (sessionId: string) => void;

  // TTS
  setTTSPlaying: (sessionId: string, playing: boolean) => void;
  setTTSAudioLevel: (sessionId: string, level: number) => void;
  setPhonemeSchedule: (
    sessionId: string,
    schedule: TTSPhoneme[] | null,
    startTime: number | null
  ) => void;
  /** Update just the audioStartTime (for when TTS actually starts playing) */
  updateAudioStartTime: (sessionId: string, startTime: number) => void;

  // Transcription
  setVoiceTranscription: (sessionId: string, text: string | null) => void;
  setLastUserMessage: (sessionId: string, text: string | null) => void;
  setSpeakerSegments: (sessionId: string, segments: SpeakerSegment[]) => void;
  setVoiceError: (sessionId: string, error: string | null) => void;

  // Wake word
  setWakeWordListening: (sessionId: string, listening: boolean) => void;
  setSummonGreeting: (sessionId: string, greeting: string | null) => void;
  clearSummonGreeting: (sessionId: string) => void;
  queueWakeWordMessage: (sessionId: string, message: string) => void;
  clearWakeWordMessage: (sessionId: string) => void;
  setWakeWordMessageDispatched: (sessionId: string, dispatched: boolean) => void;
  setLastSummonKey: (sessionId: string, key: string, timestamp: number) => void;

  // Approval
  setPendingApproval: (sessionId: string, approval: SessionPausedAction | null) => void;
  setApprovalLoading: (sessionId: string, isApproving: boolean, isRejecting: boolean) => void;

  // Session
  setSessionMetadata: (sessionId: string, agentId: string | null, agentName: string | null) => void;
  setLoading: (sessionId: string, loading: boolean) => void;
  setStreamingOutput: (sessionId: string, output: string | null) => void;
  setTextTimelineStreaming: (
    sessionId: string,
    output: string | null,
    isSyntheticFiller: boolean
  ) => void;
  setTextTimelineExamplePhrases: (sessionId: string, phrases: string[]) => void;
  setTextTimelinePendingApprovalOverride: (
    sessionId: string,
    pendingApproval: SessionPausedAction | null
  ) => void;
  setTextTimelineHistoryState: (
    sessionId: string,
    state: { hasOlderHistory: boolean; loadingOlderHistory: boolean }
  ) => void;
  requestTextTimelineLoadOlderHistory: (sessionId: string) => void;
  requestTextTimelineAssistantDialogOpen: (sessionId: string) => void;
  requestTextTimelineTodoDialogOpen: (sessionId: string) => void;
  requestTextTimelineApprovalDialogOpen: (sessionId: string) => void;
  requestTextTimelineExamplePhraseSelect: (sessionId: string, phrase: string) => void;

  // UI configuration
  setUIConfig: (
    sessionId: string,
    config: { voiceServerLoopEnabled?: boolean; isCompact?: boolean }
  ) => void;
  triggerGreeting: (sessionId: string) => void;

  // Action triggers (VoiceChat calls these, ChatDialog listens)
  triggerStreamClick: (sessionId: string, streamId: string) => void;
  clearStreamClick: (sessionId: string) => void;
  triggerSuggestion: (sessionId: string, text: string) => void;
  clearSuggestion: (sessionId: string) => void;
  setShowReasoningDialog: (sessionId: string, show: boolean) => void;

  // Queued message filler (controller triggers, VoiceChat consumes)
  triggerQueuedMessageFiller: (sessionId: string, fillerText: string) => void;
  clearQueuedMessageFiller: (sessionId: string) => void;

  // Cleanup
  clearSession: (sessionId: string) => void;

  // Get session state (returns default if not exists)
  getSessionState: (sessionId: string) => VoiceSessionState;
}

interface VoiceSessionStore extends VoiceSessionActions {
  sessions: Record<string, VoiceSessionState>;
}

const DEFAULT_SESSION_STATE: VoiceSessionState = {
  recordingState: 'idle',
  micAudioLevel: 0,
  isVoiceMode: false,
  voiceCommand: null,
  isDictating: false,
  dictationCommand: null,
  isTTSPlaying: false,
  ttsAudioLevel: 0,
  phonemeSchedule: null,
  audioStartTime: null,
  voiceTranscription: null,
  lastUserMessage: null,
  speakerSegments: [],
  voiceError: null,
  isWakeWordListening: false,
  summonGreeting: null,
  pendingWakeWordMessage: null,
  lastSummonKey: null,
  lastSummonAt: null,
  wakeWordMessageDispatched: false,
  pendingApproval: null,
  isApproving: false,
  isRejecting: false,
  agentName: null,
  agentId: null,
  isLoading: false,
  streamingOutput: null,
  textTimelineStreamingOutput: null,
  textTimelineStreamingIsSyntheticFiller: false,
  textTimelineExamplePhrases: [],
  textTimelinePendingApprovalOverride: null,
  textTimelineHasOlderHistory: false,
  textTimelineLoadingOlderHistory: false,
  textTimelineLoadOlderHistoryRequestNonce: 0,
  textTimelineAssistantDialogOpenRequestNonce: 0,
  textTimelineTodoDialogOpenRequestNonce: 0,
  textTimelineApprovalDialogOpenRequestNonce: 0,
  textTimelineExamplePhraseSelectRequestNonce: 0,
  textTimelineExamplePhraseSelectValue: null,
  voiceServerLoopEnabled: false,
  isCompact: false,
  greetingTrigger: 0,
  pendingStreamClick: null,
  pendingSuggestion: null,
  showReasoningDialog: false,
  pendingQueuedMessageFiller: null,
};

export const useVoiceSessionStore = create<VoiceSessionStore>()(
  crossWindowSync<VoiceSessionStore>('voice-session-store', {
    // Only sync sessions data, not functions
    include: ['sessions'],
    debounceMs: 16, // 60fps for audio levels
  })((set, get) => ({
    sessions: {},

    getSessionState: (sessionId: string) => {
      return get().sessions[sessionId] ?? DEFAULT_SESSION_STATE;
    },

    setRecordingState: (sessionId, state) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            recordingState: state,
          },
        },
      }));
    },

    setMicAudioLevel: (sessionId, level) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            micAudioLevel: level,
          },
        },
      }));
    },

    setVoiceMode: (sessionId, enabled) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            isVoiceMode: enabled,
          },
        },
      }));
    },

    requestVoiceStart: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            voiceCommand: 'start',
          },
        },
      }));
    },

    requestVoiceStop: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            voiceCommand: 'stop',
          },
        },
      }));
    },

    clearVoiceCommand: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            voiceCommand: null,
          },
        },
      }));
    },

    setDictating: (sessionId, enabled) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            isDictating: enabled,
          },
        },
      }));
    },

    requestDictationStart: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            dictationCommand: 'start',
          },
        },
      }));
    },

    requestDictationStop: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            dictationCommand: 'stop',
          },
        },
      }));
    },

    clearDictationCommand: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            dictationCommand: null,
          },
        },
      }));
    },

    setTTSPlaying: (sessionId, playing) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            isTTSPlaying: playing,
          },
        },
      }));
    },

    setTTSAudioLevel: (sessionId, level) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            ttsAudioLevel: level,
          },
        },
      }));
    },

    setPhonemeSchedule: (sessionId, schedule, startTime) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            phonemeSchedule: schedule,
            audioStartTime: startTime,
          },
        },
      }));
    },

    updateAudioStartTime: (sessionId, startTime) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            audioStartTime: startTime,
          },
        },
      }));
    },

    setVoiceTranscription: (sessionId, text) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            voiceTranscription: text,
          },
        },
      }));
    },

    setLastUserMessage: (sessionId, text) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            lastUserMessage: text,
          },
        },
      }));
    },

    setSpeakerSegments: (sessionId, segments) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            speakerSegments: segments,
          },
        },
      }));
    },

    setVoiceError: (sessionId, error) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            voiceError: error,
          },
        },
      }));
    },

    setWakeWordListening: (sessionId, listening) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            isWakeWordListening: listening,
          },
        },
      }));
    },

    setSummonGreeting: (sessionId, greeting) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            summonGreeting: greeting,
          },
        },
      }));
    },

    queueWakeWordMessage: (sessionId, message) => {
      console.log(
        `[VoiceSessionStore] Queueing wake word message for session ${sessionId}: "${message}"`
      );
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingWakeWordMessage: message,
          },
        },
      }));
      // Verify it was set
      const state = get();
      console.log(
        `[VoiceSessionStore] After queue, session ${sessionId} pending: ${state.sessions[sessionId]?.pendingWakeWordMessage ?? 'null'}`
      );
    },

    clearSummonGreeting: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            summonGreeting: null,
          },
        },
      }));
    },

    clearWakeWordMessage: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingWakeWordMessage: null,
            // Also reset the dispatched flag so new wake words can trigger summons
            wakeWordMessageDispatched: false,
          },
        },
      }));
    },

    setWakeWordMessageDispatched: (sessionId, dispatched) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            wakeWordMessageDispatched: dispatched,
          },
        },
      }));
    },

    setLastSummonKey: (sessionId, key, timestamp) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            lastSummonKey: key,
            lastSummonAt: timestamp,
          },
        },
      }));
    },

    setPendingApproval: (sessionId, approval) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingApproval: approval,
          },
        },
      }));
    },

    setApprovalLoading: (sessionId, isApproving, isRejecting) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            isApproving,
            isRejecting,
          },
        },
      }));
    },

    setSessionMetadata: (sessionId, agentId, agentName) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            agentId,
            agentName,
          },
        },
      }));
    },

    setLoading: (sessionId, loading) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            isLoading: loading,
          },
        },
      }));
    },

    setStreamingOutput: (sessionId, output) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            streamingOutput: output,
          },
        },
      }));
    },

    setTextTimelineStreaming: (sessionId, output, isSyntheticFiller) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineStreamingOutput: output,
            textTimelineStreamingIsSyntheticFiller: isSyntheticFiller,
          },
        },
      }));
    },

    setTextTimelineExamplePhrases: (sessionId, phrases) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineExamplePhrases: phrases,
          },
        },
      }));
    },

    setTextTimelinePendingApprovalOverride: (sessionId, pendingApproval) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelinePendingApprovalOverride: pendingApproval,
          },
        },
      }));
    },

    setTextTimelineHistoryState: (sessionId, stateValue) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineHasOlderHistory: stateValue.hasOlderHistory,
            textTimelineLoadingOlderHistory: stateValue.loadingOlderHistory,
          },
        },
      }));
    },

    requestTextTimelineLoadOlderHistory: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineLoadOlderHistoryRequestNonce:
              (store.sessions[sessionId]?.textTimelineLoadOlderHistoryRequestNonce ?? 0) + 1,
          },
        },
      }));
    },

    requestTextTimelineAssistantDialogOpen: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineAssistantDialogOpenRequestNonce:
              (store.sessions[sessionId]?.textTimelineAssistantDialogOpenRequestNonce ?? 0) + 1,
          },
        },
      }));
    },

    requestTextTimelineTodoDialogOpen: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineTodoDialogOpenRequestNonce:
              (store.sessions[sessionId]?.textTimelineTodoDialogOpenRequestNonce ?? 0) + 1,
          },
        },
      }));
    },

    requestTextTimelineApprovalDialogOpen: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineApprovalDialogOpenRequestNonce:
              (store.sessions[sessionId]?.textTimelineApprovalDialogOpenRequestNonce ?? 0) + 1,
          },
        },
      }));
    },

    requestTextTimelineExamplePhraseSelect: (sessionId, phrase) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            textTimelineExamplePhraseSelectRequestNonce:
              (store.sessions[sessionId]?.textTimelineExamplePhraseSelectRequestNonce ?? 0) + 1,
            textTimelineExamplePhraseSelectValue: phrase,
          },
        },
      }));
    },

    setUIConfig: (sessionId, config) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            ...(config.voiceServerLoopEnabled !== undefined && {
              voiceServerLoopEnabled: config.voiceServerLoopEnabled,
            }),
            ...(config.isCompact !== undefined && { isCompact: config.isCompact }),
          },
        },
      }));
    },

    triggerGreeting: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            greetingTrigger: (store.sessions[sessionId]?.greetingTrigger ?? 0) + 1,
          },
        },
      }));
    },

    triggerStreamClick: (sessionId, streamId) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingStreamClick: streamId,
          },
        },
      }));
    },

    clearStreamClick: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingStreamClick: null,
          },
        },
      }));
    },

    triggerSuggestion: (sessionId, text) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingSuggestion: text,
          },
        },
      }));
    },

    clearSuggestion: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingSuggestion: null,
          },
        },
      }));
    },

    setShowReasoningDialog: (sessionId, show) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            showReasoningDialog: show,
          },
        },
      }));
    },

    triggerQueuedMessageFiller: (sessionId, fillerText) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingQueuedMessageFiller: fillerText,
          },
        },
      }));
    },

    clearQueuedMessageFiller: sessionId => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            pendingQueuedMessageFiller: null,
          },
        },
      }));
    },

    clearSession: sessionId => {
      set(store => {
        const { [sessionId]: _, ...remaining } = store.sessions;
        return { sessions: remaining };
      });
    },
  }))
);

// Convenience hook to get state for a specific session
// Uses direct selector pattern to avoid subscription issues
export function useVoiceSession(sessionId: string): VoiceSessionState {
  return useVoiceSessionStore(state => state.sessions[sessionId] ?? DEFAULT_SESSION_STATE);
}

// No-op handlers for when no session is registered
const noopHandlers: ApprovalHandlers = {
  onApproveTool: () => {},
  onRejectTool: () => {},
  onApproveAllTools: () => {},
  onViewApprovalDetails: () => {},
};

/**
 * Hook to get approval handlers for a voice session.
 * Returns stable callbacks that look up the current handlers from the map.
 * This allows VoiceChat to call handlers registered by ChatDialog.
 */
export function useApprovalHandlers(sessionId: string | undefined): ApprovalHandlers {
  const onApproveTool = useCallback(() => {
    if (!sessionId) return;
    const handlers = getApprovalHandlers(sessionId);
    handlers?.onApproveTool();
  }, [sessionId]);

  const onRejectTool = useCallback(() => {
    if (!sessionId) return;
    const handlers = getApprovalHandlers(sessionId);
    handlers?.onRejectTool();
  }, [sessionId]);

  const onApproveAllTools = useCallback(() => {
    if (!sessionId) return;
    const handlers = getApprovalHandlers(sessionId);
    handlers?.onApproveAllTools();
  }, [sessionId]);

  const onViewApprovalDetails = useCallback(() => {
    if (!sessionId) return;
    const handlers = getApprovalHandlers(sessionId);
    handlers?.onViewApprovalDetails();
  }, [sessionId]);

  if (!sessionId) {
    return noopHandlers;
  }

  return {
    onApproveTool,
    onRejectTool,
    onApproveAllTools,
    onViewApprovalDetails,
  };
}

/**
 * Hook to get TTS player for a voice session.
 * Returns stable callback that looks up the current player from the map.
 */
export function useTTSPlayer(sessionId: string | undefined): TTSPlayerFn | undefined {
  const playTTS = useCallback(
    async (audioPath: string) => {
      if (!sessionId) return;
      const player = getTTSPlayer(sessionId);
      await player?.(audioPath);
    },
    [sessionId]
  );

  if (!sessionId) {
    return undefined;
  }

  return playTTS;
}
