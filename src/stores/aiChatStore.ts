import { create } from 'zustand';
import { useChat } from '@ai-sdk/react';
import { aiAgentService, AgentSession, ToolCall } from '../services/aiAgentService';
import { mcpIntegrationService } from '../services/mcpIntegrationService';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  toolCalls?: ToolCall[];
  toolResults?: any[];
  error?: string;
}

export interface Chat {
  id: string;
  title: string;
  messages: ChatMessage[];
  sessionId: string;
  agentId?: string;
  createdAt: Date;
  updatedAt: Date;
}

interface AIChatStore {
  chats: Chat[];
  currentChatId: string | null;
  isLoading: boolean;
  error: string | null;

  // Chat management
  createChat: (title?: string, agentId?: string) => Promise<string>;
  deleteChat: (chatId: string) => void;
  setCurrentChat: (chatId: string) => void;
  
  // Message handling
  sendMessage: (message: string, chatId?: string) => Promise<void>;
  executeToolCall: (chatId: string, toolCall: ToolCall) => Promise<void>;
  
  // Session management
  getChat: (chatId: string) => Chat | undefined;
  getCurrentChat: () => Chat | undefined;
}

export const useAIChatStore = create<AIChatStore>((set, get) => ({
  chats: [],
  currentChatId: null,
  isLoading: false,
  error: null,

  createChat: async (title = 'New Chat', agentId?: string) => {
    try {
      set({ isLoading: true, error: null });
      
      const sessionId = await aiAgentService.createSession(agentId);
      const chatId = `chat_${Date.now()}`;
      
      const newChat: Chat = {
        id: chatId,
        title,
        messages: [],
        sessionId,
        agentId,
        createdAt: new Date(),
        updatedAt: new Date()
      };

      set(state => ({
        chats: [...state.chats, newChat],
        currentChatId: chatId,
        isLoading: false
      }));

      return chatId;
    } catch (error) {
      set({ 
        isLoading: false, 
        error: error instanceof Error ? error.message : 'Failed to create chat' 
      });
      throw error;
    }
  },

  deleteChat: (chatId: string) => {
    set(state => ({
      chats: state.chats.filter(chat => chat.id !== chatId),
      currentChatId: state.currentChatId === chatId ? null : state.currentChatId
    }));
  },

  setCurrentChat: (chatId: string) => {
    set({ currentChatId: chatId });
  },

  sendMessage: async (message: string, chatId?: string) => {
    const targetChatId = chatId || get().currentChatId;
    if (!targetChatId) {
      throw new Error('No chat selected');
    }

    const chat = get().chats.find(c => c.id === targetChatId);
    if (!chat) {
      throw new Error('Chat not found');
    }

    try {
      set({ isLoading: true, error: null });

      // Add user message
      const userMessage: ChatMessage = {
        id: `msg_${Date.now()}`,
        role: 'user',
        content: message,
        timestamp: new Date()
      };

      set(state => ({
        chats: state.chats.map(c => 
          c.id === targetChatId 
            ? { 
                ...c, 
                messages: [...c.messages, userMessage],
                updatedAt: new Date()
              }
            : c
        )
      }));

      // Send to AI agent
      const result = await aiAgentService.sendMessage(chat.sessionId, message, {
        agentId: chat.agentId
      });

      // Add assistant message
      const assistantMessage: ChatMessage = {
        id: `msg_${Date.now()}`,
        role: 'assistant',
        content: result.content,
        toolCalls: result.toolCalls,
        timestamp: new Date()
      };

      set(state => ({
        chats: state.chats.map(c => 
          c.id === targetChatId 
            ? { 
                ...c, 
                messages: [...c.messages, assistantMessage],
                updatedAt: new Date()
              }
            : c
        ),
        isLoading: false
      }));

      // Execute tool calls if any
      if (result.toolCalls && result.toolCalls.length > 0) {
        for (const toolCall of result.toolCalls) {
          await get().executeToolCall(targetChatId, toolCall);
        }
      }

    } catch (error) {
      const errorMessage: ChatMessage = {
        id: `msg_${Date.now()}`,
        role: 'assistant',
        content: 'Sorry, I encountered an error while processing your request.',
        error: error instanceof Error ? error.message : 'Unknown error',
        timestamp: new Date()
      };

      set(state => ({
        chats: state.chats.map(c => 
          c.id === targetChatId 
            ? { 
                ...c, 
                messages: [...c.messages, errorMessage],
                updatedAt: new Date()
              }
            : c
        ),
        isLoading: false,
        error: error instanceof Error ? error.message : 'Failed to send message'
      }));
    }
  },

  executeToolCall: async (chatId: string, toolCall: ToolCall) => {
    const chat = get().chats.find(c => c.id === chatId);
    if (!chat) return;

    try {
      // Update the assistant message to show tool execution
      set(state => ({
        chats: state.chats.map(c => 
          c.id === chatId 
            ? {
                ...c,
                messages: c.messages.map(msg => 
                  msg.toolCalls?.some(tc => tc.name === toolCall.name)
                    ? { ...msg, content: `${msg.content}\n\n🔄 Executing ${toolCall.name}...` }
                    : msg
                )
              }
            : c
        )
      }));

      // Execute the tool
      const result = await aiAgentService.executeToolCall(chat.sessionId, toolCall);

      // Update the message with the result
      set(state => ({
        chats: state.chats.map(c => 
          c.id === chatId 
            ? {
                ...c,
                messages: c.messages.map(msg => 
                  msg.toolCalls?.some(tc => tc.name === toolCall.name)
                    ? { 
                        ...msg, 
                        content: `${msg.content.replace(/\n\n🔄 Executing.*$/, '')}\n\n✅ ${toolCall.name} completed successfully.`,
                        toolResults: [...(msg.toolResults || []), { toolName: toolCall.name, result }]
                      }
                    : msg
                )
              }
            : c
        )
      }));

    } catch (error) {
      // Update the message with error
      set(state => ({
        chats: state.chats.map(c => 
          c.id === chatId 
            ? {
                ...c,
                messages: c.messages.map(msg => 
                  msg.toolCalls?.some(tc => tc.name === toolCall.name)
                    ? { 
                        ...msg, 
                        content: `${msg.content.replace(/\n\n🔄 Executing.*$/, '')}\n\n❌ ${toolCall.name} failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
                        error: error instanceof Error ? error.message : 'Tool execution failed'
                      }
                    : msg
                )
              }
            : c
        )
      }));
    }
  },

  getChat: (chatId: string) => {
    return get().chats.find(c => c.id === chatId);
  },

  getCurrentChat: () => {
    const { currentChatId, chats } = get();
    return currentChatId ? chats.find(c => c.id === currentChatId) : undefined;
  }
}));
