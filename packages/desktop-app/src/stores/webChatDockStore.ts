import type { SessionConversation } from '@aglit-ai/types';
import { create } from 'zustand';

import { resolveConversationDisplayTitle } from '../utils/conversationDisplayTitle';
import { projectCanonicalSessionMetadata } from '../utils/sessionMetadataProjection';
import { buildRemoteEmployeeSelectionScopeKey } from '../utils/remoteEmployeeSelection';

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
  requestedByEmail?: string | null;
  taskId?: string | null;
  ticketLabel?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  hasExplicitTitle?: boolean;
  returnView?: MiniChatReturnView;
  minimized?: boolean;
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
  options?: { taskId?: string | null; fallback?: string | null }
): { title: string; hasExplicitTitle: boolean } => {
  const resolved = projectCanonicalSessionMetadata({
    sessionId: '',
    title,
    sessionContext: sessionContext as SessionConversation['sessionContext'],
    taskId: options?.taskId,
    fallbackTitle: options?.fallback,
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
  adoptUnscopedChats: (scope: { deviceId?: string | null; workspaceId?: string | null }) => void;
};

export const buildMiniChatDockScopeKey = (options: {
  deviceId?: string | null;
  workspaceId?: string | null;
}): string | null => buildRemoteEmployeeSelectionScopeKey(options);

export const filterDockChatsForEmployee = (
  chats: MiniChatDescriptor[],
  options: {
    deviceId?: string | null;
    workspaceId?: string | null;
    excludeSessionId?: string | null;
  }
): MiniChatDescriptor[] => {
  const scopeKey = buildMiniChatDockScopeKey(options);
  const excludeSessionId = options.excludeSessionId?.trim() || null;
  return chats.filter(chat => {
    if (excludeSessionId && chat.sessionId === excludeSessionId) {
      return false;
    }
    if (!scopeKey) {
      return true;
    }
    const chatScope = buildMiniChatDockScopeKey({
      deviceId: chat.deviceId,
      workspaceId: chat.workspaceId,
    });
    return chatScope === scopeKey;
  });
};

export const filterUniversalDockChats = (
  chats: MiniChatDescriptor[],
  options?: { excludeSessionId?: string | null }
): MiniChatDescriptor[] => {
  const excludeSessionId = options?.excludeSessionId?.trim() || null;
  return chats
    .filter(chat => !excludeSessionId || chat.sessionId !== excludeSessionId)
    .slice(-MAX_MINI_CHATS);
};

export const limitDockChatsPerScope = (chats: MiniChatDescriptor[]): MiniChatDescriptor[] => {
  const scopeCounts = new Map<string | null, number>();
  const limited: MiniChatDescriptor[] = [];
  for (let index = chats.length - 1; index >= 0; index -= 1) {
    const chat = chats[index];
    const scopeKey = buildMiniChatDockScopeKey({
      deviceId: chat.deviceId,
      workspaceId: chat.workspaceId,
    });
    const count = scopeCounts.get(scopeKey) ?? 0;
    if (count >= MAX_MINI_CHATS) {
      continue;
    }
    scopeCounts.set(scopeKey, count + 1);
    limited.push(chat);
  }
  return limited.reverse();
};

const mergeOpenedDockChat = (
  chats: MiniChatDescriptor[],
  next: MiniChatDescriptor
): MiniChatDescriptor[] => {
  const scopeKey = buildMiniChatDockScopeKey({
    deviceId: next.deviceId,
    workspaceId: next.workspaceId,
  });
  const remaining: MiniChatDescriptor[] = [];
  const scoped: MiniChatDescriptor[] = [];
  chats.forEach(chat => {
    if (chat.sessionId === next.sessionId) {
      return;
    }
    const chatScope = buildMiniChatDockScopeKey({
      deviceId: chat.deviceId,
      workspaceId: chat.workspaceId,
    });
    if (chatScope === scopeKey) {
      scoped.push(chat);
      return;
    }
    remaining.push(chat);
  });
  return [...remaining, ...[...scoped, next].slice(-MAX_MINI_CHATS)];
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
  const taskId = candidate.taskId?.trim() || null;
  const taskTitle = resolveConversationDisplayTitle({
    title: candidate.title,
    taskId,
  });
  const hasExplicitTitle = candidate.hasExplicitTitle === true || taskTitle.hasExplicitTitle;
  const title =
    candidate.hasExplicitTitle === true ? candidate.title?.trim() || '' : taskTitle.title;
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
    title,
    participants:
      participants.length > 0 ? participants : [{ id: agentId, name: 'Assistant', imageUrl: null }],
    requestedByEmail: candidate.requestedByEmail?.trim().toLowerCase() || null,
    taskId,
    ticketLabel: candidate.ticketLabel?.trim() || null,
    workspaceId: candidate.workspaceId?.trim() || null,
    deviceId: candidate.deviceId?.trim() || null,
    hasExplicitTitle,
    returnView: resolveReturnView(candidate.returnView),
    minimized: candidate.minimized === true,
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
    return limitDockChatsPerScope(
      value.map(normalizeChat).filter((chat): chat is MiniChatDescriptor => Boolean(chat))
    );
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
        deviceId: normalized.deviceId || existing?.deviceId || null,
        workspaceId: normalized.workspaceId || existing?.workspaceId || null,
        minimized: false,
      };
      const chats = mergeOpenedDockChat(state.chats, next);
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
  adoptUnscopedChats: scope =>
    set(state => {
      const deviceId = scope.deviceId?.trim() || null;
      const workspaceId = scope.workspaceId?.trim() || null;
      if (!deviceId && !workspaceId) {
        return state;
      }
      let changed = false;
      const chats = state.chats.map(chat => {
        const nextDeviceId = chat.deviceId?.trim() || deviceId;
        const nextWorkspaceId = chat.workspaceId?.trim() || workspaceId;
        if (nextDeviceId === chat.deviceId && nextWorkspaceId === chat.workspaceId) {
          return chat;
        }
        changed = true;
        return {
          ...chat,
          deviceId: nextDeviceId,
          workspaceId: nextWorkspaceId,
        };
      });
      if (!changed) {
        return state;
      }
      persistChats(chats);
      return { chats };
    }),
}));
