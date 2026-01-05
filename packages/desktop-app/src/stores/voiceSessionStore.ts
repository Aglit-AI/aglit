/**
 * Voice Session Store
 *
 * Zustand store for voice/avatar mode state management.
 * Eliminates prop drilling between ChatDialog and VoiceChatContainer.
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

/**
 * Register approval handlers for a voice session.
 * Called by ChatDialog to provide the handlers that VoiceChatContainer will invoke.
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

  // TTS playback
  isTTSPlaying: boolean;
  ttsAudioLevel: number;
  phonemeSchedule: TTSPhoneme[] | null;
  audioStartTime: number | null;

  // Transcription
  voiceTranscription: string | null;
  voiceAssistantResponse: string | null;
  lastUserMessage: string | null;
  speakerSegments: SpeakerSegment[];
  voiceError: string | null;

  // Wake word
  isWakeWordListening: boolean;

  // Approval state (for avatar approval dialog)
  pendingApproval: SessionPausedAction | null;
  isApproving: boolean;
  isRejecting: boolean;

  // Session metadata
  agentName: string | null;
  agentId: string | null;
  isLoading: boolean;
  streamingOutput: string | null;
}

interface VoiceSessionActions {
  // Recording
  setRecordingState: (sessionId: string, state: RecordingState) => void;
  setMicAudioLevel: (sessionId: string, level: number) => void;

  // TTS
  setTTSPlaying: (sessionId: string, playing: boolean) => void;
  setTTSAudioLevel: (sessionId: string, level: number) => void;
  setPhonemeSchedule: (sessionId: string, schedule: TTSPhoneme[] | null, startTime: number | null) => void;

  // Transcription
  setVoiceTranscription: (sessionId: string, text: string | null) => void;
  setVoiceAssistantResponse: (sessionId: string, text: string | null) => void;
  setLastUserMessage: (sessionId: string, text: string | null) => void;
  setSpeakerSegments: (sessionId: string, segments: SpeakerSegment[]) => void;
  setVoiceError: (sessionId: string, error: string | null) => void;

  // Wake word
  setWakeWordListening: (sessionId: string, listening: boolean) => void;

  // Approval
  setPendingApproval: (sessionId: string, approval: SessionPausedAction | null) => void;
  setApprovalLoading: (sessionId: string, isApproving: boolean, isRejecting: boolean) => void;

  // Session
  setSessionMetadata: (sessionId: string, agentId: string | null, agentName: string | null) => void;
  setLoading: (sessionId: string, loading: boolean) => void;
  setStreamingOutput: (sessionId: string, output: string | null) => void;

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
  isTTSPlaying: false,
  ttsAudioLevel: 0,
  phonemeSchedule: null,
  audioStartTime: null,
  voiceTranscription: null,
  voiceAssistantResponse: null,
  lastUserMessage: null,
  speakerSegments: [],
  voiceError: null,
  isWakeWordListening: false,
  pendingApproval: null,
  isApproving: false,
  isRejecting: false,
  agentName: null,
  agentId: null,
  isLoading: false,
  streamingOutput: null,
};

export const useVoiceSessionStore = create<VoiceSessionStore>()(
  crossWindowSync<VoiceSessionStore>('voice-session-store', {
    // Only sync sessions data, not functions
    include: ['sessions'],
    debounceMs: 16, // 60fps for audio levels
  })(
    (set, get) => ({
      sessions: {},

      getSessionState: (sessionId: string) => {
        return get().sessions[sessionId] ?? DEFAULT_SESSION_STATE;
      },

      setRecordingState: (sessionId, state) => {
        set(store => ({
          sessions: {
            ...store.sessions,
            [sessionId]: {
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
              micAudioLevel: level,
            },
          },
        }));
      },

      setTTSPlaying: (sessionId, playing) => {
        set(store => ({
          sessions: {
            ...store.sessions,
            [sessionId]: {
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
              phonemeSchedule: schedule,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
              voiceTranscription: text,
            },
          },
        }));
      },

      setVoiceAssistantResponse: (sessionId, text) => {
        set(store => ({
          sessions: {
            ...store.sessions,
            [sessionId]: {
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
              voiceAssistantResponse: text,
            },
          },
        }));
      },

      setLastUserMessage: (sessionId, text) => {
        set(store => ({
          sessions: {
            ...store.sessions,
            [sessionId]: {
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
              isWakeWordListening: listening,
            },
          },
        }));
      },

      setPendingApproval: (sessionId, approval) => {
        set(store => ({
          sessions: {
            ...store.sessions,
            [sessionId]: {
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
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
              ...store.sessions[sessionId] ?? DEFAULT_SESSION_STATE,
              streamingOutput: output,
            },
          },
        }));
      },

      clearSession: (sessionId) => {
        set(store => {
          const { [sessionId]: _, ...remaining } = store.sessions;
          return { sessions: remaining };
        });
      },
    })
  )
);

// Convenience hook to get state for a specific session
export function useVoiceSession(sessionId: string): VoiceSessionState {
  return useVoiceSessionStore(state => state.getSessionState(sessionId));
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
 * This allows VoiceChatContainer to call handlers registered by ChatDialog.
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
