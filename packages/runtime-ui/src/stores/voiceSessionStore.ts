/**
 * Voice Session Store
 *
 * Zustand store for voice/avatar mode state management.
 * Eliminates prop drilling between ChatDialog and VoiceChat.
 *
 * State is keyed by sessionId; only one chat may own voice mode at a time.
 * Uses crossWindowSync for overlay window support.
 */
import { useCallback } from 'react';
import { create } from 'zustand';

import { crossWindowSync } from './crossWindowSync';

import {
  DEFAULT_SESSION_STATE,
  getApprovalHandlers,
  getTTSPlayer,
  type ApprovalHandlers,
  type TTSPlayerFn,
  type VoiceSessionState,
  type VoiceSessionStore,
} from './voiceSessionStoreShared';

export {
  DEFAULT_SESSION_STATE,
  getApprovalHandlers,
  getTTSPlayer,
  type ApprovalHandlers,
  registerApprovalHandlers,
  registerTTSPlayer,
  type RecordingState,
  type SpeakerSegment,
  type TTSPhoneme,
  type TTSPlayerFn,
  unregisterApprovalHandlers,
  unregisterTTSPlayer,
  type VoiceSessionState,
} from './voiceSessionStoreShared';

function stopOtherVoiceSessions(sessions: Record<string, VoiceSessionState>, sessionId: string) {
  return Object.fromEntries(
    Object.entries(sessions).map(([id, state]) => [
      id,
      id !== sessionId &&
      (state.isVoiceMode || state.voiceCommand === 'start' || state.recordingState !== 'idle')
        ? { ...state, isVoiceMode: false, voiceCommand: 'stop' as const }
        : state,
    ])
  );
}

const sameField = (a: unknown, b: unknown) =>
  Object.is(a, b) ||
  (Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
    a.every((value, index) => Object.is(value, b[index])));

const sameSession = (a: VoiceSessionState | undefined, b: VoiceSessionState) => {
  if (a === b) return true;
  if (!a) return false;
  const keys = Object.keys(b) as (keyof VoiceSessionState)[];
  return keys.length === Object.keys(a).length && keys.every(key => sameField(a[key], b[key]));
};

/**
 * ChatDialog mirrors its local voice state into this store from effects on
 * every render. A write that changes no field must keep the existing session
 * objects and leave the store untouched; otherwise every card subscribed to a
 * session re-renders, re-runs those effects and writes again (about 60 render
 * waves across the chat dock per chat open on Staging).
 */
const keepUnchangedSessions = (
  previous: Record<string, VoiceSessionState>,
  next: Record<string, VoiceSessionState>
) => {
  let changed = Object.keys(previous).length !== Object.keys(next).length;
  const kept: Record<string, VoiceSessionState> = {};
  for (const [sessionId, state] of Object.entries(next)) {
    const prior = previous[sessionId];
    if (prior && sameSession(prior, state)) {
      kept[sessionId] = prior;
    } else {
      kept[sessionId] = state;
      changed = true;
    }
  }
  return changed ? kept : previous;
};

export const useVoiceSessionStore = create<VoiceSessionStore>()(
  crossWindowSync<VoiceSessionStore>('voice-session-store', {
    // Only native Desktop overlay windows share voice state. Browser tabs each
    // own their chats: a snapshot from another tab replaced every session
    // object here, re-rendering every chat and echoing writes between tabs.
    desktopOnly: true,
    // Only sync sessions data, not functions
    include: ['sessions'],
    debounceMs: 16, // 60fps for audio levels
  })((rawSet, get) => {
    const set: typeof rawSet = ((partial: unknown, replace?: boolean) => {
      rawSet((store: VoiceSessionStore) => {
        const next = (typeof partial === 'function'
          ? (partial as (state: VoiceSessionStore) => Partial<VoiceSessionStore>)(store)
          : partial) as Partial<VoiceSessionStore> | null | undefined;
        if (!next || replace === true || !next.sessions) return next as VoiceSessionStore;
        const sessions = keepUnchangedSessions(store.sessions, next.sessions);
        if (sessions === store.sessions && Object.keys(next).length === 1) return store;
        return { ...next, sessions } as VoiceSessionStore;
      }, replace as false | undefined);
    }) as typeof rawSet;
    return {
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
          ...(enabled ? stopOtherVoiceSessions(store.sessions, sessionId) : store.sessions),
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
          ...stopOtherVoiceSessions(store.sessions, sessionId),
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

    setSessionMetadata: (sessionId, employeeId, agentName) => {
      set(store => ({
        sessions: {
          ...store.sessions,
          [sessionId]: {
            ...(store.sessions[sessionId] ?? DEFAULT_SESSION_STATE),
            employeeId,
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
    };
  })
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
