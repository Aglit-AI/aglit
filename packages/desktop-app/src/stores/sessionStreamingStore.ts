import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { StateStorage } from 'zustand/middleware';

interface ActiveSessionMetadata {
  agentId?: string;
  agentName?: string;
  title?: string;
  provider?: string;
  lastActivity?: number;
  streamId?: string | null;
  hasPendingApproval?: boolean;
}

interface ActiveSessionEntry extends ActiveSessionMetadata {
  startedAt: number;
}

interface SessionStreamingState {
  activeSessions: Record<string, ActiveSessionEntry>;
  markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => void;
  markComplete: (sessionId: string) => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;
  clearAll: () => void;
}

const fallbackStorage: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined
};

export const useSessionStreamingStore = create<SessionStreamingState>()(
  persist(
    (set, get) => ({
      activeSessions: {},

      markActive: (sessionId: string, metadata?: ActiveSessionMetadata) => {
        if (!sessionId) return;
        set(state => {
          const existingEntry = state.activeSessions[sessionId];
          const startedAt = existingEntry?.startedAt ?? Date.now();
          const nextEntry: ActiveSessionEntry = {
            ...existingEntry,
            ...metadata,
            startedAt,
            lastActivity: metadata?.lastActivity ?? Date.now(),
            streamId: metadata?.streamId !== undefined ? metadata.streamId : existingEntry?.streamId ?? null
          };

          if (!nextEntry.streamId) {
            delete nextEntry.streamId; // avoid storing nulls in persisted state
          }

          return {
            activeSessions: {
              ...state.activeSessions,
              [sessionId]: nextEntry
            }
          };
        });
      },

      markComplete: (sessionId: string) => {
        if (!sessionId) return;
        set(state => {
          if (!state.activeSessions[sessionId]) {
            return state;
          }
          const next = { ...state.activeSessions };
          delete next[sessionId];
          return { activeSessions: next };
        });
      },

      replaceSessionId: (currentId: string, nextId: string) => {
        if (!currentId || !nextId || currentId === nextId) {
          return;
        }
        set(state => {
          const currentEntry = state.activeSessions[currentId];
          if (!currentEntry) {
            return state;
          }
          const next = { ...state.activeSessions };
          delete next[currentId];
          next[nextId] = currentEntry;
          return { activeSessions: next };
        });
      },

      isActive: (sessionId: string) => Boolean(get().activeSessions[sessionId]),

      clearAll: () => set({ activeSessions: {} })
    }),
    {
      name: 'agent-session-streaming',
      storage: createJSONStorage(() => {
        if (typeof window === 'undefined') {
          return fallbackStorage;
        }
        try {
          return window.sessionStorage;
        } catch (error) {
          console.warn('⚠️ [SessionStreamingStore] sessionStorage unavailable, falling back to in-memory store:', error);
          return fallbackStorage;
        }
      }),
      partialize: state => ({ activeSessions: state.activeSessions })
    }
  )
);

export type { ActiveSessionEntry, ActiveSessionMetadata };
