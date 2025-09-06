import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { AgentId, Chat, Message, Provider } from '../components/types';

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
    const response = await fetch(`http://localhost:8080/chats/${DEFAULT_USER_ID}/${chat.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(chat),
    });

    if (!response.ok && response.status === 404) {
      // Try creating the chat via HTTP
      await fetch(`http://localhost:8080/chats/${DEFAULT_USER_ID}`, {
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
    // console.warn('Failed to save chat to backend:', error);
  }
};

export type View = 'home' | 'agents' | 'tools' | 'chat' | 'settings';

interface ChatState {
  // Basic state
  chats: Chat[];
  currentChatId: string | null;
  currentView: View;
  provider: Provider;
  selectedModel: string;

  // Actions
  createChat: (initialMessage?: string, agentId?: string) => Promise<string>;
  setCurrentChat: (chatId: string | null) => void;
  setCurrentView: (view: View) => void;
  setProvider: (provider: Provider) => void;
  setSelectedModel: (model: string) => void;
  selectChat: (chatId: string) => void;
  updateChat: (chatId: string, updates: Partial<Chat>) => void;
  deleteChat: (chatId: string) => Promise<void>;
  clearChats: () => Promise<void>;
  initializeExampleChats: () => void;
  loadChatsFromBackend: () => Promise<void>;

  // Per-chat streaming actions
  startStreaming: (chatId: string) => void;
  stopStreaming: (chatId: string) => void;
  markChatWithNewMessage: (chatId: string, forceShow?: boolean, needsUserInput?: boolean) => void;
  clearNewMessages: (chatId: string) => void;

  // Additional utility methods
  addMessageToChat: (chatId: string, message: Message) => Promise<void>;
  getChatById: (chatId: string) => Chat | undefined;
  getCurrentChat: () => Chat | undefined;
  searchChats: (query: string) => Chat[];
  getChatStats: () => {
    totalChats: number;
    totalMessages: number;
    averageMessagesPerChat: number;
    oldestChat: Date | null;
    newestChat: Date | null;
  };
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
      provider: 'ollama',
      selectedModel: 'qwen2.5:7b-instruct',

      // Actions
      createChat: async (initialMessage?: string, agentId?: string) => {
        try {
          // Create chat on backend
          if (window.electronAPI && 'createChat' in window.electronAPI) {
            const result = await (window.electronAPI as any).createChat(
              DEFAULT_USER_ID,
              initialMessage ? generateChatTitle(initialMessage) : undefined,
              initialMessage
            );

            if (result?.chat) {
              const newChat: Chat = {
                id: result.chat.id,
                title: result.chat.title,
                messages: result.chat.messages || [],
                createdAt: new Date(result.chat.createdAt),
                updatedAt: new Date(result.chat.updatedAt),
                userId: result.chat.userId || 'default-user',
                agentId,
                isStreaming: false,
                hasNewMessages: false,
              };

              set(state => ({
                chats: [newChat, ...state.chats],
                currentChatId: newChat.id,
              }));

              // If there's an initial message, trigger the AI response
              if (initialMessage) {
                // Import and call sendMessage to trigger AI response
                const { useMessageStore } = await import('./messageStore');
                // Use microtask to ensure chat is fully set up
                await Promise.resolve();

                // Create default participants for the initial message
                const userParticipant = { name: 'User', id: 'user' as const };
                const agentParticipant = {
                  name: 'Assistant',
                  id: (newChat.agentId || 'executive-assistant-default') as AgentId,
                };

                useMessageStore.getState().sendMessage({
                  content: initialMessage,
                  chatId: newChat.id,
                  from: userParticipant,
                  to: agentParticipant,
                  type: 'task',
                });
              }

              return newChat.id;
            }
          }
        } catch (error) {
          console.error('Failed to create chat on backend:', error);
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
          isStreaming: false,
          hasNewMessages: false,
        };

        set(state => ({
          chats: [newChat, ...state.chats],
          currentChatId: chatId,
        }));

        // If there's an initial message, trigger the AI response
        if (initialMessage) {
          // Import and call sendMessage to trigger AI response
          const { useMessageStore } = await import('./messageStore');
          // Use microtask to ensure chat is fully set up
          await Promise.resolve();

          // Get the chat to find the agentId
          const currentChat = get().chats.find(c => c.id === chatId);
          const agentId = currentChat?.agentId || 'executive-assistant-default';

          // Create default participants for the initial message
          const userParticipant = { name: 'User', id: 'user' as const };
          const agentParticipant = { name: 'Assistant', id: agentId as AgentId };

          useMessageStore.getState().sendMessage({
            content: initialMessage,
            chatId: chatId,
            from: userParticipant,
            to: agentParticipant,
            type: 'task',
          });
        }

        return chatId;
      },

      setCurrentChat: (chatId: string | null) => {
        set(state => {
          // Clear new messages indicator when viewing a chat
          if (chatId) {
            const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
            if (chatIndex !== -1 && state.chats[chatIndex].hasNewMessages) {
              const updatedChat = {
                ...state.chats[chatIndex],
                hasNewMessages: false,
                needsUserInput: false,
              };

              const newChats = [...state.chats];
              newChats[chatIndex] = updatedChat;

              return { currentChatId: chatId, chats: newChats };
            }
          }

          return { currentChatId: chatId };
        });
      },

      setCurrentView: (view: View) => {
        // Clear current chat ID when navigating to home page
        if (view === 'home') {
          set({ currentView: view, currentChatId: null });
        } else {
          set({ currentView: view });
        }
      },

      setProvider: (provider: Provider) => {
        set({ provider });
      },

      setSelectedModel: (model: string) => {
        set({ selectedModel: model });
      },

      selectChat: (chatId: string) => {
        console.log('🔄 [CHAT-NAVIGATION] Selecting chat:', chatId);
        try {
          set(state => {
            // Validate chat exists
            const chatExists = state.chats.find(chat => chat.id === chatId);
            if (!chatExists) {
              console.error('🔄 [CHAT-NAVIGATION] ERROR: Chat not found:', chatId);
              return state; // Return unchanged state if chat doesn't exist
            }

            // Clear new messages indicator when selecting a chat
            const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
            if (chatIndex !== -1 && state.chats[chatIndex].hasNewMessages) {
              const updatedChat = {
                ...state.chats[chatIndex],
                hasNewMessages: false,
                needsUserInput: false,
              };

              const newChats = [...state.chats];
              newChats[chatIndex] = updatedChat;

              console.log('🔄 [CHAT-NAVIGATION] Chat selected with new messages cleared:', chatId);
              return { currentChatId: chatId, chats: newChats };
            }

            console.log('🔄 [CHAT-NAVIGATION] Chat selected:', chatId);
            return { currentChatId: chatId };
          });
        } catch (error) {
          console.error('🔄 [CHAT-NAVIGATION] CRASH in selectChat:', error);
          // Don't propagate the error to prevent app crash
        }
      },

      updateChat: (chatId: string, updates: Partial<Chat>) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = { ...state.chats[chatIndex], ...updates };
          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat; // Update in place to preserve creation order

          // Save to backend asynchronously
          saveChatToBackend(updatedChat);

          return { chats: newChats };
        });
      },

      deleteChat: async (chatId: string) => {
        try {
          // Call backend API to delete the chat
          if (window.electronAPI && 'deleteChat' in window.electronAPI) {
            await (window.electronAPI as any).deleteChat(DEFAULT_USER_ID, chatId);
            console.log('✅ Chat deleted from backend:', chatId);
          }

          // Update local state after successful backend deletion
          set(state => ({
            chats: state.chats.filter(chat => chat.id !== chatId),
            currentChatId: state.currentChatId === chatId ? null : state.currentChatId,
          }));
        } catch (error) {
          console.error('❌ Failed to delete chat from backend:', error);
          // Still remove from local state even if backend deletion fails
          // to avoid UI inconsistency, but log the error
          set(state => ({
            chats: state.chats.filter(chat => chat.id !== chatId),
            currentChatId: state.currentChatId === chatId ? null : state.currentChatId,
          }));
        }
      },

      clearChats: async () => {
        // Clear the state first
        set({ chats: [], currentChatId: null });

        // Clear any localStorage that might be caching chats
        try {
          // Clear all possible localStorage keys
          localStorage.removeItem('chats');
          localStorage.removeItem('currentChatId');
          localStorage.removeItem('chat-state-storage');
          // Clear any other potential chat-related keys
          Object.keys(localStorage).forEach(key => {
            if (key.includes('chat') || key.includes('Chat') || key.includes('conversation')) {
              localStorage.removeItem(key);
            }
          });
        } catch (error) {
          console.warn('Failed to clear localStorage:', error);
        }

        // Call backend to delete all chats
        try {
          const response = await fetch(`http://localhost:8080/chats/${DEFAULT_USER_ID}`, {
            method: 'DELETE',
            headers: {
              'Content-Type': 'application/json',
            },
          });

          if (!response.ok) {
            console.warn('Failed to delete chats from backend:', response.status);
          }
        } catch (error) {
          console.warn('Failed to call backend delete:', error);
        }
      },

      initializeExampleChats: () => {
        const exampleChats: Chat[] = [
          {
            id: 'example-1',
            title: 'Welcome to Nanoa',
            messages: [
              {
                chatId: 'example-1',
                from: { name: 'Assistant', id: 'executive-assistant-default' as AgentId },
                to: { name: 'User', id: 'user' as const },
                role: 'assistant',
                content:
                  "Hello! I'm your AI assistant. I can help you with various tasks like sending emails, scheduling meetings, and managing your workspace. What would you like to do today?",
              },
            ],
            createdAt: new Date(),
            updatedAt: new Date(),
            userId: 'default-user',
            isStreaming: false,
            hasNewMessages: false,
          },
        ];

        set({ chats: exampleChats });
      },

      // Load chats from backend
      loadChatsFromBackend: async () => {
        console.log('🔄 Loading chats from backend...');
        try {
          // Try IPC first
          if (window.electronAPI && 'getChats' in window.electronAPI) {
            const result = await (window.electronAPI as any).getChats(DEFAULT_USER_ID);
            console.log('🔄 Backend result:', result);
            if (result?.chats) {
              const chats = result.chats
                .map((chat: any) => ({
                  ...chat,
                  createdAt: new Date(chat.createdAt),
                  updatedAt: new Date(chat.updatedAt),
                  isStreaming: false,
                  hasNewMessages: false,
                }))
                .sort((a: any, b: any) => b.createdAt.getTime() - a.createdAt.getTime()); // Sort by creation time, newest first
              console.log('🔄 Setting chats in store:', chats.length);
              set({ chats });
              return;
            }
          }

          // Fallback to direct HTTP call
          console.log('🔄 IPC not available, trying direct HTTP call...');
          const response = await fetch('http://localhost:8080/chats/default-user');
          if (response.ok) {
            const result = await response.json();
            console.log('🔄 Direct HTTP result:', result);
            if (result?.chats) {
              const chats = result.chats
                .map((chat: any) => ({
                  ...chat,
                  createdAt: new Date(chat.createdAt),
                  updatedAt: new Date(chat.updatedAt),
                  isStreaming: false,
                  hasNewMessages: false,
                }))
                .sort((a: any, b: any) => b.createdAt.getTime() - a.createdAt.getTime()); // Sort by creation time, newest first
              console.log('🔄 Setting chats in store via HTTP:', chats.length);
              set({ chats });
            }
          } else {
            console.log('🔄 Direct HTTP call failed:', response.status);
          }
        } catch (error) {
          console.error('Failed to load chats from backend:', error);
        }
      },

      // Additional utility methods
      addMessageToChat: async (chatId: string, message: Message) => {
        try {
          // Save message to backend
          if (window.electronAPI && 'addMessage' in window.electronAPI) {
            await (window.electronAPI as any).addMessage(DEFAULT_USER_ID, chatId, message);
          }
        } catch (error) {
          console.error('Failed to save message to backend:', error);
        }

        // Update local state
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = {
            ...state.chats[chatIndex],
            messages: [...state.chats[chatIndex].messages, message],
            updatedAt: new Date(),
            // Clear needsUserInput flag when user responds
            ...(message.from?.id === 'user' &&
              !message.isHiddenFromUser && { needsUserInput: false }),
          };

          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat; // Update in place to preserve creation order

          return { chats: newChats };
        });
      },

      getChatById: (chatId: string) => {
        return get().chats.find(chat => chat.id === chatId);
      },

      getCurrentChat: () => {
        const { currentChatId, chats } = get();
        if (!currentChatId) return undefined;
        return chats.find(chat => chat.id === currentChatId);
      },

      searchChats: (query: string) => {
        const { chats } = get();
        const lowerQuery = query.toLowerCase();
        return chats.filter(
          chat =>
            chat.title.toLowerCase().includes(lowerQuery) ||
            chat.messages.some(msg => msg.content.toLowerCase().includes(lowerQuery))
        );
      },

      // Per-chat streaming actions
      startStreaming: (chatId: string) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = {
            ...state.chats[chatIndex],
            isStreaming: true,
          };

          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat;

          return { chats: newChats };
        });
      },

      stopStreaming: (chatId: string) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = {
            ...state.chats[chatIndex],
            isStreaming: false,
          };

          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat;

          return { chats: newChats };
        });
      },

      markChatWithNewMessage: (chatId: string, forceShow?: boolean, needsUserInput?: boolean) => {
        set(state => {
          // Only mark with new messages if it's not the current chat, unless forced
          if (state.currentChatId === chatId && !forceShow) {
            console.log('🟢 Skipping new message indicator for current chat:', chatId);
            return state;
          }

          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) {
            console.log('🟢 Chat not found for new message indicator:', chatId);
            return state;
          }

          const updatedChat = {
            ...state.chats[chatIndex],
            hasNewMessages: true,
            needsUserInput: needsUserInput,
          };

          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat;

          console.log(
            '🟢 Marked chat with new message:',
            chatId,
            'Chat:',
            updatedChat.title,
            'Forced:',
            !!forceShow,
            'Needs user input:',
            needsUserInput
          );
          return { chats: newChats };
        });
      },

      clearNewMessages: (chatId: string) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;

          const updatedChat = {
            ...state.chats[chatIndex],
            hasNewMessages: false,
            needsUserInput: false,
          };

          const newChats = [...state.chats];
          newChats[chatIndex] = updatedChat;

          return { chats: newChats };
        });
      },

      getChatStats: () => {
        const { chats } = get();
        if (chats.length === 0) {
          return {
            totalChats: 0,
            totalMessages: 0,
            averageMessagesPerChat: 0,
            oldestChat: null,
            newestChat: null,
          };
        }

        const totalMessages = chats.reduce((sum, chat) => sum + chat.messages.length, 0);
        const dates = chats.map(chat => chat.createdAt);

        return {
          totalChats: chats.length,
          totalMessages,
          averageMessagesPerChat: totalMessages / chats.length,
          oldestChat: new Date(Math.min(...dates.map(d => d.getTime()))),
          newestChat: new Date(Math.max(...dates.map(d => d.getTime()))),
        };
      },
    }),
    {
      name: 'chat-state-storage',
      partialize: state => ({
        chats: state.chats,
        currentChatId: state.currentChatId,
        currentView: state.currentView,
        provider: state.provider,
        selectedModel: state.selectedModel,
      }),
      onRehydrateStorage: () => state => {
        if (state) {
          // Convert string dates back to Date objects after rehydration
          state.chats = state.chats.map(chat => ({
            ...chat,
            createdAt: new Date(chat.createdAt),
            updatedAt: new Date(chat.updatedAt),
            isStreaming: false, // Always reset streaming state on rehydration
            hasNewMessages: chat.hasNewMessages || false, // Preserve new message indicators
          }));
        }
      },
    }
  )
);
