import { P1ChatConversation, P1ChatConversationSummary } from '@aglit-ai/types';
import { create } from 'zustand';

import { getChatAPI } from '../api/chat-api';
import { executeTool } from '../hooks/useToolsAPI';
import { getRemoteScopedReferenceIdFromUrl } from '../utils/remoteScopedNavigation';
import { useProviderSettingsStore } from './providerSettingsStore';

interface SessionHistoryState {
  // State
  summaries: P1ChatConversationSummary[];
  currentConversation: P1ChatConversation | null;
  loading: boolean;
  lastScanTime: Date | null;
  totalCount: number;
  hasMore: boolean;

  // Actions
  loadRecentConversations: (limit?: number, agentId?: string) => Promise<void>;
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
  sessionContext?: P1ChatConversationSummary['sessionContext'];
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
    ...(summary.sessionContext ? { sessionContext: summary.sessionContext } : {}),
  } as unknown as P1ChatConversationSummary;
};

export const useSessionHistoryStore = create<SessionHistoryState>((set, get) => ({
  // Initial state
  summaries: [],
  currentConversation: null,
  loading: false,
  lastScanTime: null,
  totalCount: 0,
  hasMore: true,

  loadRecentConversations: async (limit = 10, agentId?: string) => {
    set({ loading: true });

    try {
      if (isRemoteChatMode()) {
        const aglitReferenceId = getRemoteScopedReferenceIdFromUrl();
        const query = new URLSearchParams({
          limit: String(limit),
          ...(agentId ? { agentId } : {}),
          ...(aglitReferenceId ? { aglitReferenceId } : {}),
        });
        const data = (await getChatAPI().fetchJson<{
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
        const summaries = sourceItems
          .map(item => normalizeSummary(item))
          .filter((item): item is P1ChatConversationSummary => Boolean(item));

        set({
          summaries,
          totalCount: typeof data.totalCount === 'number' ? data.totalCount : summaries.length,
          lastScanTime: data.lastScanTime ? new Date(data.lastScanTime) : null,
          hasMore:
            typeof data.hasMore === 'boolean'
              ? data.hasMore
              : typeof data.totalCount === 'number'
                ? summaries.length < data.totalCount
                : false,
          loading: false,
        });
        return;
      }

      const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
      const result = await executeTool({
        toolName: 'p1_chat',
        agentId: 'root-agent',
        args: {
          action: 'list',
          limit,
          ...(agentId ? { agentId } : {}),
          ...(showHiddenChats ? { includeHidden: true } : {}),
        },
        x_aglit_ai_tool_reason: 'UI: Load recent conversations',
      });

      console.log('📋 [sessionHistoryStore] p1_chat result:', {
        success: result.success,
        hasData: !!result.data,
        dataKeys: result.data ? Object.keys(result.data) : [],
      });

      if (result.success && result.data) {
        // Cast to the list action output type
        const data = result.data as {
          summaries: P1ChatConversationSummary[];
          totalCount: number;
          lastScanTime?: string;
          hasMore?: boolean;
        };
        console.log('✅ [sessionHistoryStore] Loaded conversations:', {
          count: data.summaries?.length ?? 0,
          totalCount: data.totalCount,
          lastScanTime: data.lastScanTime,
          summariesType: typeof data.summaries,
          summariesIsArray: Array.isArray(data.summaries),
        });
        set({
          summaries: data.summaries ?? [],
          totalCount: data.totalCount ?? 0,
          lastScanTime: data.lastScanTime ? new Date(data.lastScanTime) : null,
          hasMore:
            data.hasMore ??
            (data.summaries ? data.summaries.length < (data.totalCount ?? 0) : false),
          loading: false,
        });
        if (import.meta.env.DEV) {
          console.log('📋 [sessionHistoryStore] summaries updated:', {
            summaries: data.summaries?.length ?? 0,
            totalCount: data.totalCount ?? 0,
            hasMore: data.hasMore,
            lastScanTime: data.lastScanTime,
          });
        }
      } else {
        console.error('❌ [sessionHistoryStore] Failed to load recent conversations:', {
          success: result.success,
          hasData: !!result.data,
          error: result.error,
          isError: result.isError,
        });
        set({ loading: false });
      }
    } catch (error) {
      console.error('❌ [sessionHistoryStore] Exception loading recent conversations:', error);
      set({ loading: false });
    }
  },

  loadConversation: async (sessionId: string, agentId: string) => {
    set({ loading: true });

    try {
      if (isRemoteChatMode()) {
        const result = await getChatAPI().getChat(sessionId, agentId);
        const remoteConversation =
          (result as { conversation?: P1ChatConversation; chat?: P1ChatConversation })
            .conversation ??
          (result as { conversation?: P1ChatConversation; chat?: P1ChatConversation }).chat;
        if (remoteConversation) {
          set({
            currentConversation: remoteConversation,
            loading: false,
          });
          return;
        }
      }

      const result = await executeTool({
        toolName: 'p1_chat',
        agentId: 'root-agent',
        args: { action: 'get', sessionId, agentId },
        x_aglit_ai_tool_reason: 'UI: Load conversation',
      });

      // Cast to the get action output type
      const data = result.data as { conversation?: P1ChatConversation } | undefined;
      if (result.success && data?.conversation) {
        set({
          currentConversation: data.conversation,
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
      if (isRemoteChatMode()) {
        await get().loadRecentConversations();
        return;
      }
      await executeTool({
        toolName: 'p1_chat',
        agentId: 'root-agent',
        args: { action: 'refresh' },
        x_aglit_ai_tool_reason: 'UI: Refresh chat history',
      });

      await get().loadRecentConversations();
    } catch (error) {
      console.error('Failed to refresh session history:', error);
    }
  },

  // Clear current conversation
  clearCurrentConversation: () => {
    set({ currentConversation: null });
  },
}));

// NOTE: Auto-refresh polling was removed. Session history is now refreshed via
// SSE events from the sseSubscriptionManager when sessions start, stop, or change.
// See sseSubscriptionManager.ts requestRecentHistoryRefresh() which calls
// loadRecentConversations() in response to history_refresh events.
