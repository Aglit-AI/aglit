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
      selectedModel: 'gemma3:4b-it-qat',
      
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
        set({ currentView: view });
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
