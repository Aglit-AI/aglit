import { create } from 'zustand';

import { useAgentStore } from './agentStore';
import { useChatStateStore } from './chatStateStore';

interface StreamState {
  // Track active streams by chat ID
  activeStreams: Set<string>;

  // Actions
  startStream: (chatId: string) => void;
  stopStream: (chatId: string) => void;
  isStreaming: (chatId: string) => boolean;
  sendMessage: (chatId: string, content: string, agentId?: string) => Promise<void>;
}

// Simple think tag filter
const filterThinkTags = (content: string): string => {
  return content.replace(/<think>[\s\S]*?<\/think>/g, '');
};

export const useStreamingStore = create<StreamState>((set, get) => ({
  activeStreams: new Set<string>(),

  startStream: (chatId: string) => {
    set(state => ({
      activeStreams: new Set([...state.activeStreams, chatId]),
    }));
    useChatStateStore.getState().startStreaming(chatId);
  },

  stopStream: (chatId: string) => {
    set(state => {
      const newStreams = new Set(state.activeStreams);
      newStreams.delete(chatId);
      return { activeStreams: newStreams };
    });
    useChatStateStore.getState().stopStreaming(chatId);
  },

  isStreaming: (chatId: string) => {
    return get().activeStreams.has(chatId);
  },

  sendMessage: async (chatId: string, content: string, agentId?: string) => {
    const { startStream, stopStream } = get();

    try {
      // Get current agent info - use provided agentId or fall back to current agent
      const agentStore = useAgentStore.getState();
      const currentAgentId = agentId || agentStore.currentAgentId || 'executive-assistant-default';
      const currentAgent = agentStore.agents.find(a => a.id === currentAgentId);

      console.log(`🔥 [STREAM] Using agent: ${currentAgentId}`, currentAgent?.name);

      // Add empty assistant message (user message already added by messageStore)
      const assistantMessage = { role: 'assistant' as const, content: '', isLoading: true };
      await useChatStateStore.getState().addMessageToChat(chatId, assistantMessage);

      // Start streaming
      startStream(chatId);

      // Get chat messages for context
      const chat = useChatStateStore.getState().chats.find(c => c.id === chatId);
      if (!chat) {
        throw new Error(`Chat ${chatId} not found`);
      }

      // Use agent's system prompt or default
      const systemPrompt = currentAgent?.systemPrompt || 'You are a helpful AI assistant.';
      const model = currentAgent?.model || 'qwen3:latest';

      console.log(`🔥 [STREAM] Using system prompt: "${systemPrompt.substring(0, 100)}..."`, {
        agentId: currentAgentId,
        model,
      });

      // Prepare request
      const params = {
        messages: chat.messages.filter(m => !m.isLoading), // Exclude loading message
        provider: 'ollama',
        model,
        systemPrompt,
        agentId: currentAgentId,
        userId: 'default-user',
        chatId,
      };

      console.log(`🔥 [SIMPLE-STREAM] Starting stream for chat ${chatId}`);

      // Call backend - let backend handle queueing
      if (window.electronAPI?.sendChatMessage) {
        const result = await window.electronAPI.sendChatMessage(params);
        console.log(`🔥 [SIMPLE-STREAM] Backend call result:`, result);
      }
    } catch (error) {
      console.error(`🔥 [SIMPLE-STREAM] Error:`, error);
      stopStream(chatId);

      // Update with error message
      const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
      if (currentChat) {
        const updatedMessages = [...currentChat.messages];
        const lastMessageIndex = updatedMessages.length - 1;
        if (updatedMessages[lastMessageIndex]?.role === 'assistant') {
          updatedMessages[lastMessageIndex] = {
            ...updatedMessages[lastMessageIndex],
            content: 'Sorry, I encountered an error. Please try again.',
            isLoading: false,
          };

          useChatStateStore.getState().updateChat(chatId, {
            messages: updatedMessages,
            updatedAt: new Date(),
          });
        }
      }
    }
  },
}));

// Global stream handler - always processes all streams, backend sends chatId with each chunk
if (typeof window !== 'undefined' && window.electronAPI?.onChatStream) {
  window.electronAPI.onChatStream((data: { text: string; done: boolean; chatId: string }) => {
    const { isStreaming, stopStream } = useStreamingStore.getState();

    console.log(`🔥 [SIMPLE-STREAM] Received chunk:`, {
      hasText: !!data.text,
      done: data.done,
      chatId: data.chatId,
    });

    // Only process if we're expecting a stream for this chat
    if (!isStreaming(data.chatId)) {
      console.log(`🔥 [SIMPLE-STREAM] Ignoring chunk for inactive chat: ${data.chatId}`);
      return;
    }

    if (data.text) {
      // Update the assistant message for this chat
      const currentChat = useChatStateStore.getState().chats.find(c => c.id === data.chatId);
      if (currentChat) {
        const updatedMessages = [...currentChat.messages];
        const lastMessageIndex = updatedMessages.length - 1;

        if (updatedMessages[lastMessageIndex]?.role === 'assistant') {
          const currentContent =
            updatedMessages[lastMessageIndex].rawContent ||
            updatedMessages[lastMessageIndex].content ||
            '';
          const newContent = currentContent + data.text;
          const displayContent = filterThinkTags(newContent);

          updatedMessages[lastMessageIndex] = {
            ...updatedMessages[lastMessageIndex],
            content: displayContent,
            rawContent: newContent,
            isLoading: false,
          };

          useChatStateStore.getState().updateChat(data.chatId, {
            messages: updatedMessages,
            updatedAt: new Date(),
          });
        }
      }
    }

    if (data.done) {
      console.log(`🔥 [SIMPLE-STREAM] Stream completed for chat ${data.chatId}`);
      stopStream(data.chatId);

      // Mark chat with new message if it's not currently active (green bubble notification)
      const { currentChatId } = useChatStateStore.getState();
      const shouldShowBubble = data.chatId !== currentChatId;
      if (shouldShowBubble) {
        useChatStateStore.getState().markChatWithNewMessage(data.chatId, false);
        console.log(
          '🟢 AI response completed - marked inactive chat for new message indicator:',
          data.chatId
        );
      } else {
        console.log(
          '🟢 AI response completed - skipping new message indicator for active chat:',
          data.chatId
        );
      }
    }
  });
}
