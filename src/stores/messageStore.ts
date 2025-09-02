import { create } from 'zustand';

import { Message } from '../components/types';
import { useChatStateStore } from './chatStateStore';
import { useStreamingStore } from './streamingStore';

interface MessageState {
  // Actions
  sendMessage: (
    content: string,
    chatId?: string,
    agentId?: string,
    isHiddenFromUser?: boolean
  ) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
}

export const useMessageStore = create<MessageState>((set, get) => ({
  // Actions
  sendMessage: async (
    content: string,
    chatId?: string,
    agentId?: string,
    isHiddenFromUser?: boolean
  ) => {
    console.log(
      `🔥 [SIMPLE-MSG] Sending message: "${content.substring(0, 50)}..." to chat: ${chatId}`
    );

    // Determine target chat
    const targetChatId = chatId || useChatStateStore.getState().currentChatId;
    if (!targetChatId) {
      console.error('🔥 [SIMPLE-MSG] No target chat ID');
      return;
    }

    // Check if message already exists (avoid duplicates)
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
    if (!currentChat) {
      console.error('🔥 [SIMPLE-MSG] Chat not found:', targetChatId);
      return;
    }

    const messageExists = currentChat.messages.some(msg => 
      msg.role === 'user' && 
      msg.content === content && 
      msg.isHiddenFromUser === isHiddenFromUser
    );

    if (messageExists) {
      console.log('🔥 [SIMPLE-MSG] Message already exists, skipping to AI response');
    } else {
      console.log(`🔥 [SIMPLE-MSG] Adding user message to chat (hidden: ${isHiddenFromUser})`);
      const userMessage: Message = { role: 'user', content, isHiddenFromUser };
      await useChatStateStore.getState().addMessageToChat(targetChatId, userMessage);
    }

    // Use the new streaming system
    try {
      await useStreamingStore.getState().sendMessage(targetChatId, content, agentId);
      console.log('🔥 [SIMPLE-MSG] Stream completed successfully');
    } catch (error) {
      console.error('🔥 [SIMPLE-MSG] Stream failed:', error);
    }
  },

  updateMessageContent: (chatId: string, messageIndex: number, content: string) => {
    useChatStateStore.setState(state => ({
      chats: state.chats.map(chat => {
        if (chat.id === chatId) {
          const updatedMessages = [...chat.messages];
          if (updatedMessages[messageIndex]) {
            updatedMessages[messageIndex] = {
              ...updatedMessages[messageIndex],
              content,
            };
          }
          return { ...chat, messages: updatedMessages };
        }
        return chat;
      }),
    }));
  },
}));
