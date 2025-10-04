import { create } from 'zustand';

interface ActiveSessionMetadata {
  agentId?: string;
  agentName?: string;
  title?: string;
  provider?: string;
  lastActivity?: number;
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

export const useSessionStreamingStore = create<SessionStreamingState>((set, get) => ({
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
        lastActivity: metadata?.lastActivity ?? Date.now()
      };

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
}));

export type { ActiveSessionEntry, ActiveSessionMetadata };
