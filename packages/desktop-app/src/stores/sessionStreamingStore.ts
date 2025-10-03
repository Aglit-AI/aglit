import { create } from 'zustand';

interface ActiveSessionEntry {
  startedAt: number;
}

interface SessionStreamingState {
  activeSessions: Record<string, ActiveSessionEntry>;
  markActive: (sessionId: string) => void;
  markComplete: (sessionId: string) => void;
  replaceSessionId: (currentId: string, nextId: string) => void;
  isActive: (sessionId: string) => boolean;
  clearAll: () => void;
}

export const useSessionStreamingStore = create<SessionStreamingState>((set, get) => ({
  activeSessions: {},

  markActive: (sessionId: string) => {
    if (!sessionId) return;
    set(state => ({
      activeSessions: {
        ...state.activeSessions,
        [sessionId]: state.activeSessions[sessionId] ?? { startedAt: Date.now() }
      }
    }));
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
