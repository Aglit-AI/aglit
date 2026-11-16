import { create } from 'zustand';

export type FocusedLiveStreamRequest = {
  sessionId: string;
  streamId: string;
  source: string;
  requestedAt: number;
  nonce: number;
  fullscreen?: boolean;
  employeeId?: string;
  deviceId?: string;
};

type FocusedLiveStreamState = {
  request: FocusedLiveStreamRequest | null;
  selectedStreamIds: Record<string, string>;
  focusStream: (input: { sessionId: string; streamId: string; source: string; fullscreen?: boolean; employeeId?: string; deviceId?: string }) => void;
  setSelectedStream: (input: { sessionId: string; streamId: string }) => void;
  clearSelectedStream: (sessionId: string) => void;
  clearRequest: (nonce: number) => void;
};

export const useFocusedLiveStreamStore = create<FocusedLiveStreamState>((set, get) => ({
  request: null,
  selectedStreamIds: {},
  focusStream: input => {
    const sessionId = input.sessionId.trim();
    const streamId = input.streamId.trim();
    const source = input.source.trim() || 'unknown';
    if (!sessionId || !streamId) {
      return;
    }

    set({
      request: {
        sessionId,
        streamId,
        source,
        fullscreen: input.fullscreen,
        employeeId: input.employeeId?.trim() || undefined,
        deviceId: input.deviceId?.trim() || undefined,
        requestedAt: Date.now(),
        nonce: (get().request?.nonce ?? 0) + 1,
      },
      selectedStreamIds: {
        ...get().selectedStreamIds,
        [sessionId]: streamId,
      },
    });
  },
  setSelectedStream: input => {
    const sessionId = input.sessionId.trim();
    const streamId = input.streamId.trim();
    if (!sessionId || !streamId) {
      return;
    }
    set(state => ({
      selectedStreamIds:
        state.selectedStreamIds[sessionId] === streamId
          ? state.selectedStreamIds
          : {
              ...state.selectedStreamIds,
              [sessionId]: streamId,
            },
    }));
  },
  clearSelectedStream: sessionIdInput => {
    const sessionId = sessionIdInput.trim();
    if (!sessionId) {
      return;
    }
    set(state => {
      if (!state.selectedStreamIds[sessionId]) {
        return state;
      }
      const nextSelectedStreamIds = { ...state.selectedStreamIds };
      delete nextSelectedStreamIds[sessionId];
      return { selectedStreamIds: nextSelectedStreamIds };
    });
  },
  clearRequest: nonce => {
    set(state => (state.request?.nonce === nonce ? { request: null } : state));
  },
}));
