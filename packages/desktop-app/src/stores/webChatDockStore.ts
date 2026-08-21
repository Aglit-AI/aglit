import { create } from 'zustand';

export const MAX_MINI_CHATS = 5;
const STORAGE_KEY = 'aglit:web-chat-dock:v1';

export type MiniChatParticipant = {
  id: string;
  name: string;
  imageUrl?: string | null;
};

export type MiniChatDescriptor = {
  sessionId: string;
  agentId: string;
  title: string;
  participants: MiniChatParticipant[];
  taskId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  hasExplicitTitle?: boolean;
};

export const resolveExplicitMiniChatTitle = (
  title: string | null | undefined,
  sessionContext: unknown
): string => {
  const context =
    sessionContext && typeof sessionContext === 'object'
      ? (sessionContext as Record<string, unknown>)
      : null;
  return context?.titleSource === 'explicit' ? title?.trim() || '' : '';
};

type WebChatDockState = {
  chats: MiniChatDescriptor[];
  openChat: (chat: MiniChatDescriptor) => void;
  updateChat: (sessionId: string, patch: Partial<MiniChatDescriptor>) => void;
  closeChat: (sessionId: string) => void;
};

const normalizeChat = (value: unknown): MiniChatDescriptor | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Partial<MiniChatDescriptor>;
  const sessionId = candidate.sessionId?.trim();
  const agentId = candidate.agentId?.trim();
  if (!sessionId || !agentId) {
    return null;
  }
  const participants = Array.isArray(candidate.participants)
    ? candidate.participants
        .filter((participant): participant is MiniChatParticipant =>
          Boolean(participant?.id?.trim() && participant?.name?.trim())
        )
        .map(participant => ({
          id: participant.id.trim(),
          name: participant.name.trim(),
          imageUrl: participant.imageUrl ?? null,
        }))
    : [];
  return {
    sessionId,
    agentId,
    title: candidate.hasExplicitTitle === true ? candidate.title?.trim() || '' : '',
    participants:
      participants.length > 0 ? participants : [{ id: agentId, name: 'Assistant', imageUrl: null }],
    taskId: candidate.taskId?.trim() || null,
    workspaceId: candidate.workspaceId?.trim() || null,
    deviceId: candidate.deviceId?.trim() || null,
    hasExplicitTitle: candidate.hasExplicitTitle === true,
  };
};

const readPersistedChats = (): MiniChatDescriptor[] => {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map(normalizeChat)
      .filter((chat): chat is MiniChatDescriptor => Boolean(chat))
      .slice(-MAX_MINI_CHATS);
  } catch {
    return [];
  }
};

const persistChats = (chats: MiniChatDescriptor[]): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(chats));
  } catch {
    // Local persistence is best effort; in-memory chat state remains usable.
  }
};

export const useWebChatDockStore = create<WebChatDockState>(set => ({
  chats: readPersistedChats(),
  openChat: chat =>
    set(state => {
      const normalized = normalizeChat(chat);
      if (!normalized) {
        return state;
      }
      const existing = state.chats.find(item => item.sessionId === normalized.sessionId);
      const next =
        existing?.hasExplicitTitle === true
          ? { ...normalized, title: existing.title, hasExplicitTitle: true }
          : normalized;
      const chats = [
        ...state.chats.filter(existing => existing.sessionId !== normalized.sessionId),
        next,
      ].slice(-MAX_MINI_CHATS);
      persistChats(chats);
      return { chats };
    }),
  updateChat: (sessionId, patch) =>
    set(state => {
      const chats = state.chats.map(chat => {
        if (chat.sessionId !== sessionId) {
          return chat;
        }
        return normalizeChat({ ...chat, ...patch }) ?? chat;
      });
      persistChats(chats);
      return { chats };
    }),
  closeChat: sessionId =>
    set(state => {
      const chats = state.chats.filter(chat => chat.sessionId !== sessionId);
      persistChats(chats);
      return { chats };
    }),
}));
