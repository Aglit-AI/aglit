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

        const nextMessages = conversation.messages ?? [];
        const existingMessages = existing?.messages ?? [];

        const existingSignatures = new Set<string>();
        const existingClientIds = new Set<string>();
        nextMessages.forEach(message => {
          const content = typeof message.content === 'string' ? message.content.trim() : '';
          existingSignatures.add(`${message.role}:${content}`);
          if (message.clientMessageId) {
            existingClientIds.add(message.clientMessageId);
          }
        });

        const shouldPreserveVoiceAssistant = (message: SessionMessage): boolean => {
          if (message.role !== 'assistant') {
            return false;
          }
          if (message.status === 'queued') {
            return false;
          }
          const metadata = message.metadata as Record<string, unknown> | undefined;
          const fromVoice =
            metadata?.fromVoiceAssistant === true ||
            metadata?.fromVoiceReasoning === true ||
            metadata?.fromVoiceToolReason === true;
          if (!fromVoice) {
            return false;
          }
          const content = typeof message.content === 'string' ? message.content.trim() : '';
          const signature = `${message.role}:${content}`;
          return !existingSignatures.has(signature);
        };

        // Preserve queued messages and optimistic user messages not yet in server payload.
        const preservedMessages = existingMessages.filter(message => {
          if (message.status === 'queued') {
            return true;
          }
          if (shouldPreserveVoiceAssistant(message)) {
            return true;
          }
          if (message.role !== 'user' || !message.clientMessageId) {
            return false;
          }
          if (existingClientIds.has(message.clientMessageId)) {
            return false;
          }
          const content = typeof message.content === 'string' ? message.content.trim() : '';
          const signature = `${message.role}:${content}`;
          return !existingSignatures.has(signature);
        });

        if (preservedMessages.length === 0) {
          return {
            conversations: {
              ...state.conversations,
              [sessionId]: conversation,
            },
          };
        }

        const mergedMessages = [...nextMessages, ...preservedMessages].sort(
          (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );

        return {
          conversations: {
            ...state.conversations,
            [sessionId]: {
              ...conversation,
              messages: mergedMessages,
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

        // If last message is from assistant, update it; otherwise append new assistant message.
        // Preserve the original timestamp so streaming updates don't reorder the timeline.
        if (lastIdx >= 0 && messages[lastIdx].role === 'assistant') {
          const existingTimestamp = messages[lastIdx].timestamp;
          messages[lastIdx] = {
            ...messages[lastIdx],
            content,
            timestamp: existingTimestamp ?? new Date(),
          };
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
