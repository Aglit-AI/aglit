import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Message, Chat, Provider } from '../components/types';
import { useChatStateStore, View } from './chatStateStore';
import { useMessageStore } from './messageStore';
import { useToolStore } from './toolStore';
import { useAgentStore } from './agentStore';

// Re-export types for backward compatibility
export type { View };

interface ChatStore {
  // State from chatStateStore
  chats: Chat[];
  currentChatId: string | null;
  currentView: View;
  provider: Provider;
  selectedModel: string;
  activeStreamId: string | null;
  
  // State from toolStore
  proposedActions: { [chatId: string]: any[] };
  sessionApprovals: { [tool: string]: boolean };
  executingActions: { [chatId: string]: any[] };
  
  // Actions from chatStateStore
  createChat: (initialMessage?: string) => string;
  setCurrentChat: (chatId: string | null) => void;
  setCurrentView: (view: View) => void;
  setProvider: (provider: Provider) => void;
  setSelectedModel: (model: string) => void;
  selectChat: (chatId: string) => void;
  deleteChat: (chatId: string) => void;
  clearChats: () => void;
  initializeExampleChats: () => void;
  
  // Actions from messageStore
  sendMessage: (content: string, chatId?: string) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
  cancelActiveStream: () => void;
  
  // Actions from toolStore
  executeToolsInMessage: (chatId: string, messageIndex: number, aiResponse: string) => Promise<void>;
  proposeActions: (chatId: string, actions: any[]) => void;
  approveAction: (chatId: string, actionId: string, approvalType: 'once' | 'session') => Promise<void>;
  rejectAction: (chatId: string, actionId: string, feedback?: string) => void;
  clearProposedActions: (chatId: string) => void;
  
  // Legacy actions for backward compatibility
  testToolDetection: (testResponse: string) => void;
}

export const useChatStore = create<ChatStore>()(
  persist(
    (set, get) => ({
      // State - combine from all stores by subscribing to them
      chats: useChatStateStore.getState().chats,
      currentChatId: useChatStateStore.getState().currentChatId,
      currentView: useChatStateStore.getState().currentView,
      provider: useChatStateStore.getState().provider,
      selectedModel: useChatStateStore.getState().selectedModel,
      activeStreamId: useMessageStore.getState().activeStreamId,
      proposedActions: useToolStore.getState().proposedActions,
      sessionApprovals: useToolStore.getState().sessionApprovals,
      executingActions: useToolStore.getState().executingActions,
      
      // Actions from chatStateStore
      createChat: (initialMessage?: string) => {
        return useChatStateStore.getState().createChat(initialMessage);
      },
      
      setCurrentChat: (chatId: string | null) => {
        useChatStateStore.getState().setCurrentChat(chatId);
      },
      
      setCurrentView: (view: View) => {
        useChatStateStore.getState().setCurrentView(view);
      },
      
      setProvider: (provider: Provider) => {
        useChatStateStore.getState().setProvider(provider);
      },
      
      setSelectedModel: (model: string) => {
        useChatStateStore.getState().setSelectedModel(model);
      },
      
      selectChat: (chatId: string) => {
        useChatStateStore.getState().selectChat(chatId);
      },
      
      deleteChat: (chatId: string) => {
        useChatStateStore.getState().deleteChat(chatId);
      },
      
      clearChats: () => {
        useChatStateStore.getState().clearChats();
      },
      
      initializeExampleChats: () => {
        useChatStateStore.getState().initializeExampleChats();
      },
      
      // Actions from messageStore
      sendMessage: async (content: string, chatId?: string) => {
        return useMessageStore.getState().sendMessage(content, chatId);
      },
      
      updateMessageContent: (chatId: string, messageIndex: number, content: string) => {
        useMessageStore.getState().updateMessageContent(chatId, messageIndex, content);
      },
      
      cancelActiveStream: () => {
        useMessageStore.getState().cancelActiveStream();
      },
      
      // Actions from toolStore
      executeToolsInMessage: async (chatId: string, messageIndex: number, aiResponse: string) => {
        return useToolStore.getState().executeToolsInMessage(chatId, messageIndex, aiResponse);
      },
      
      proposeActions: (chatId: string, actions: any[]) => {
        useToolStore.getState().proposeActions(chatId, actions);
      },
      
      approveAction: async (chatId: string, actionId: string, approvalType: 'once' | 'session') => {
        return useToolStore.getState().approveAction(chatId, actionId, approvalType);
      },
      
      rejectAction: (chatId: string, actionId: string, feedback?: string) => {
        useToolStore.getState().rejectAction(chatId, actionId, feedback);
      },
      
      clearProposedActions: (chatId: string) => {
        useToolStore.getState().clearProposedActions(chatId);
      },
      
      // Legacy actions for backward compatibility
      testToolDetection: (testResponse: string) => {
        console.log('🔍 Testing tool detection with:', testResponse);
        // This is a legacy method that doesn't do much anymore
        // Tool detection is now handled automatically in executeToolsInMessage
      }
    }),
    {
      name: 'chat-storage',
      partialize: (state) => ({
        // Only persist the chat state, not the streaming or tool state
        chats: state.chats,
        currentChatId: state.currentChatId,
        currentView: state.currentView,
        provider: state.provider,
        selectedModel: state.selectedModel
      })
    }
  )
);
