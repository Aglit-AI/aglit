import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Message, Chat, Provider } from '../components/types';

export type View = 'home' | 'agents' | 'chat';

interface ChatState {
  // Basic state
  chats: Chat[];
  currentChatId: string | null;
  currentView: View;
  provider: Provider;
  selectedModel: string;
  
  // Actions
  createChat: (initialMessage?: string) => string;
  setCurrentChat: (chatId: string | null) => void;
  setCurrentView: (view: View) => void;
  setProvider: (provider: Provider) => void;
  setSelectedModel: (model: string) => void;
  selectChat: (chatId: string) => void;
  updateChat: (chatId: string, updates: Partial<Chat>) => void;
  deleteChat: (chatId: string) => void;
  clearChats: () => void;
  initializeExampleChats: () => void;
  
  // Additional utility methods
  addMessageToChat: (chatId: string, message: Message) => void;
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
      createChat: (initialMessage?: string) => {
        const chatId = `chat_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const title = initialMessage ? generateChatTitle(initialMessage) : 'New Chat';
        
        const newChat: Chat = {
          id: chatId,
          title,
          messages: initialMessage ? [{ role: 'user', content: initialMessage }] : [],
          createdAt: new Date(),
          updatedAt: new Date()
        };
        
        set(state => ({
          chats: [newChat, ...state.chats],
          currentChatId: chatId
        }));
        
        return chatId;
      },
      
      setCurrentChat: (chatId: string | null) => {
        set({ currentChatId: chatId });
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
        set({ currentChatId: chatId });
      },
      
      updateChat: (chatId: string, updates: Partial<Chat>) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;
          
          const updatedChat = { ...state.chats[chatIndex], ...updates };
          const newChats = [...state.chats];
          newChats.splice(chatIndex, 1); // Remove from current position
          newChats.unshift(updatedChat); // Add to top
          
          return { chats: newChats };
        });
      },
      
      deleteChat: (chatId: string) => {
        set(state => ({
          chats: state.chats.filter(chat => chat.id !== chatId),
          currentChatId: state.currentChatId === chatId ? null : state.currentChatId
        }));
      },
      
      clearChats: () => {
        set({ chats: [], currentChatId: null });
      },
      
      initializeExampleChats: () => {
        const exampleChats: Chat[] = [
          {
            id: 'example-1',
            title: 'Welcome to Enterprise Desktop',
            messages: [
              { role: 'assistant', content: 'Hello! I\'m your AI assistant. I can help you with various tasks like sending emails, scheduling meetings, and managing your workspace. What would you like to do today?' }
            ],
            createdAt: new Date(),
            updatedAt: new Date()
          }
        ];
        
        set({ chats: exampleChats });
      },
      
      // Additional utility methods
      addMessageToChat: (chatId: string, message: Message) => {
        set(state => {
          const chatIndex = state.chats.findIndex(chat => chat.id === chatId);
          if (chatIndex === -1) return state;
          
          const updatedChat = {
            ...state.chats[chatIndex],
            messages: [...state.chats[chatIndex].messages, message],
            updatedAt: new Date()
          };
          
          const newChats = [...state.chats];
          newChats.splice(chatIndex, 1);
          newChats.unshift(updatedChat);
          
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
        return chats.filter(chat => 
          chat.title.toLowerCase().includes(lowerQuery) ||
          chat.messages.some(msg => msg.content.toLowerCase().includes(lowerQuery))
        );
      },
      
      getChatStats: () => {
        const { chats } = get();
        if (chats.length === 0) {
          return {
            totalChats: 0,
            totalMessages: 0,
            averageMessagesPerChat: 0,
            oldestChat: null,
            newestChat: null
          };
        }

        const totalMessages = chats.reduce((sum, chat) => sum + chat.messages.length, 0);
        const dates = chats.map(chat => chat.createdAt);
        
        return {
          totalChats: chats.length,
          totalMessages,
          averageMessagesPerChat: totalMessages / chats.length,
          oldestChat: new Date(Math.min(...dates.map(d => d.getTime()))),
          newestChat: new Date(Math.max(...dates.map(d => d.getTime())))
        };
      }
    }),
    {
      name: 'chat-state-storage',
      partialize: (state) => ({
        chats: state.chats,
        currentChatId: state.currentChatId,
        currentView: state.currentView,
        provider: state.provider,
        selectedModel: state.selectedModel
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          // Convert string dates back to Date objects after rehydration
          state.chats = state.chats.map(chat => ({
            ...chat,
            createdAt: new Date(chat.createdAt),
            updatedAt: new Date(chat.updatedAt)
          }));
        }
      }
    }
  )
);
