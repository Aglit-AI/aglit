import { ConversationSummary, SessionConversation } from '@aglit-ai/types';
import { create } from 'zustand';

import api from '../api/api-client';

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

  // Load recent conversation summaries
  loadRecentConversations: async (limit = 50, agentId?: string) => {
    set({ loading: true });

    try {
      const queryParams = new URLSearchParams();
      queryParams.append('limit', limit.toString());
      if (agentId) {
        queryParams.append('agentId', agentId);
      }

      const result = await api.call<{
        success: boolean;
        summaries: ConversationSummary[];
        totalCount: number;
        lastScanTime: string;
      }>({
        method: 'GET',
        path: `/chats?${queryParams.toString()}`,
      });

      if (result.success) {
        set({
          summaries: result.summaries,
          totalCount: result.totalCount,
          lastScanTime: new Date(result.lastScanTime),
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

  // Load full conversation details
  loadConversation: async (sessionId: string, agentId: string) => {
    set({ loading: true });

    try {
      const result = await api.call<{
        success: boolean;
        conversation: SessionConversation;
      }>({
        method: 'GET',
        path: `/chats/${sessionId}?agentId=${agentId}`,
      });

      if (result.success) {
        set({
          currentConversation: result.conversation,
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

  // Refresh the session history cache
  refreshHistory: async () => {
    try {
      await api.call({
        method: 'POST',
        path: '/chats/refresh',
        body: {},
      });

      // Reload summaries after refresh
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
