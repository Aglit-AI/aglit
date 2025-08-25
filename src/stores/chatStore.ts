import { create } from 'zustand';
import { Message, Chat, Provider } from '../components/types';

interface ChatState {
  // State
  chats: Chat[];
  currentChatId: string | null;
  currentView: 'home' | 'chat-list' | 'chat';
  provider: Provider;
  agent: string;
  
  // Actions
  createChat: (initialMessage?: string) => string;
  sendMessage: (content: string, chatId?: string) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
  setCurrentChat: (chatId: string | null) => void;
  setCurrentView: (view: 'home' | 'chat-list' | 'chat') => void;
  setProvider: (provider: Provider) => void;
  setAgent: (agent: string) => void;
  selectChat: (chatId: string) => void;
  deleteChat: (chatId: string) => void;
  clearChats: () => void;
}

// Helper function to generate chat title
const generateChatTitle = (firstMessage: string) => {
  const words = firstMessage.split(' ').slice(0, 5);
  return words.join(' ') + (firstMessage.split(' ').length > 5 ? '...' : '');
};

export const useChatStore = create<ChatState>((set, get) => ({
  // Initial state
  chats: [],
  currentChatId: null,
  currentView: 'home',
  provider: 'openai',
  agent: 'Executive Assistant',

  // Actions
  createChat: (initialMessage?: string) => {
    const newChat: Chat = {
      id: Date.now().toString(),
      title: initialMessage ? generateChatTitle(initialMessage) : 'New Chat',
      messages: initialMessage ? [{ role: "user", content: initialMessage }] : [],
      createdAt: new Date(),
      updatedAt: new Date()
    };

    set(state => ({
      chats: [newChat, ...state.chats],
      currentChatId: newChat.id,
      currentView: 'chat'
    }));

    // If there's an initial message, send it immediately
    if (initialMessage) {
      // Use setTimeout to ensure state is updated before sending
      setTimeout(() => {
        get().sendMessage(initialMessage, newChat.id);
      }, 0);
    }

    return newChat.id;
  },

  sendMessage: async (content: string, chatId?: string) => {
    const { currentChatId, chats, provider } = get();
    const targetChatId = chatId || currentChatId;
    
    if (!targetChatId) {
      console.error('No target chat ID provided');
      return;
    }

    const newMessage: Message = { role: "user", content };
    
    // Check if the message is already in the chat
    const currentChat = chats.find(chat => chat.id === targetChatId);
    if (!currentChat) return;
    
    const messageAlreadyExists = currentChat.messages.some(m => m.role === 'user' && m.content === content);
    
    if (!messageAlreadyExists) {
      // Update chat with new message
      set(state => ({
        chats: state.chats.map(chat => {
          if (chat.id === targetChatId) {
            const updatedMessages = [...chat.messages, newMessage];
            return {
              ...chat,
              title: chat.messages.length === 0 ? generateChatTitle(content) : chat.title,
              messages: updatedMessages,
              updatedAt: new Date()
            };
          }
          return chat;
        })
      }));
    }

    // Add empty assistant message for streaming
    const assistantMessage: Message = { role: "assistant", content: "" };
    set(state => ({
      chats: state.chats.map(chat => {
        if (chat.id === targetChatId) {
          return {
            ...chat,
            messages: [...chat.messages, assistantMessage],
            updatedAt: new Date()
          };
        }
        return chat;
      })
    }));

    try {
      const updatedChats = get().chats;
      const currentChat = updatedChats.find(chat => chat.id === targetChatId);
      if (!currentChat) return;

      // Get all messages including the new one (if it wasn't already added)
      const allMessages = messageAlreadyExists ? currentChat.messages : [...currentChat.messages, newMessage];
      
      // Remove any existing listeners first
      window.electronAPI.removeChatStreamListener();
      
      // Set up streaming listener
      const streamHandler = (data: { text: string, done: boolean }) => {
        if (data.done) {
          window.electronAPI.removeChatStreamListener();
          return;
        }
        
        // Update the last assistant message with streaming content
        set(state => ({
          chats: state.chats.map(chat => {
            if (chat.id === targetChatId) {
              const updatedMessages = [...chat.messages];
              const lastMessage = updatedMessages[updatedMessages.length - 1];
              if (lastMessage && lastMessage.role === 'assistant') {
                updatedMessages[updatedMessages.length - 1] = {
                  ...lastMessage,
                  content: lastMessage.content + data.text
                };
              }
              return {
                ...chat,
                messages: updatedMessages,
                updatedAt: new Date()
              };
            }
            return chat;
          })
        }));
      };
      
      window.electronAPI.onChatStream(streamHandler);

      // Make the API call
      await window.electronAPI.chat({
        provider,
        messages: allMessages.map(m => ({ role: m.role, content: m.content })),
      });
    } catch (err: unknown) {
      window.electronAPI.removeChatStreamListener();
      const errorMessage: Message = { 
        role: "assistant", 
        content: "⚠️ " + (err instanceof Error ? err.message : "Request failed") 
      };
      
      set(state => ({
        chats: state.chats.map(chat => {
          if (chat.id === targetChatId) {
            const messages = chat.messages.filter(m => m.role === 'user' || (m.role === 'assistant' && m.content !== ''));
            return {
              ...chat,
              messages: [...messages, errorMessage],
              updatedAt: new Date()
            };
          }
          return chat;
        })
      }));
    }
  },

  updateMessageContent: (chatId: string, messageIndex: number, content: string) => {
    set(state => ({
      chats: state.chats.map(chat => {
        if (chat.id === chatId) {
          const updatedMessages = [...chat.messages];
          if (updatedMessages[messageIndex]) {
            updatedMessages[messageIndex] = {
              ...updatedMessages[messageIndex],
              content
            };
          }
          return {
            ...chat,
            messages: updatedMessages,
            updatedAt: new Date()
          };
        }
        return chat;
      })
    }));
  },

  setCurrentChat: (chatId: string | null) => {
    set({ currentChatId: chatId });
  },

  setCurrentView: (view: 'home' | 'chat-list' | 'chat') => {
    set({ currentView: view });
  },

  setProvider: (provider: Provider) => {
    set({ provider });
  },

  setAgent: (agent: string) => {
    set({ agent });
  },

  selectChat: (chatId: string) => {
    set({ currentChatId: chatId, currentView: 'chat' });
  },

  deleteChat: (chatId: string) => {
    set(state => ({
      chats: state.chats.filter(chat => chat.id !== chatId),
      currentChatId: state.currentChatId === chatId ? null : state.currentChatId,
      currentView: state.currentChatId === chatId ? 'chat-list' : state.currentView
    }));
  },

  clearChats: () => {
    set({ chats: [], currentChatId: null, currentView: 'home' });
  }
}));
