import { create } from 'zustand';

import { resolveConversationDisplayTitle } from '../utils/conversationDisplayTitle';

export const MAX_MINI_CHATS = 5;
export const MIN_FLOATING_CHAT_VIEWPORT_WIDTH = 900;
const STORAGE_KEY = 'aglit:web-chat-dock:v1';

export type MiniChatParticipant = {
  id: string;
  name: string;
  imageUrl?: string | null;
};

export type MiniChatReturnView = 'tasks' | 'new-chat';

export type MiniChatDescriptor = {
  sessionId: string;
  agentId: string;
  title: string;
  participants: MiniChatParticipant[];
  taskId?: string | null;
  ticketLabel?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  hasExplicitTitle?: boolean;
  returnView?: MiniChatReturnView;
};

const readContextRecord = (sessionContext: unknown): Record<string, unknown> | null =>
  sessionContext && typeof sessionContext === 'object'
    ? (sessionContext as Record<string, unknown>)
    : null;

export const resolveExplicitMiniChatTitle = (
  title: string | null | undefined,
  sessionContext: unknown
): string => {
  const context = readContextRecord(sessionContext);
  return context?.titleSource === 'explicit' ? title?.trim() || '' : '';
};

export const resolveMiniChatTitle = (
  title: string | null | undefined,
  sessionContext: unknown,
  options?: { taskId?: string | null }
): { title: string; hasExplicitTitle: boolean } => {
  const resolved = resolveConversationDisplayTitle({
    title,
    sessionContext,
    taskId: options?.taskId,
  });
  if (resolved.title) {
    return resolved;
  }
  const explicitTitle = resolveExplicitMiniChatTitle(title, sessionContext);
  if (explicitTitle) {
    return { title: explicitTitle, hasExplicitTitle: true };
  }
  return { title: '', hasExplicitTitle: false };
};

const resolveReturnView = (value: unknown): MiniChatReturnView | undefined =>
  value === 'tasks' || value === 'new-chat' ? value : undefined;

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
    ticketLabel: candidate.ticketLabel?.trim() || null,
    workspaceId: candidate.workspaceId?.trim() || null,
    deviceId: candidate.deviceId?.trim() || null,
    hasExplicitTitle: candidate.hasExplicitTitle === true,
    returnView: resolveReturnView(candidate.returnView),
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
      const next = {
        ...normalized,
        ...(existing?.hasExplicitTitle === true
          ? { title: existing.title, hasExplicitTitle: true }
          : {}),
        returnView: normalized.returnView ?? existing?.returnView,
        ticketLabel: normalized.ticketLabel || existing?.ticketLabel || null,
        taskId: normalized.taskId || existing?.taskId || null,
      };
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
