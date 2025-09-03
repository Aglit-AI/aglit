import { create } from 'zustand';

import { userContextService } from '../services/user-context';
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

// Show desktop notification for completed chat responses (inactive chats only)
const showNotificationIfNeeded = async (targetChatId: string): Promise<void> => {
  console.log('🔔 [NOTIFICATION] Checking notification for chat:', targetChatId);
  try {
    if (window.electronAPI?.showNotification) {
      const { chats, currentChatId } = useChatStateStore.getState();
      const isCurrentChat = currentChatId === targetChatId;

      console.log(
        '🔔 [NOTIFICATION] Is current chat:',
        isCurrentChat,
        'Current:',
        currentChatId,
        'Target:',
        targetChatId
      );

      if (!isCurrentChat) {
        const completedChat = chats.find(c => c.id === targetChatId);
        if (completedChat) {
          const lastMessage = completedChat.messages[completedChat.messages.length - 1];
          const chatTitle = completedChat.title || 'Chat';
          const messagePreview = lastMessage?.content
            ? lastMessage.content.substring(0, 80) + (lastMessage.content.length > 80 ? '...' : '')
            : 'Response complete';

          console.log('🔔 [NOTIFICATION] Showing notification for:', chatTitle);

          await window.electronAPI.showNotification({
            title: `💬 ${chatTitle}`,
            body: `🔔 New Message: ${messagePreview}`,
            silent: false,
          });
        }
      }
    }
  } catch (error) {
    console.error('🔔 [NOTIFICATION] Failed to show notification:', error);
  }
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

    // Cancel the actual stream on the backend
    const { currentAgentId } = useAgentStore.getState();
    if (window.electronAPI?.cancelChatStream && currentAgentId) {
      window.electronAPI.cancelChatStream({
        agentId: currentAgentId,
        chatId: chatId
      }).catch(error => {
        console.error('Failed to cancel stream on backend:', error);
      });
    }
  },

  isStreaming: (chatId: string) => {
    return get().activeStreams.has(chatId);
  },

  sendMessage: async (chatId: string, content: string, agentId?: string) => {
    const { startStream, stopStream, isStreaming } = get();

    // Prevent multiple concurrent streams for the same chat
    if (isStreaming(chatId)) {
      console.log(
        `🔥 [STREAM] Stream already active for chat ${chatId}, ignoring duplicate request`
      );
      return;
    }

    // Ensure stream handler is set up
    setupStreamHandler();

    try {
      // Get current agent info - use provided agentId or fall back to current agent
      const agentStore = useAgentStore.getState();
      const currentAgentId = agentId || agentStore.currentAgentId || 'executive-assistant-default';
      const currentAgent = agentStore.agents.find(a => a.id === currentAgentId);

      console.log(`🔥 [STREAM] Using agent: ${currentAgentId}`, currentAgent?.name);

      // Check if there's already an assistant message in progress to avoid duplicates
      const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
      const lastMessage = currentChat?.messages[currentChat.messages.length - 1];
      const hasActiveAssistantMessage = lastMessage?.role === 'assistant' && lastMessage?.isLoading;

      if (!hasActiveAssistantMessage) {
        // Add empty assistant message (user message already added by messageStore)
        const assistantMessage = { role: 'assistant' as const, content: '', isLoading: true };
        await useChatStateStore.getState().addMessageToChat(chatId, assistantMessage);
      } else {
        console.log('🔥 [STREAM] Assistant message already in progress, reusing existing message');
      }

      // Start streaming
      startStream(chatId);

      // Get chat messages for context
      const chat = useChatStateStore.getState().chats.find(c => c.id === chatId);
      if (!chat) {
        throw new Error(`Chat ${chatId} not found`);
      }

      // Get user context (timezone, location, current time)
      const userContext = await userContextService.getUserContext();
      const contextString = userContextService.formatForSystemPrompt(userContext);

      // Use agent's system prompt or default and append user context
      const baseSystemPrompt = currentAgent?.systemPrompt || 'You are a helpful AI assistant.';
      const systemPrompt = `${baseSystemPrompt}\n\n${contextString}`;
      const model = currentAgent?.model || 'qwen3:latest';

      console.log(
        `🔥 [STREAM] Using system prompt with context: "${systemPrompt.substring(0, 150)}..."`,
        {
          agentId: currentAgentId,
          model,
          userContext: {
            timezone: userContext.timezone,
            location: userContext.location,
          },
        }
      );

      // Prepare request
      const filteredMessages = chat.messages.filter(m => !m.isLoading); // Exclude loading message

      // Debug: Log messages being sent to backend to verify tool results are included
      console.log(
        `🔧 [TOOL-RESULTS-DEBUG] Sending ${filteredMessages.length} messages to backend:`
      );
      filteredMessages.forEach((msg, i) => {
        console.log(
          `🔧 [TOOL-RESULTS-DEBUG] Message ${i}: role=${msg.role}, isHiddenFromUser=${msg.isHiddenFromUser}, content=${msg.content?.substring(0, 100)}...`
        );
      });

      const params = {
        messages: filteredMessages,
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

// Setup stream handler when needed
let streamHandlerSetup = false;
const setupStreamHandler = () => {
  if (streamHandlerSetup) return;

  console.log(
    '🔥 [STREAMING-STORE] Setting up stream handler, electronAPI available:',
    !!window.electronAPI?.onChatStream
  );
  if (typeof window !== 'undefined' && window.electronAPI?.onChatStream) {
    console.log('🔥 [STREAMING-STORE] Registering onChatStream handler');
    streamHandlerSetup = true;

    window.electronAPI.onChatStream((data: { text: string; done: boolean; chatId: string }) => {
      const { isStreaming, stopStream } = useStreamingStore.getState();


      // Only process if we're expecting a stream for this chat
      if (!isStreaming(data.chatId)) {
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

        // For simple streams, don't show green bubble as no user action is typically needed
        // Tool-related bubbles will be handled by ToolExecutionContext
        const { currentChatId } = useChatStateStore.getState();
        const shouldShowBubble = data.chatId !== currentChatId;
        if (shouldShowBubble) {
          console.log(
            '🟢 Simple stream completed - no user action needed, skipping green bubble:',
            data.chatId
          );

          // Don't show notifications for simple streams - only for actionable items
          // showNotificationIfNeeded(data.chatId);
        } else {
          console.log('🟢 Simple stream completed for active chat:', data.chatId);
        }
      }
    });
  }
};
