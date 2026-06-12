import { create } from 'zustand';

export type FocusedLiveStreamRequest = {
  sessionId: string;
  streamId: string;
  source: string;
  requestedAt: number;
  nonce: number;
};

type FocusedLiveStreamState = {
  request: FocusedLiveStreamRequest | null;
  focusStream: (input: { sessionId: string; streamId: string; source: string }) => void;
  clearRequest: (nonce: number) => void;
};

export const useFocusedLiveStreamStore = create<FocusedLiveStreamState>((set, get) => ({
  request: null,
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
        requestedAt: Date.now(),
        nonce: (get().request?.nonce ?? 0) + 1,
      },
    });
  },
  clearRequest: nonce => {
    set(state => (state.request?.nonce === nonce ? { request: null } : state));
  },
}));
