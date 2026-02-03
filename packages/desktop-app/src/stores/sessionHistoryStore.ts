import { P1ChatConversation, P1ChatConversationSummary } from '@aglit-ai/types';
import { create } from 'zustand';

import { executeTool } from '../hooks/useToolsAPI';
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
      const showHiddenChats = useProviderSettingsStore.getState().showHiddenChats;
      const result = await executeTool({
        toolName: 'p1_chat',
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
      const result = await executeTool({
        toolName: 'p1_chat',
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
      await executeTool({
        toolName: 'p1_chat',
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
