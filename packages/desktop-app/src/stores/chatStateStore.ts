import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { AgentId, Chat, Message } from '../components/types';
import { getApiUrl } from '../config/api';
import api from '../services/api';

// Default user ID for now - in a real app this would come from authentication
const DEFAULT_USER_ID = 'default-user';

// Helper function to save chat to backend
const saveChatToBackend = async (chat: Chat) => {
  try {
    // Try IPC first
    if (window.electronAPI && 'updateChat' in window.electronAPI) {
      try {
        await (window.electronAPI as any).updateChat(DEFAULT_USER_ID, chat.id, chat);
        return;
      } catch (ipcError) {
        // If IPC updateChat fails with 404, try creating the chat
        if (ipcError.message?.includes('404')) {
          try {
            await (window.electronAPI as any).createChat(
              DEFAULT_USER_ID,
              chat.title,
              chat.messages[0]?.content
            );
            return;
          } catch (createError) {
            console.warn('Failed to create missing chat on backend via IPC:', createError);
          }
        }
        // If IPC fails for other reasons, fall through to HTTP
        throw ipcError;
      }
    }

    // Fallback to direct HTTP call
    const response = await fetch(getApiUrl(`/chats/${chat.id}`), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(chat),
    });

    if (!response.ok && response.status === 404) {
      // Try creating the chat via HTTP
      await fetch(getApiUrl(`/chats`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: chat.title,
          initialMessage: chat.messages[0]?.content,
        }),
      });
    }
  } catch (error) {
    // Silently fail - don't spam console with backend sync errors
  }
};

export type View = 'home' | 'agents' | 'tools' | 'browser' | 'terminal' | 'virtual-machine' | 'chat' | 'settings';

// Allowed fields for updateChat - only basic chat metadata
interface ChatUpdateData {
  title?: string;
  agentId?: string;
  updatedAt?: Date;
  isBrowserActive?: boolean;
  browserViewId?: string;
  isStreaming?: boolean; // Temporary - should move to messageStore
  contextVariables?: Record<string, string>;
}

interface ChatState {
  // Basic state
  chats: Chat[];
  currentChatId: string | null;
  currentView: View;
  isStreamingChats: boolean;
  chatStreamEventSource: EventSource | null;
  showHiddenMessages: boolean;

  // Essential actions only
  createChat: (initialMessage?: string, agentId?: string) => Promise<string>;
  setActiveChat: (chatId: string | null, view?: View) => void; // Combines setCurrentChat + setCurrentView
  setShowHiddenMessages: (show: boolean) => void;
  updateChat: (chatId: string, updates: ChatUpdateData) => void;
  updateContext: (
    chatId: string,
    contextVariables?: Record<string, string>,
    contextVectorSets?: Record<string, any>
  ) => void;
  createVariable: (chatId: string, value: string) => string; // Create or reuse variable
  deleteChat: (chatId: string) => Promise<void>;
  getChat: (chatId: string) => Chat | undefined;
  listChats: () => Promise<void>;
  startChatStream: () => void;
  stopChatStream: () => void;
  addMessageToChat: (chatId: string, message: Message) => Promise<void>;
  syncMessageToBackend: (chatId: string, messageIndex: number, message: Message) => Promise<void>;
  updateMessageInChat: (
    chatId: string,
    messageIndex: number,
    updates: Partial<Message>
  ) => Promise<void>;
  removeLastMessage: (chatId: string) => Promise<void>;
  clearChats: () => Promise<void>;
}

// Helper function to generate chat title
const generateChatTitle = (firstMessage: string) => {
  const words = firstMessage.split(' ').slice(0, 5);
  return words.join(' ') + (firstMessage.split(' ').length > 5 ? '...' : '');
};

export const useChatStateStore = create<ChatState>()(
  persist(
    (set, get) => ({
      // State
      chats: [],
      currentChatId: null,
      currentView: 'home',
      isStreamingChats: false,
      chatStreamEventSource: null,
      showHiddenMessages: false,

      // Essential actions only
      createChat: async (initialMessage?: string, agentId?: string) => {
        try {
          // Use unified API service
          const title = initialMessage ? generateChatTitle(initialMessage) : undefined;
          const result = await api.createChat(DEFAULT_USER_ID, title, initialMessage, agentId);

          if (result?.chat) {
            const newChat: Chat = {
              id: result.chat.id,
              title: result.chat.title,
              messages: result.chat.messages || [],
              createdAt: new Date(result.chat.createdAt),
              updatedAt: new Date(result.chat.updatedAt),
              userId: result.chat.userId || 'default-user',
              agentId,
            };

            set(state => {
              // Check if chat already exists to avoid duplicates
              const exists = state.chats.some(chat => chat.id === newChat.id);
              if (exists) {
                // Just update the current chat selection if it already exists
                return {
                  currentChatId: newChat.id,
                  currentView: 'chat' as const,
                };
              }

              return {
                chats: [newChat, ...state.chats],
                currentChatId: newChat.id,
                currentView: 'chat' as const,
              };
            });

            return newChat.id;
          }
        } catch (error) {
          console.error('Failed to create chat via API:', error);
        }

        // Fallback to local creation if backend fails
        const chatId = `chat_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const title = initialMessage ? generateChatTitle(initialMessage) : 'New Chat';

        const newChat: Chat = {
          id: chatId,
          title,
          messages: initialMessage
            ? [
                {
                  from: { name: 'User', id: 'user' as const },
                  to: { name: 'Assistant', id: agentId as AgentId },
                  content: initialMessage,
                  role: 'user',
                  chatId: chatId,
                },
              ]
            : [],
          createdAt: new Date(),
          updatedAt: new Date(),
          userId: 'default-user',
          agentId,
        };

        set(state => {
          // Check if chat already exists to avoid duplicates (fallback scenario)
          const exists = state.chats.some(chat => chat.id === newChat.id);
          if (exists) {
            return {
              currentChatId: chatId,
              currentView: 'chat' as const,
            };
          }

          return {
            chats: [newChat, ...state.chats],
            currentChatId: chatId,
            currentView: 'chat' as const,
          };
        });

        // If there's an initial message, trigger AI response (fallback path)
        if (initialMessage) {
          console.log(
            `🚀 [CREATE-CHAT-FALLBACK] Triggering AI response for initial message in chat ${chatId}`
          );
          setTimeout(async () => {
            try {
              const messageStore = await import('./messageStore');
              // Skip if a stream already started (e.g., ChatPage auto-trigger)
              if (messageStore.useMessageStore.getState().isStreaming(chatId)) {
                return;
              }

              // Skip if an assistant message already exists after the user message
              const current = get().getChat(chatId);
              const last = current?.messages[current?.messages.length - 1];
              if (last && last.from?.id !== 'user') {
                return;
              }
              await messageStore.useMessageStore.getState().sendMessage({
                chatId: chatId,
                content: initialMessage,
                from: { name: 'User', id: 'user' },
                to: { name: 'Assistant', id: agentId || 'executive-assistant-default' },
                type: 'task',
                isHiddenFromUser: false,
              });
            } catch (error) {
              console.error(
                `❌ [CREATE-CHAT-FALLBACK] Failed to trigger AI response for chat ${chatId}:`,
                error
              );
            }
          }, 100); // Small delay to ensure chat is fully created
        }

        return chatId;
      },

      setActiveChat: (chatId: string | null, view?: View) => {
        set({
          currentChatId: chatId,
          currentView: view || (chatId ? 'chat' : 'home'),
        });
      },

      setShowHiddenMessages: (show: boolean) => {
        set({ showHiddenMessages: show });
      },

      updateChat: (chatId: string, updates: ChatUpdateData) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = {
            ...state.chats[chatIndex],
            ...updates,
            updatedAt: updates.updatedAt || new Date(),
          };
          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat;

          // Save to backend asynchronously
          saveChatToBackend(updatedChat);

          return { chats: newChats };
        });
      },

      updateContext: (
        chatId: string,
        contextVariables?: Record<string, string>,
        contextVectorSets?: Record<string, any>
      ) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = {
            ...state.chats[chatIndex],
            contextVariables: contextVariables || state.chats[chatIndex].contextVariables || {},
            contextVectorSets: contextVectorSets || state.chats[chatIndex].contextVectorSets || {},
            updatedAt: new Date(),
          };
          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat;

          console.log('🔄 [updateContext] Updated chat context:', {
            chatId,
            variableCount: Object.keys(updatedChat.contextVariables).length,
            vectorSetCount: Object.keys(updatedChat.contextVectorSets).length,
            variableNames: Object.keys(updatedChat.contextVariables),
          });

          // Save to backend asynchronously
          saveChatToBackend(updatedChat);

          return { chats: newChats };
        });
      },

      createVariable: (chatId: string, value: string) => {
        const state = get();
        const chat = state.chats.find(chat => chat.id === chatId);
        if (!chat) return `VAR_1`;

        const contextVariables = chat.contextVariables || {};

        // Check if this value already exists
        for (const [varName, existingValue] of Object.entries(contextVariables)) {
          if (existingValue === value) {
            return varName;
          }
        }

        // Create new variable with next counter
        const nextCounter = Object.keys(contextVariables).length + 1;
        const varName = `VAR_${nextCounter}`;

        // Update the chat with the new variable
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = {
            ...state.chats[chatIndex],
            contextVariables: {
              ...contextVariables,
              [varName]: value,
            },
            updatedAt: new Date(),
          };
          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat;

          // Save to backend asynchronously
          saveChatToBackend(updatedChat);

          return { chats: newChats };
        });

        return varName;
      },

      deleteChat: async (chatId: string) => {
        // Stop any active stream for this chat before deleting
        const { useMessageStore } = await import('./messageStore');
        const messageStore = useMessageStore.getState();
        if (messageStore.isStreaming(chatId)) {
          console.log(`🛑 [DELETE CHAT] Stopping active stream for chat ${chatId}`);
          messageStore.stopStream(chatId);
        }

        try {
          // Call backend API to delete the chat
          if (window.electronAPI && 'deleteChat' in window.electronAPI) {
            await (window.electronAPI as any).deleteChat(DEFAULT_USER_ID, chatId);
          }

          // Update local state after successful backend deletion
          set(state => {
            const wasCurrentChat = state.currentChatId === chatId;
            return {
              chats: state.chats.filter(chat => chat.id !== chatId),
              currentChatId: wasCurrentChat ? null : state.currentChatId,
              currentView: wasCurrentChat ? 'home' : state.currentView,
            };
          });
        } catch (error) {
          // Check if it's a 404 error (chat already deleted)
          const is404Error = error instanceof Error && error.message.includes('404');

          if (is404Error) {
            // Chat was already deleted, this is expected - no need to log as error
            console.log(`Chat ${chatId} was already deleted from backend`);
          } else {
            // Log actual errors (network issues, server errors, etc.)
            console.error('Failed to delete chat from backend:', error);
          }

          // Still remove from local state even if backend deletion fails
          set(state => {
            const wasCurrentChat = state.currentChatId === chatId;
            return {
              chats: state.chats.filter(chat => chat.id !== chatId),
              currentChatId: wasCurrentChat ? null : state.currentChatId,
              currentView: wasCurrentChat ? 'home' : state.currentView,
            };
          });
        }
      },

      getChat: (chatId: string) => {
        return get().chats.find(chat => chat.id === chatId);
      },

      listChats: async () => {
        try {
          // Try IPC first
          if (window.electronAPI && 'getChats' in window.electronAPI) {
            const result = await (window.electronAPI as any).getChats(DEFAULT_USER_ID);
            if (result?.chats) {
              const chats = result.chats
                .map((chat: any) => ({
                  ...chat,
                  createdAt: new Date(chat.createdAt),
                  updatedAt: new Date(chat.updatedAt),
                }))
                .sort((a: any, b: any) => b.createdAt.getTime() - a.createdAt.getTime());
              set({ chats });
              return;
            }
          }

          // Fallback to direct HTTP call
          const response = await fetch(getApiUrl('/chats'));
          if (response.ok) {
            const result = await response.json();
            if (result?.chats) {
              const chats = result.chats
                .map((chat: any) => ({
                  ...chat,
                  createdAt: new Date(chat.createdAt),
                  updatedAt: new Date(chat.updatedAt),
                }))
                .sort((a: any, b: any) => b.createdAt.getTime() - a.createdAt.getTime());
              set({ chats });
            }
          }
        } catch (error) {
          console.error('Failed to load chats from backend:', error);
        }
      },

      startChatStream: () => {
        const state = get();
        if (state.isStreamingChats || state.chatStreamEventSource) {
          return; // Already streaming
        }

        try {
          const streamUrl = getApiUrl('/chats/stream');
          const eventSource = new EventSource(streamUrl);

          eventSource.onmessage = event => {
            try {
              const eventData = JSON.parse(event.data);

              if (eventData.type === 'chats') {
                // Initial chat list
                const chats = eventData.chats
                  .map((chat: any) => ({
                    ...chat,
                    createdAt: new Date(chat.createdAt),
                    updatedAt: new Date(chat.updatedAt),
                  }))
                  .sort((a: any, b: any) => b.createdAt.getTime() - a.createdAt.getTime());
                set({ chats });
                console.log(`🔄 [CHAT STREAM] Received initial chat list: ${chats.length} chats`);
              } else if (
                eventData.type === 'chat_created' ||
                eventData.type === 'delegated_chat_created'
              ) {
                // New chat created
                const payload = eventData.data;
                const rawChat =
                  eventData.type === 'delegated_chat_created' && payload?.delegatedChat
                    ? payload.delegatedChat
                    : payload;
                const newChat = {
                  ...rawChat,
                  createdAt: new Date(rawChat.createdAt),
                  updatedAt: new Date(rawChat.updatedAt),
                };

                set(state => {
                  // Check if chat already exists to avoid duplicates
                  const exists = state.chats.some(chat => chat.id === newChat.id);
                  if (exists) return state;

                  const newChats = [newChat, ...state.chats].sort(
                    (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
                  );

                  console.log(`🔄 [CHAT STREAM] Added new ${eventData.type}: ${newChat.title}`);
                  return { chats: newChats };
                });

                // Auto-start delegated chat processing when created
                if (eventData.type === 'delegated_chat_created') {
                  // Defer import to avoid circular deps without using top-level await here
                  (async () => {
                    try {
                      const messageStore = await import('./messageStore');
                      const { triggerAIResponse, isStreaming } =
                        messageStore.useMessageStore.getState();
                      if (!isStreaming(newChat.id)) {
                        console.log(`🚀 [CHAT STREAM] Auto-starting delegated chat: ${newChat.id}`);
                        triggerAIResponse(newChat.id).catch(err =>
                          console.warn('Failed to auto-start delegated chat processing:', err)
                        );
                      }
                    } catch (e) {
                      console.warn('Delegated chat auto-start failed:', e);
                    }
                  })();
                }
              } else if (eventData.type === 'chat_updated') {
                // Chat updated
                const updatedChat = {
                  ...eventData.data,
                  createdAt: new Date(eventData.data.createdAt),
                  updatedAt: new Date(eventData.data.updatedAt),
                };

                set(state => {
                  const chatIndex = state.chats.findIndex(chat => chat.id === updatedChat.id);
                  if (chatIndex === -1) return state;

                  const newChats = [...state.chats];
                  newChats[chatIndex] = updatedChat;

                  return { chats: newChats };
                });
              } else if (eventData.type === 'message_added') {
                // New message added to a chat
                const { chatId, message } = eventData.data;
                set(state => {
                  const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
                  if (chatIndex === -1) return state; // Chat not found

                  const targetChat = state.chats[chatIndex];
                  const messageWithTimestamp = {
                    ...message,
                    createdAt: message.createdAt ? new Date(message.createdAt) : new Date(),
                    updatedAt: message.updatedAt ? new Date(message.updatedAt) : new Date(),
                  };

                  // Check if message already exists to avoid duplicates
                  const messageExists = targetChat.messages.some(
                    m =>
                      m.id === message.id ||
                      (m.content === message.content &&
                        m.from?.id === message.from?.id &&
                        m.type === message.type)
                  );

                  if (messageExists) return state;

                  const newChats = [...state.chats];
                  newChats[chatIndex] = {
                    ...targetChat,
                    messages: [...targetChat.messages, messageWithTimestamp],
                    updatedAt: new Date(),
                  };

                  console.log(
                    `🔄 [CHAT STREAM] Added message to chat ${chatId}: ${message.type} from ${message.from?.name}`
                  );
                  return { chats: newChats };
                });
              } else if (eventData.type === 'chat_deleted') {
                // Chat deleted
                const { chatId } = eventData.data;
                set(state => ({
                  chats: state.chats.filter(chat => chat.id !== chatId),
                  currentChatId: state.currentChatId === chatId ? null : state.currentChatId,
                  currentView: state.currentChatId === chatId ? 'home' : state.currentView,
                }));

                console.log(`🔄 [CHAT STREAM] Deleted chat: ${chatId}`);
              }
            } catch (error) {
              console.error('Error parsing chat stream event:', error);
            }
          };

          eventSource.onerror = error => {
            console.error('Chat stream error:', error);
            set({ isStreamingChats: false, chatStreamEventSource: null });
            // Retry connection after 5 seconds
            setTimeout(() => {
              if (!get().isStreamingChats) {
                get().startChatStream();
              }
            }, 5000);
          };

          set({ isStreamingChats: true, chatStreamEventSource: eventSource });
          console.log('🔄 [CHAT STREAM] Started streaming chat updates');
        } catch (error) {
          console.error('Failed to start chat stream:', error);
        }
      },

      stopChatStream: () => {
        const state = get();
        if (state.chatStreamEventSource) {
          state.chatStreamEventSource.close();
        }
        set({ isStreamingChats: false, chatStreamEventSource: null });
        console.log('🔄 [CHAT STREAM] Stopped streaming chat updates');
      },

      addMessageToChat: async (chatId: string, message: Message) => {
        try {
          // Save message to backend - try IPC first, fallback to HTTP
          if (window.electronAPI && 'addMessage' in window.electronAPI) {
            await (window.electronAPI as any).addMessage(DEFAULT_USER_ID, chatId, message);
          } else {
            // Fallback to direct HTTP call for web browsers
            const response = await fetch(getApiUrl(`/chats/${chatId}/messages`), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(message),
            });

            if (!response.ok) {
              throw new Error(`HTTP error! status: ${response.status}`);
            }
          }
        } catch (error) {
          console.error('Failed to save message to backend:', error);
        }

        // Update local state using direct state manipulation
        const chatState = get();
        const chatIndex = chatState.chats.findIndex(chat => chat.id === chatId);
        if (chatIndex !== -1) {
          const updatedChat = {
            ...chatState.chats[chatIndex],
            messages: [...chatState.chats[chatIndex].messages, message],
            updatedAt: new Date(),
          };
          const newChats = [...chatState.chats];
          newChats[chatIndex] = updatedChat;
          set({ chats: newChats });
        }
      },

      syncMessageToBackend: async (chatId: string, messageIndex: number, message: Message) => {
        try {
          // Sync message updates to backend - try IPC first, fallback to HTTP
          if (window.electronAPI && 'updateMessage' in window.electronAPI) {
            await (window.electronAPI as any).updateMessage(
              DEFAULT_USER_ID,
              chatId,
              messageIndex,
              message
            );
          } else {
            // Fallback to direct HTTP call for web browsers
            const response = await fetch(getApiUrl(`/chats/${chatId}/messages/${messageIndex}`), {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(message),
            });

            if (!response.ok) {
              throw new Error(`HTTP error! status: ${response.status}`);
            }
          }
        } catch (error) {
          console.error('Failed to sync message to backend:', error);
        }
      },

      updateMessageInChat: async (
        chatId: string,
        messageIndex: number,
        updates: Partial<Message>
      ) => {
        // Get current message to merge updates
        const chatState = get();
        const chat = chatState.chats.find(c => c.id === chatId);
        if (!chat || messageIndex >= chat.messages.length) {
          console.error('Chat or message not found for update:', { chatId, messageIndex });
          return;
        }

        const currentMessage = chat.messages[messageIndex];
        const updatedMessage: Message = { ...currentMessage, ...updates };

        try {
          // First, sync to backend - try IPC first, fallback to HTTP
          if (window.electronAPI && 'updateMessage' in window.electronAPI) {
            await (window.electronAPI as any).updateMessage(
              DEFAULT_USER_ID,
              chatId,
              messageIndex,
              updatedMessage
            );
          } else {
            // Fallback to direct HTTP call for web browsers
            const response = await fetch(getApiUrl(`/chats/${chatId}/messages/${messageIndex}`), {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(updatedMessage),
            });

            if (!response.ok) {
              throw new Error(`HTTP error! status: ${response.status}`);
            }
          }

          // Only update local state after successful backend sync
          const updatedChat = {
            ...chat,
            messages: chat.messages.map((msg, idx) =>
              idx === messageIndex ? updatedMessage : msg
            ),
            updatedAt: new Date(),
          };

          const newChats = chatState.chats.map(c => (c.id === chatId ? updatedChat : c));

          set({ chats: newChats });

          console.log('✅ Message updated and synced to backend:', {
            chatId,
            messageIndex,
            updates: Object.keys(updates),
          });
        } catch (error) {
          console.warn(
            '⚠️ Failed to update message in backend, applying local update anyway:',
            error
          );
          // Apply local update to keep UI responsive even if backend rejected (e.g., ephemeral delegated chats)
          const locallyUpdatedChat = {
            ...chat,
            messages: chat.messages.map((msg, idx) =>
              idx === messageIndex ? updatedMessage : msg
            ),
            updatedAt: new Date(),
          };
          const newChats = chatState.chats.map(c => (c.id === chatId ? locallyUpdatedChat : c));
          set({ chats: newChats });
        }
      },

      removeLastMessage: async (chatId: string) => {
        const chatState = get();
        const chat = chatState.chats.find(c => c.id === chatId);
        if (!chat || chat.messages.length === 0) {
          console.error('Chat not found or has no messages to remove:', chatId);
          return;
        }

        const lastMessageIndex = chat.messages.length - 1;
        try {
          // Remove from backend first
          if (window.electronAPI && 'removeMessage' in window.electronAPI) {
            await (window.electronAPI as any).removeMessage(
              DEFAULT_USER_ID,
              chatId,
              lastMessageIndex
            );
          } else {
            // Fallback to HTTP for web browsers (if backend supports it)
            const response = await fetch(
              getApiUrl(`/chats/${chatId}/messages/${lastMessageIndex}`),
              {
                method: 'DELETE',
              }
            );

            if (!response.ok) {
              throw new Error(`HTTP error! status: ${response.status}`);
            }
          }

          // Update local state after successful backend removal
          const updatedMessages = chat.messages.slice(0, -1); // Remove last message
          const updatedChat = {
            ...chat,
            messages: updatedMessages,
            updatedAt: new Date(),
          };

          set({
            chats: chatState.chats.map(c => (c.id === chatId ? updatedChat : c)),
          });

          console.log(`✅ [REMOVE-MESSAGE] Removed last message from chat ${chatId}`);
        } catch (error) {
          console.error('Failed to remove message from backend:', error);
          // For retry scenarios, we still want to remove locally to trigger retry
          const updatedMessages = chat.messages.slice(0, -1);
          const updatedChat = {
            ...chat,
            messages: updatedMessages,
            updatedAt: new Date(),
          };

          set({
            chats: chatState.chats.map(c => (c.id === chatId ? updatedChat : c)),
          });

          console.log(`⚠️ [REMOVE-MESSAGE] Removed message locally despite backend error`);
        }
      },

      clearChats: async () => {
        try {
          // Clear chats on backend
          if (window.electronAPI && 'clearChats' in window.electronAPI) {
            await (window.electronAPI as any).clearChats(DEFAULT_USER_ID);
          }
        } catch (error) {
          console.error('Failed to clear chats from backend:', error);
        }

        // Clear local state regardless of backend success/failure
        set({ chats: [], currentChatId: null, currentView: 'home' });
      },
    }),
    {
      name: 'chat-state-storage',
      partialize: state => ({
        chats: state.chats,
        currentChatId: state.currentChatId,
        currentView: state.currentView,
        showHiddenMessages: state.showHiddenMessages,
        // Don't persist streaming state
      }),
      onRehydrateStorage: () => state => {
        if (state) {
          // Convert string dates back to Date objects after rehydration
          state.chats = state.chats.map(chat => ({
            ...chat,
            createdAt: new Date(chat.createdAt),
            updatedAt: new Date(chat.updatedAt),
          }));
        }
      },
    }
  )
);
