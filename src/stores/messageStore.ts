import { create } from 'zustand';

import { Message, Participant, MessageType, AgentId } from '../components/types';
import { useChatStateStore } from './chatStateStore';
import { useAgentStore } from './agentStore';
import { userContextService } from '../services/user-context';

interface MessageState {
  // Track active streams by chat ID
  activeStreams: Set<string>;

  // Actions
  startStream: (chatId: string) => void;
  stopStream: (chatId: string) => void;
  isStreaming: (chatId: string) => boolean;
  sendMessage: (options: {
    content: string;
    chatId?: string;
    from?: Participant;
    to?: Participant;
    type?: MessageType;
    isHiddenFromUser?: boolean;
    id?: string;
  }) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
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

// Private function for handling message streaming
const streamMessage = async (chatId: string, content: string, from?: Participant, to?: Participant) => {
  const { startStream, stopStream, isStreaming } = useMessageStore.getState();

  // Prevent multiple concurrent streams for the same chat
  if (isStreaming(chatId)) {
    return;
  }

  // Ensure stream handler is set up
  setupStreamHandler();

  try {
    // Get current agent info from participants or fall back to current agent
    const agentStore = useAgentStore.getState();
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
    const chatAgentId = currentChat?.agentId || 'executive-assistant-default';
    const currentAgentId = to?.id || chatAgentId;
    
    console.log('🔍 [DEBUG] streamMessage params:', { 
      'from': from, 
      'to': to,
      'chatAgentId': chatAgentId,
      currentAgentId,
      chatId 
    });
    const currentAgent = agentStore.agents.find(a => a.id === currentAgentId);

    // Check if there's already an assistant message in progress to avoid duplicates
    const lastMessage = currentChat?.messages[currentChat.messages.length - 1];
    const hasActiveAssistantMessage = lastMessage?.from?.id === currentAgentId && lastMessage?.isLoading;

    if (!hasActiveAssistantMessage) {
      // Add empty assistant message (user message already added by messageStore)
      const agentParticipant = { name: 'Assistant', id: currentAgentId as AgentId };
      const userParticipant = { name: 'User', id: 'user' as const };
      const assistantMessage: Message = { 
        from: agentParticipant, 
        to: userParticipant, 
        type: 'task', 
        content: '', 
        isLoading: true 
      };
      await useChatStateStore.getState().addMessageToChat(chatId, assistantMessage);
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

    // Prepare request
    const filteredMessages = chat.messages.filter(m => !m.isLoading); // Exclude loading message

    const params = {
      messages: filteredMessages,
      model,
      systemPrompt,
      agentId: currentAgentId,
      userId: 'default-user',
      chatId,
    };

    // Call backend - let backend handle queueing
    if (window.electronAPI?.sendChatMessage) {
      const result = await window.electronAPI.sendChatMessage(params);
    }
  } catch (error) {
    stopStream(chatId);

    // Update with error message
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
    if (currentChat) {
      const updatedMessages = [...currentChat.messages];
      const lastMessageIndex = updatedMessages.length - 1;
      if (lastMessageIndex >= 0) {
        updatedMessages[lastMessageIndex] = {
          ...updatedMessages[lastMessageIndex],
          content: 'Sorry, I encountered an error. I will alert the team about it.',
          isLoading: false,
        };

        useChatStateStore.getState().updateChat(chatId, {
          messages: updatedMessages,
          updatedAt: new Date(),
        });
      }
    }
  }
};

export const useMessageStore = create<MessageState>((set, get) => ({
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

  // Actions
  sendMessage: async (options: {
    content: string;
    chatId?: string;
    from?: Participant;
    to?: Participant;
    type?: MessageType;
    isHiddenFromUser?: boolean;
    id?: string;
  }) => {
    const {
      content,
      chatId,
      from,
      to,
      type = 'task',
      isHiddenFromUser,
      id
    } = options;

    // Determine target chat
    const targetChatId = chatId || useChatStateStore.getState().currentChatId;
    if (!targetChatId) {
      return;
    }

    // Check if message already exists (avoid duplicates)
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
    if (!currentChat) {
      return;
    }

    // Default participants if not provided
    const defaultUser: Participant = { name: 'User', id: 'user' };
    const defaultAgent: Participant = { 
      name: 'Assistant', 
      id: (currentChat.agentId || 'executive-assistant-default') as AgentId 
    };
    
    const fromParticipant = from || defaultUser;
    const toParticipant = to || defaultAgent;

    const messageExists = currentChat.messages.some(msg => 
      msg.from?.id === fromParticipant.id && 
      msg.to?.id === toParticipant.id &&
      msg.content === content && 
      msg.isHiddenFromUser === isHiddenFromUser
    );

    if (messageExists) {
    } else {
      const message: Message = { 
        from: fromParticipant,
        to: toParticipant,
        type,
        content, 
        isHiddenFromUser,
        id
      };
      await useChatStateStore.getState().addMessageToChat(targetChatId, message);
    }

    // All message types (task, system, tool) should trigger AI responses
    // except for specific system tools like conversation_complete, prompt_user
    const shouldTriggerAI = type === 'task' || 
      (type === 'system' && !['conversation_complete', 'prompt_user'].includes(content)) ||
      (type === 'tool');

    if (shouldTriggerAI) {
      try {
        // Create proper assistant participant for response
        const assistantParticipant: Participant = {
          name: 'Assistant',
          id: (currentChat.agentId || 'executive-assistant-default') as AgentId
        };
        await streamMessage(targetChatId, content, fromParticipant, assistantParticipant);
      } catch (error) {
        console.error('Failed to stream message:', error);
      }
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

// Setup stream handler when needed
let streamHandlerSetup = false;
const setupStreamHandler = () => {
  if (streamHandlerSetup) return;

  if (typeof window !== 'undefined' && window.electronAPI?.onChatStream) {
    streamHandlerSetup = true;

    window.electronAPI.onChatStream((data: { text: string; done: boolean; chatId: string }) => {
      const { isStreaming, stopStream } = useMessageStore.getState();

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

          if (lastMessageIndex >= 0 && updatedMessages[lastMessageIndex]) {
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
        stopStream(data.chatId);

        // For simple streams, don't show green bubble as no user action is typically needed
        // Tool-related bubbles will be handled by ToolExecutionContext
        const { currentChatId } = useChatStateStore.getState();
        const shouldShowBubble = data.chatId !== currentChatId;
        if (shouldShowBubble) {
          // Don't show notifications for simple streams - only for actionable items
          // showNotificationIfNeeded(data.chatId);
        }
      }
    });
  }
};
