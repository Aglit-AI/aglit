import { create } from 'zustand';

import type { SendMessageAttachmentInput } from '../api/runtime-api';

type PendingRemoteNewChatLaunch = {
  sessionId: string;
  agentId: string | null;
  workspaceId: string | null;
  message: string;
  attachments?: SendMessageAttachmentInput[] | null;
  createdAt: number;
};

type RemoteNewChatLaunchState = {
  pendingBySessionId: Record<string, PendingRemoteNewChatLaunch>;
  setPendingLaunch: (launch: PendingRemoteNewChatLaunch) => void;
  peekLaunch: (sessionId: string) => PendingRemoteNewChatLaunch | null;
  consumeLaunch: (sessionId: string) => PendingRemoteNewChatLaunch | null;
  clearLaunch: (sessionId: string) => void;
};

export const useRemoteNewChatLaunchStore = create<RemoteNewChatLaunchState>((set, get) => ({
  pendingBySessionId: {},
  setPendingLaunch: launch =>
    set(current => ({
      pendingBySessionId: {
        ...current.pendingBySessionId,
        [launch.sessionId]: launch,
      },
    })),
  peekLaunch: sessionId => get().pendingBySessionId[sessionId] ?? null,
  consumeLaunch: sessionId => {
    const current = get().pendingBySessionId[sessionId] ?? null;
    if (!current) {
      return null;
    }
    set(state => {
      const next = { ...state.pendingBySessionId };
      delete next[sessionId];
      return {
        pendingBySessionId: next,
      };
    });
    return current;
  },
  clearLaunch: sessionId =>
    set(state => {
      if (!state.pendingBySessionId[sessionId]) {
        return state;
      }
      const next = { ...state.pendingBySessionId };
      delete next[sessionId];
      return {
        pendingBySessionId: next,
      };
    }),
}));
