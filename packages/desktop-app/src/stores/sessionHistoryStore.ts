import { P1ChatConversation, P1ChatConversationSummary } from '@aglit-ai/types';
import { create } from 'zustand';

import { getRuntimeAPI } from '../api/runtime-api';
import {
  getPublicChatAuthSessionId,
  getPublicRuntimeApiKey,
  getRemoteUserAuthHeaders,
  setPublicChatSessionOwnerToken,
} from '../config/api';
import { getRemoteScopedReferenceIdFromUrl } from '../utils/remoteScopedNavigation';
import { useProviderSettingsStore } from './providerSettingsStore';

let recentConversationsLoadPromise: Promise<void> | null = null;
let recentConversationsLastRequestKey: string | null = null;
let recentConversationsLastRequestAt = 0;
const RECENT_CONVERSATIONS_REQUEST_DEDUPE_MS = 4000;

interface SessionHistoryState {
  summaries: P1ChatConversationSummary[];
  currentConversation: P1ChatConversation | null;
  loading: boolean;
  lastScanTime: Date | null;
  totalCount: number;
  hasMore: boolean;
  loadRecentConversations: (
    limit?: number,
    agentId?: string,
    offset?: number,
    options?: { remoteAuthApiKey?: string; remoteAuthUserEmail?: string }
  ) => Promise<void>;
  loadConversation: (sessionId: string, agentId: string) => Promise<void>;
  refreshHistory: () => Promise<void>;
  clearCurrentConversation: () => void;
}

type RemoteSummaryLike = {
  id?: string;
  agentId?: string;
  agentName?: string;
  title?: string;
  lastActivity?: string | number | Date;
  lastMessageActivity?: string | number | Date;
  startTime?: string | number | Date;
  messageCount?: number;
  toolExecutionCount?: number;
  hasErrors?: boolean;
  hasPendingApproval?: boolean;
  preview?: string;
  status?: 'active' | 'paused' | 'completed' | string;
  sessionOwnerToken?: string;
  sessionContext?: P1ChatConversationSummary['sessionContext'];
  recentPreviewFramePath?: string | null;
  previewFramePath?: string | null;
  latestPreviewFramePath?: string | null;
  latestFramePath?: string | null;
  recentPreviewFirstMessage?: string | null;
  recentPreviewLatestMessage?: string | null;
  recentPreviewLatestKind?: string | null;
  recentPreviewLatestIsReasoning?: boolean | null;
};

const isRemoteChatMode = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const chatMode = (window as any).__CHAT_MODE__;
  return (
    chatMode === 'public' ||
    chatMode === 'user' ||
    window.location.pathname.includes('/remote-access/')
  );
};

const hasUsableRemoteWorkspaceAuth = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = window.location.pathname || '';
  if (!pathname.includes('/remote-access/workspaces')) {
    return true;
  }
  if (getPublicRuntimeApiKey()) {
    return true;
  }
  if (Object.keys(getRemoteUserAuthHeaders()).length > 0) {
    return true;
  }
  const publicChatSessionId = getPublicChatAuthSessionId();
  return Boolean(
    publicChatSessionId &&
    !publicChatSessionId.startsWith('workspace:') &&
    publicChatSessionId.trim().length > 0
  );
};

const isUnsupportedRemotePublicHistoryError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const normalized = message.toLowerCase();
  return (
    normalized.includes('authentication required') ||
    normalized.includes('api key is required') ||
    normalized.includes('remote public chat access is not enabled for this agent') ||
    normalized.includes('remote public chat access is not enabled')
  );
};

const normalizeSummary = (summary: RemoteSummaryLike): P1ChatConversationSummary | null => {
  const id = typeof summary.id === 'string' ? summary.id.trim() : '';
  if (!id) {
    return null;
  }

  const lastActivitySource = summary.lastActivity ?? summary.startTime ?? new Date().toISOString();
  const lastActivityDate = new Date(lastActivitySource);
  const lastActivity = Number.isNaN(lastActivityDate.getTime())
    ? new Date().toISOString()
    : lastActivityDate.toISOString();
  const lastMessageActivity =
    summary.lastMessageActivity != null
      ? (() => {
          const value = new Date(summary.lastMessageActivity);
          return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
        })()
      : undefined;
  const normalizedSessionContext: Record<string, unknown> =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? { ...(summary.sessionContext as Record<string, unknown>) }
      : {};
  const previewFramePathCandidates = [
    typeof normalizedSessionContext.recentPreviewFramePath === 'string'
      ? normalizedSessionContext.recentPreviewFramePath
      : null,
    summary.recentPreviewFramePath,
    summary.previewFramePath,
    summary.latestPreviewFramePath,
    summary.latestFramePath,
  ];
  const recentPreviewFramePath =
    previewFramePathCandidates.find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0
    ) ?? null;

  if (recentPreviewFramePath) {
    normalizedSessionContext.recentPreviewFramePath = recentPreviewFramePath;
  }
  if (
    typeof normalizedSessionContext.recentPreviewFirstMessage !== 'string' &&
    typeof summary.recentPreviewFirstMessage === 'string' &&
    summary.recentPreviewFirstMessage.trim().length > 0
  ) {
    normalizedSessionContext.recentPreviewFirstMessage = summary.recentPreviewFirstMessage.trim();
  }
  if (
    typeof normalizedSessionContext.recentPreviewLatestMessage !== 'string' &&
    typeof summary.recentPreviewLatestMessage === 'string' &&
    summary.recentPreviewLatestMessage.trim().length > 0
  ) {
    normalizedSessionContext.recentPreviewLatestMessage = summary.recentPreviewLatestMessage.trim();
  }
  if (
    typeof normalizedSessionContext.recentPreviewLatestKind !== 'string' &&
    typeof summary.recentPreviewLatestKind === 'string' &&
    summary.recentPreviewLatestKind.trim().length > 0
  ) {
    normalizedSessionContext.recentPreviewLatestKind = summary.recentPreviewLatestKind.trim();
  }
  if (
    typeof normalizedSessionContext.recentPreviewLatestIsReasoning !== 'boolean' &&
    typeof summary.recentPreviewLatestIsReasoning === 'boolean'
  ) {
    normalizedSessionContext.recentPreviewLatestIsReasoning =
      summary.recentPreviewLatestIsReasoning;
  }

  return {
    id,
    agentId: typeof summary.agentId === 'string' ? summary.agentId : 'root-agent',
    agentName: typeof summary.agentName === 'string' ? summary.agentName : 'Assistant',
    title:
      typeof summary.title === 'string' && summary.title.trim().length > 0
        ? summary.title.trim()
        : `Session ${id}`,
    lastActivity,
    messageCount: typeof summary.messageCount === 'number' ? summary.messageCount : 0,
    toolExecutionCount:
      typeof summary.toolExecutionCount === 'number' ? summary.toolExecutionCount : 0,
    hasErrors: typeof summary.hasErrors === 'boolean' ? summary.hasErrors : false,
    ...(lastMessageActivity ? { lastMessageActivity } : {}),
    ...(typeof summary.hasPendingApproval === 'boolean'
      ? { hasPendingApproval: summary.hasPendingApproval }
      : {}),
    ...(typeof summary.preview === 'string' ? { preview: summary.preview } : {}),
    status:
      summary.status === 'active' || summary.status === 'paused' || summary.status === 'completed'
        ? summary.status
        : 'completed',
    ...(Object.keys(normalizedSessionContext).length > 0
      ? { sessionContext: normalizedSessionContext }
      : {}),
  } as unknown as P1ChatConversationSummary;
};

const loadRecentConversationSummaries = async (
  limit: number,
  agentId?: string,
  offset?: number,
  options?: { remoteAuthApiKey?: string; remoteAuthUserEmail?: string }
): Promise<{
  summaries: P1ChatConversationSummary[];
  totalCount: number;
  lastScanTime: Date | null;
  hasMore: boolean;
}> => {
  if (
    typeof window !== 'undefined' &&
    window.location.pathname.includes('/remote-access/workspaces')
  ) {
    return {
      summaries: [],
      totalCount: 0,
      lastScanTime: null,
      hasMore: false,
    };
  }

  const workspaceId = isRemoteChatMode() ? getRemoteScopedReferenceIdFromUrl() : null;
  if (workspaceId && !hasUsableRemoteWorkspaceAuth()) {
    return {
      summaries: [],
      totalCount: 0,
      lastScanTime: null,
      hasMore: false,
    };
  }
  const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
  const remoteAuthApiKey =
    typeof options?.remoteAuthApiKey === 'string' && options.remoteAuthApiKey.trim().length > 0
      ? options.remoteAuthApiKey.trim()
      : undefined;
  const remoteAuthUserEmail =
    typeof options?.remoteAuthUserEmail === 'string' &&
    options.remoteAuthUserEmail.trim().length > 0
      ? options.remoteAuthUserEmail.trim().toLowerCase()
      : undefined;
  const normalizedOffset = Math.max(0, offset ?? 0);
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(normalizedOffset),
    ...(agentId ? { agentId } : {}),
    ...(showHiddenChats ? { includeHidden: 'true' } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(remoteAuthApiKey ? { authApiKey: remoteAuthApiKey } : {}),
    ...(remoteAuthUserEmail ? { authUserEmail: remoteAuthUserEmail } : {}),
  });
  const data = (await getRuntimeAPI().fetchJson<{
    success?: boolean;
    summaries?: RemoteSummaryLike[];
    conversations?: RemoteSummaryLike[];
    chats?: RemoteSummaryLike[];
    totalCount?: number;
    lastScanTime?: string;
    hasMore?: boolean;
  }>('GET', `/chats?${query.toString()}`)) ?? {
    summaries: [],
  };

  const sourceItems = Array.isArray(data.summaries)
    ? data.summaries
    : Array.isArray(data.conversations)
      ? data.conversations
      : Array.isArray(data.chats)
        ? data.chats
        : [];
  if (isRemoteChatMode()) {
    for (const item of sourceItems) {
      const sessionId = typeof item?.id === 'string' ? item.id.trim() : '';
      const ownerToken =
        typeof item?.sessionOwnerToken === 'string' ? item.sessionOwnerToken.trim() : '';
      if (sessionId && ownerToken) {
        setPublicChatSessionOwnerToken(sessionId, ownerToken);
      }
    }
  }
  const summaries = sourceItems
    .map(item => normalizeSummary(item))
    .filter((item): item is P1ChatConversationSummary => Boolean(item));

  return {
    summaries,
    totalCount: typeof data.totalCount === 'number' ? data.totalCount : summaries.length,
    lastScanTime: data.lastScanTime ? new Date(data.lastScanTime) : null,
    hasMore:
      typeof data.hasMore === 'boolean'
        ? data.hasMore
        : typeof data.totalCount === 'number'
          ? normalizedOffset + summaries.length < data.totalCount
          : false,
  };
};

const buildRecentConversationRequestKey = (
  limit: number,
  agentId?: string,
  offset?: number,
  options?: { remoteAuthApiKey?: string; remoteAuthUserEmail?: string }
): string => {
  const workspaceId = isRemoteChatMode() ? getRemoteScopedReferenceIdFromUrl() : null;
  const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
  const remoteAuthApiKey =
    typeof options?.remoteAuthApiKey === 'string' && options.remoteAuthApiKey.trim().length > 0
      ? options.remoteAuthApiKey.trim()
      : null;
  const remoteAuthUserEmail =
    typeof options?.remoteAuthUserEmail === 'string' &&
    options.remoteAuthUserEmail.trim().length > 0
      ? options.remoteAuthUserEmail.trim().toLowerCase()
      : null;
  return JSON.stringify({
    limit,
    offset: offset ?? 0,
    agentId: agentId ?? null,
    showHiddenChats,
    workspaceId: workspaceId ?? null,
    remoteAuthApiKey,
    remoteAuthUserEmail,
  });
};

export const useSessionHistoryStore = create<SessionHistoryState>((set, get) => ({
  summaries: [],
  currentConversation: null,
  loading: false,
  lastScanTime: null,
  totalCount: 0,
  hasMore: true,

  loadRecentConversations: async (
    limit = 10,
    agentId?: string,
    offset?: number,
    options?: { remoteAuthApiKey?: string; remoteAuthUserEmail?: string }
  ) => {
    if (recentConversationsLoadPromise) {
      return recentConversationsLoadPromise;
    }

    const normalizedOffset = Math.max(0, Math.trunc(offset ?? 0));
    const isBackgroundRefresh =
      normalizedOffset === 0 &&
      typeof document !== 'undefined' &&
      typeof window !== 'undefined' &&
      (document.visibilityState !== 'visible' || !window.document.hasFocus());
    if (isBackgroundRefresh) {
      return;
    }
    const requestKey = buildRecentConversationRequestKey(limit, agentId, normalizedOffset, options);
    const now = Date.now();
    if (
      recentConversationsLastRequestKey === requestKey &&
      now - recentConversationsLastRequestAt < RECENT_CONVERSATIONS_REQUEST_DEDUPE_MS
    ) {
      return;
    }
    recentConversationsLastRequestKey = requestKey;
    recentConversationsLastRequestAt = now;

    recentConversationsLoadPromise = (async () => {
      set({ loading: true });
      try {
        const data = await loadRecentConversationSummaries(
          limit,
          agentId,
          normalizedOffset,
          options
        );
        set(state => {
          const mergedSummaries =
            normalizedOffset > 0
              ? [
                  ...state.summaries,
                  ...data.summaries.filter(
                    summary => !state.summaries.some(existing => existing.id === summary.id)
                  ),
                ]
              : data.summaries;

          return {
            summaries: mergedSummaries,
            totalCount: data.totalCount,
            lastScanTime: data.lastScanTime,
            hasMore: data.hasMore,
            loading: false,
          };
        });
      } catch (error) {
        const pathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
        const isWorkspaceRemote = pathname.includes('/remote-access/workspaces');
        if (isRemoteChatMode() && isUnsupportedRemotePublicHistoryError(error)) {
          set(state => ({
            summaries: normalizedOffset > 0 ? state.summaries : [],
            totalCount: normalizedOffset > 0 ? state.totalCount : 0,
            hasMore: false,
            loading: false,
          }));
          return;
        }
        if (isWorkspaceRemote) {
          set(state => ({
            summaries: normalizedOffset > 0 ? state.summaries : [],
            totalCount: normalizedOffset > 0 ? state.totalCount : 0,
            hasMore: false,
            loading: false,
          }));
          return;
        }
        console.error('Failed to load recent conversations:', error);
        set({ loading: false });
      } finally {
        recentConversationsLoadPromise = null;
      }
    })();

    return recentConversationsLoadPromise;
  },

  loadConversation: async (sessionId: string, agentId: string) => {
    set({ loading: true });

    try {
      const result = await getRuntimeAPI().getChat(sessionId, agentId);
      if (
        isRemoteChatMode() &&
        result &&
        typeof result === 'object' &&
        typeof (result as { sessionOwnerToken?: unknown }).sessionOwnerToken === 'string'
      ) {
        setPublicChatSessionOwnerToken(
          sessionId,
          (result as { sessionOwnerToken: string }).sessionOwnerToken
        );
      }
      const conversation =
        (result as { conversation?: P1ChatConversation; chat?: P1ChatConversation }).conversation ??
        (result as { conversation?: P1ChatConversation; chat?: P1ChatConversation }).chat;
      if (conversation) {
        set({
          currentConversation: conversation,
          loading: false,
        });
      } else {
        console.error('Failed to load conversation:', result);
        set({ loading: false });
      }
    } catch (error) {
      console.error('Failed to load conversation:', error);
      set({ loading: false });
    }
  },

  refreshHistory: async () => {
    try {
      recentConversationsLastRequestKey = null;
      recentConversationsLastRequestAt = 0;
      await get().loadRecentConversations();
    } catch (error) {
      console.error('Failed to refresh session history:', error);
    }
  },

  clearCurrentConversation: () => {
    set({ currentConversation: null });
  },
}));

// NOTE: Auto-refresh polling was removed. Session history is now refreshed via
// SSE events from the sseSubscriptionManager when sessions start, stop, or change.
// See sseSubscriptionManager.ts requestRecentHistoryRefresh() which calls
// loadRecentConversations() in response to history_refresh events.
