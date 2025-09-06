import { create } from 'zustand';

import { AgentId, Message, MessageType, Participant } from '../components/types';
import { userContextService } from '../services/user-context';
import { useAgentStore } from './agentStore';
import { useChatStateStore } from './chatStateStore';
import { calculateEffectiveTokens } from '../../shared/utils/message-processing.js';

interface MessageState {
  // Track active streams by chat ID
  activeStreams: Set<string>;

  // Actions
  startStream: (chatId: string) => void;
  stopStream: (chatId: string) => void;
  isStreaming: (chatId: string) => boolean;
  sendMessage: (options: Message) => Promise<void>;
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

// Helper function to trigger conversation summarization
const triggerConversationSummarization = async (
  chatId: string,
  messages: Message[],
  agent: any
) => {
  try {
    console.log(
      `🔄 [SUMMARIZATION] Starting summarization for chat ${chatId}, processing ${messages.length} messages`
    );

    // Take only a reasonable subset of messages for summarization (last 10-15 messages)
    // This prevents overwhelming the AI with too much context
    const messagesToSummarize = messages.slice(-15, -2); // Take last 15 messages, excluding last 2
    const totalContentLength = messagesToSummarize.reduce(
      (total, msg) => total + (msg.content?.length || 0),
      0
    );
    const estimatedTokens = Math.ceil(totalContentLength / 4);

    console.log(
      `🔄 [SUMMARIZATION] Summarizing ${messagesToSummarize.length} messages (~${estimatedTokens} tokens)`
    );

    // Create summarization request
    const summarySystemPrompt =
      'Summarize this conversation concisely. Include: 1) What tasks were completed, 2) Key data/results found, 3) Current status/next steps. Be specific about IDs, names, and important details. Keep under 200 words.';

    const summaryParams = {
      messages: [
        {
          from: { id: 'system', name: 'System' },
          to: { id: agent?.id || 'executive-assistant-default', name: 'Assistant' },
          type: 'task',
          content: summarySystemPrompt,
        },
        ...messagesToSummarize,
      ],
      model: agent?.model || 'qwen3:latest',
      systemPrompt: summarySystemPrompt,
      agentId: agent?.id || 'executive-assistant-default',
      userId: 'default-user',
      chatId: `${chatId}_summary`,
    };

    // Create summary message with startChatFromHere flag immediately (don't wait for response)
    const summaryMessage: Message = {
      chatId: chatId,
      from: { id: 'assistant' as const, name: 'Assistant' },
      to: { id: 'user' as const, name: 'User' },
      type: 'task',
      content: `[CONVERSATION SUMMARY] Summarizing recent conversation to manage context length. Please continue with your request.`,
      startChatFromHere: true,
      id: `summary_${Date.now()}`,
      isHiddenFromUser: false,
    };

    // Insert summary message as a checkpoint, keeping conversation flow
    // This allows the conversation to continue from the summary point
    const messagesToKeep = messages.slice(-5); // Keep last 5 messages for context
    const summarizedMessages = messages.slice(-15, -5); // Messages that were summarized
    const oldMessages = messages.slice(0, -15); // Very old messages to keep

    // Insert summary message between old and recent messages
    const newMessages = [...oldMessages, summaryMessage, ...messagesToKeep];

    // Update messages directly in the chat state
    const chatState = useChatStateStore.getState();
    const chatIndex = chatState.chats.findIndex(chat => chat.id === chatId);
    if (chatIndex !== -1) {
      const updatedChat = {
        ...chatState.chats[chatIndex],
        messages: newMessages,
        updatedAt: new Date(),
      };
      const newChats = [...chatState.chats];
      newChats[chatIndex] = updatedChat;
      useChatStateStore.setState({ chats: newChats });
    }

    console.log(
      `✅ [SUMMARIZATION] Added summary checkpoint for ${summarizedMessages.length} messages, total messages: ${messages.length} -> ${newMessages.length}`
    );

    // Skip the actual AI summarization call for now to avoid errors
    // TODO: Implement async background summarization that updates the summary message
  } catch (error) {
    console.error(`❌ [SUMMARIZATION] Failed:`, error);
  }
};

// Private function for handling message streaming
const streamMessage = async (
  chatId: string,
  content: string,
  from?: Participant,
  to?: Participant
) => {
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

    const currentAgent = agentStore.agents.find(a => a.id === currentAgentId);

    // Check if there's already an assistant message in progress to avoid duplicates
    const lastMessage = currentChat?.messages[currentChat.messages.length - 1];
    const hasActiveAssistantMessage =
      lastMessage?.from?.id === currentAgentId && lastMessage?.isLoading;

    if (!hasActiveAssistantMessage) {
      // Add empty assistant message (user message already added by messageStore)
      const agentParticipant = { name: 'Assistant', id: currentAgentId as AgentId };
      const userParticipant = { name: 'User', id: 'user' as const };
      const assistantMessage: Message = {
        chatId: chatId,
        from: agentParticipant,
        to: userParticipant,
        type: 'task',
        content: '',
        isLoading: true,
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
    let filteredMessages = chat.messages.filter(m => !m.isLoading); // Exclude loading message

    // Check if we need to trigger summarization using accurate token calculation
    // Use shared utility to calculate tokens based on what actually gets sent to model
    const { totalContentLength, estimatedTokens } = calculateEffectiveTokens(filteredMessages);
    const SUMMARIZATION_THRESHOLD = 6000; // Higher threshold since we now calculate accurately

    if (estimatedTokens > SUMMARIZATION_THRESHOLD && filteredMessages.length > 6) {
      console.log(
        `🔄 [FRONTEND SUMMARIZATION] ${estimatedTokens} tokens > ${SUMMARIZATION_THRESHOLD}, triggering summarization...`
      );

      // Check if we already have a recent summary (within last 3 messages)
      const recentMessages = filteredMessages.slice(-3);
      const hasRecentSummary = recentMessages.some(m => m.startChatFromHere);

      if (!hasRecentSummary) {
        await triggerConversationSummarization(chatId, filteredMessages, currentAgent);
        // Refresh filtered messages after summarization
        const updatedChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
        if (updatedChat) {
          filteredMessages = updatedChat.messages.filter(m => !m.isLoading);
        }
      }
    }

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

    // Update with actual error message
    const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
    console.error('Stream message error:', errorMessage);

    const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
    if (currentChat) {
      const updatedMessages = [...currentChat.messages];
      const lastMessageIndex = updatedMessages.length - 1;
      if (lastMessageIndex >= 0) {
        updatedMessages[lastMessageIndex] = {
          ...updatedMessages[lastMessageIndex],
          content: `Error: ${errorMessage}`,
          isLoading: false,
        };

        // Update messages directly in the chat state
        const chatState = useChatStateStore.getState();
        const chatIndex = chatState.chats.findIndex(chat => chat.id === chatId);
        if (chatIndex !== -1) {
          const updatedChat = {
            ...chatState.chats[chatIndex],
            messages: updatedMessages,
            updatedAt: new Date(),
          };
          const newChats = [...chatState.chats];
          newChats[chatIndex] = updatedChat;
          useChatStateStore.setState({ chats: newChats });
        }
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
    // Streaming state managed locally in messageStore
  },

  stopStream: (chatId: string) => {
    set(state => {
      const newStreams = new Set(state.activeStreams);
      newStreams.delete(chatId);
      return { activeStreams: newStreams };
    });
    // Streaming state managed locally in messageStore

    // Cancel the actual stream on the backend
    const { currentAgentId } = useAgentStore.getState();
    if (window.electronAPI?.cancelChatStream && currentAgentId) {
      window.electronAPI
        .cancelChatStream({
          agentId: currentAgentId,
          chatId: chatId,
        })
        .catch(error => {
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
    const { content, chatId, from, to, type = 'task', isHiddenFromUser, id } = options;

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
      id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
    };

    const fromParticipant = from || defaultUser;
    const toParticipant = to || defaultAgent;

    const messageExists = currentChat.messages.some(
      msg =>
        msg.from?.id === fromParticipant.id &&
        msg.to?.id === toParticipant.id &&
        msg.content === content &&
        msg.isHiddenFromUser === isHiddenFromUser
    );

    if (!messageExists) {
      const message: Message = {
        chatId: targetChatId,
        from: fromParticipant,
        to: toParticipant,
        type,
        content,
        isHiddenFromUser,
        id,
      };
      await useChatStateStore.getState().addMessageToChat(targetChatId, message);
    }

    // All message types (task, system, tool) should trigger AI responses
    // except for specific system tools like conversation_complete, prompt_user
    const shouldTriggerAI =
      type === 'task' ||
      (type === 'system' && !['conversation_complete', 'prompt_user'].includes(content)) ||
      type === 'tool';

    if (shouldTriggerAI) {
      try {
        // Create proper assistant participant for response
        const assistantParticipant: Participant = {
          name: 'Assistant',
          id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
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

            // Update messages directly in the chat state
            const chatState = useChatStateStore.getState();
            const chatIndex = chatState.chats.findIndex(chat => chat.id === data.chatId);
            if (chatIndex !== -1) {
              const updatedChat = {
                ...chatState.chats[chatIndex],
                messages: updatedMessages,
                updatedAt: new Date(),
              };
              const newChats = [...chatState.chats];
              newChats[chatIndex] = updatedChat;
              useChatStateStore.setState({ chats: newChats });
            }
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
