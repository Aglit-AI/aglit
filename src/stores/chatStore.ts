import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Message, Chat, Provider } from '../components/types';

export type View = 'home' | 'chat-list' | 'chat' | 'tools' | 'browser-automation' | 'agents' | 'tasks';

interface ChatState {
  // State
  chats: Chat[];
  currentChatId: string | null;
  currentView: View;
  provider: Provider;
  selectedModel: string;
  agent: string;
  
  // Actions
  createChat: (initialMessage?: string) => string;
  sendMessage: (content: string, chatId?: string) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
  setCurrentChat: (chatId: string | null) => void;
  setCurrentView: (view: View) => void;
  setProvider: (provider: Provider) => void;
  setSelectedModel: (model: string) => void;
  setAgent: (agent: string) => void;
  selectChat: (chatId: string) => void;
  deleteChat: (chatId: string) => void;
  clearChats: () => void;
  initializeExampleChats: () => void;
}

// Helper function to generate chat title
const generateChatTitle = (firstMessage: string) => {
  const words = firstMessage.split(' ').slice(0, 5);
  return words.join(' ') + (firstMessage.split(' ').length > 5 ? '...' : '');
};

// Example chats data
const createExampleChats = (): Chat[] => [
  {
    id: 'example-1',
    title: 'Help me find the logs associated with datadog id 7f3a9b2c-4d5e-6f7g-8h9i-0j1k2l3m4n5o',
    messages: [
      { role: 'user', content: 'Help me find the logs associated with datadog id 7f3a9b2c-4d5e-6f7g-8h9i-0j1k2l3m4n5o' },
      { role: 'assistant', content: 'I\'ll help you find the logs for that Datadog trace ID. Let me search through the logging systems to locate the relevant entries.' }
    ],
    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2 hours ago
    updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000)
  },
  {
    id: 'example-2',
    title: 'Help me generate charts for pager duty alerts in the past week',
    messages: [
      { role: 'user', content: 'Help me generate charts for pager duty alerts in the past week' },
      { role: 'assistant', content: 'I\'ll help you create charts for PagerDuty alerts from the last 7 days. Let me gather the alert data and create visualizations showing incident frequency, response times, and resolution patterns.' }
    ],
    createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000), // 1 day ago
    updatedAt: new Date(Date.now() - 24 * 60 * 60 * 1000)
  },
  {
    id: 'example-3',
    title: 'Analyze the performance impact of the latest deployment',
    messages: [
      { role: 'user', content: 'Analyze the performance impact of the latest deployment' },
      { role: 'assistant', content: 'I\'ll analyze the performance metrics before and after the latest deployment to identify any impact on response times, error rates, and system resources.' }
    ],
    createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000), // 3 days ago
    updatedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
  },
  {
    id: 'example-4',
    title: 'Investigate the spike in 5xx errors from 2 hours ago',
    messages: [
      { role: 'user', content: 'Investigate the spike in 5xx errors from 2 hours ago' },
      { role: 'assistant', content: 'I\'ll investigate the 5xx error spike that occurred 2 hours ago. Let me check the error logs, monitoring dashboards, and system metrics to identify the root cause.' }
    ],
    createdAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000), // 4 days ago
    updatedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)
  }
];

export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      // Initial state
      chats: createExampleChats(),
      currentChatId: null,
      currentView: 'home',
      provider: 'ollama', // Default to Ollama since no API key is available
      selectedModel: 'gemma3:270m', // Default model for Ollama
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
    const { currentChatId, chats, provider, selectedModel } = get();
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
        model: selectedModel,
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

  setCurrentView: (view: View) => {
    set({ currentView: view });
  },

  setProvider: (provider: Provider) => {
    set({ provider });
  },

  setSelectedModel: (model: string) => {
    set({ selectedModel: model });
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
  },

  initializeExampleChats: () => {
    set({ chats: createExampleChats() });
  }
    }),
    {
      name: 'chat-store',
      partialize: (state) => ({
        provider: state.provider,
        selectedModel: state.selectedModel,
        agent: state.agent
      })
    }
  )
);
