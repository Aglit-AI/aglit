/**
 * Session Conversation Store
 *
 * Cross-window synced store for session conversation state.
 * This ensures that when voice mode creates messages in one window,
 * other windows (like the session overlay) receive the updates.
 *
 * The main window processes SSE events and updates this store.
 * Overlay windows receive updates via BroadcastChannel.
 */

import type { SessionConversation } from '@aglit-ai/types';
import { create } from 'zustand';

import { crossWindowSync } from './crossWindowSync';

interface SessionConversationState {
  // Map of sessionId -> conversation state
  conversations: Record<string, SessionConversation>;

  // Actions
  updateConversation: (sessionId: string, conversation: SessionConversation) => void;
  clearConversation: (sessionId: string) => void;
  getConversation: (sessionId: string) => SessionConversation | null;
}

export const useSessionConversationStore = create<SessionConversationState>()(
  crossWindowSync<SessionConversationState>('session-conversation-store', {
    include: ['conversations'],
    debounceMs: 100,
  })((set, get) => ({
    conversations: {},

    updateConversation: (sessionId, conversation) => {
      set(state => ({
        conversations: {
          ...state.conversations,
          [sessionId]: conversation,
        },
      }));
    },

    clearConversation: sessionId => {
      set(state => {
        const { [sessionId]: _, ...rest } = state.conversations;
        return { conversations: rest };
      });
    },

    getConversation: sessionId => {
      return get().conversations[sessionId] ?? null;
    },
  }))
);
