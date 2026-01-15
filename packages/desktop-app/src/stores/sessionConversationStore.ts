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

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';
import { create } from 'zustand';

import { crossWindowSync } from './crossWindowSync';

interface SessionConversationState {
  // Map of sessionId -> conversation state
  conversations: Record<string, SessionConversation>;

  // Actions
  updateConversation: (sessionId: string, conversation: SessionConversation) => void;
  appendMessage: (sessionId: string, message: SessionMessage) => void;
  updateLastAssistantMessage: (sessionId: string, content: string) => void;
  clearConversation: (sessionId: string) => void;
  getConversation: (sessionId: string) => SessionConversation | null;
  /**
   * Mark a queued message as sent by its clientMessageId.
   * Called when the queued message is actually sent to the agent.
   */
  markMessageAsSent: (sessionId: string, clientMessageId: string) => void;
  /**
   * Check if a session has any queued messages waiting to be sent.
   */
  hasQueuedMessages: (sessionId: string) => boolean;
  /**
   * Get the count of queued messages for a session.
   */
  getQueuedMessageCount: (sessionId: string) => number;
  /**
   * Remove all queued assistant messages (placeholders) for a session.
   * Called when the real response starts streaming.
   */
  removeQueuedAssistantMessages: (sessionId: string) => void;
}

export const useSessionConversationStore = create<SessionConversationState>()(
  crossWindowSync<SessionConversationState>('session-conversation-store', {
    include: ['conversations'],
    debounceMs: 100,
  })((set, get) => ({
    conversations: {},

    updateConversation: (sessionId, conversation) => {
      set(state => {
        const existing = state.conversations[sessionId];

        // Preserve any queued messages that haven't been sent yet
        // These are client-side only and would be lost on server updates
        const queuedMessages = existing?.messages?.filter(msg => msg.status === 'queued') ?? [];

        if (queuedMessages.length === 0) {
          // No queued messages to preserve, just replace
          return {
            conversations: {
              ...state.conversations,
              [sessionId]: conversation,
            },
          };
        }

        // Merge: new conversation messages + preserved queued messages at the end
        return {
          conversations: {
            ...state.conversations,
            [sessionId]: {
              ...conversation,
              messages: [...(conversation.messages ?? []), ...queuedMessages],
            },
          },
        };
      });
    },

    appendMessage: (sessionId, message) => {
      set(state => {
        const existing = state.conversations[sessionId];
        if (!existing) {
          // Create a minimal conversation if none exists
          return {
            conversations: {
              ...state.conversations,
              [sessionId]: {
                id: sessionId,
                agentId: '',
                agentName: '',
                sessionPath: '',
                startTime: new Date(),
                lastActivity: new Date(),
                title: '',
                messages: [message],
                toolExecutions: [],
                sessionContext: {},
              },
            },
          };
        }
        // Append to existing conversation
        return {
          conversations: {
            ...state.conversations,
            [sessionId]: {
              ...existing,
              messages: [...(existing.messages ?? []), message],
              lastActivity: new Date(),
            },
          },
        };
      });
    },

    updateLastAssistantMessage: (sessionId, content) => {
      set(state => {
        const existing = state.conversations[sessionId];
        if (!existing) {
          // Create a minimal conversation with an assistant message
          return {
            conversations: {
              ...state.conversations,
              [sessionId]: {
                id: sessionId,
                agentId: '',
                agentName: '',
                sessionPath: '',
                startTime: new Date(),
                lastActivity: new Date(),
                title: '',
                messages: [{ role: 'assistant' as const, content, timestamp: new Date() }],
                toolExecutions: [],
                sessionContext: {},
              },
            },
          };
        }

        const messages = [...(existing.messages ?? [])];
        const lastIdx = messages.length - 1;

        // If last message is from assistant, update it; otherwise append new assistant message
        if (lastIdx >= 0 && messages[lastIdx].role === 'assistant') {
          messages[lastIdx] = { ...messages[lastIdx], content, timestamp: new Date() };
        } else {
          messages.push({ role: 'assistant' as const, content, timestamp: new Date() });
        }

        return {
          conversations: {
            ...state.conversations,
            [sessionId]: {
              ...existing,
              messages,
              lastActivity: new Date(),
            },
          },
        };
      });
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

    markMessageAsSent: (sessionId, clientMessageId) => {
      set(state => {
        const existing = state.conversations[sessionId];
        if (!existing?.messages) return state;

        const messages = existing.messages.map(msg => {
          if (msg.clientMessageId === clientMessageId && msg.status === 'queued') {
            return { ...msg, status: 'sent' as const };
          }
          return msg;
        });

        return {
          conversations: {
            ...state.conversations,
            [sessionId]: {
              ...existing,
              messages,
            },
          },
        };
      });
    },

    hasQueuedMessages: sessionId => {
      const conversation = get().conversations[sessionId];
      if (!conversation?.messages) return false;
      return conversation.messages.some(msg => msg.status === 'queued');
    },

    getQueuedMessageCount: sessionId => {
      const conversation = get().conversations[sessionId];
      if (!conversation?.messages) return 0;
      return conversation.messages.filter(msg => msg.status === 'queued').length;
    },

    removeQueuedAssistantMessages: sessionId => {
      set(state => {
        const existing = state.conversations[sessionId];
        if (!existing?.messages) return state;

        // Filter out assistant messages with status 'queued' (placeholders)
        const messages = existing.messages.filter(
          msg => !(msg.role === 'assistant' && msg.status === 'queued')
        );

        return {
          conversations: {
            ...state.conversations,
            [sessionId]: {
              ...existing,
              messages,
            },
          },
        };
      });
    },
  }))
);
