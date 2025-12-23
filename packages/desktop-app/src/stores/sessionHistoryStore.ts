import { ConversationSummary, SessionConversation } from '@aglit-ai/types';
import { create } from 'zustand';

import { typedApi } from '../api/typed-api';

interface SessionHistoryState {
  // State
  summaries: ConversationSummary[];
  currentConversation: SessionConversation | null;
  loading: boolean;
  lastScanTime: Date | null;
  totalCount: number;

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

  loadRecentConversations: async (limit = 50, agentId?: string) => {
    set({ loading: true });

    try {
      const result = await typedApi.get('/chats', {
        query: { limit, agentId },
      });

      if (result.success) {
        set({
          // API returns lastActivity as string; cast for legacy type compatibility
          summaries: result.summaries as unknown as ConversationSummary[],
          totalCount: result.totalCount,
          lastScanTime: result.lastScanTime ? new Date(result.lastScanTime) : null,
          loading: false,
        });
      } else {
        console.error('Failed to load recent conversations:', result);
        set({ loading: false });
      }
    } catch (error) {
      console.error('Failed to load recent conversations:', error);
      set({ loading: false });
    }
  },

  loadConversation: async (sessionId: string, agentId: string) => {
    set({ loading: true });

    try {
      const result = await typedApi.get('/chats/{sessionId}', {
        params: { sessionId },
        query: { agentId },
      });

      if (result.success) {
        set({
          // API returns OpenAPI Conversation type; cast for legacy type compatibility
          currentConversation: result.conversation as unknown as SessionConversation,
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
      await typedApi.post('/chats/refresh', {});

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
