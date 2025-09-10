import { create } from 'zustand';

import { AgentId, Message, MessageType, Participant } from '../components/types';
import { DEFAULT_MODEL, DEFAULT_MODEL_OPTIONS } from '../config/constants';
import api from '../services/api';
import { useAgentStore } from './agentStore';
import { useChatStateStore } from './chatStateStore';

// Shared helper function for building model requests
const buildModelRequestHelper = async (chat: any, agentId: string) => {
  const agentStore = useAgentStore.getState();
  const agent = agentStore.agents.find(a => a.id === agentId);

  if (!agent) {
    throw new Error(`Agent ${agentId} not found`);
  }

  // Get user context and tool descriptions
  const { userContextService } = await import('../services/user-context');
  const userContext = await userContextService.getUserContext();
  const contextString = userContextService.formatForSystemPrompt(userContext);

  // Get tool descriptions
  const getAgentToolDescriptions = async (agentId: string) => {
    try {
      const toolsResponse = await api.getUserTools();
      if (!toolsResponse?.tools) return 'No tools available';

      const agent = agentStore.agents.find(a => a.id === agentId);
      const agentToolIds = agent?.toolIds || [];

      const relevantTools = toolsResponse.tools.filter((tool: any) =>
        agentToolIds.includes(tool.id)
      );

      return relevantTools
        .map((tool: any) => `${tool.id}: ${tool.description || 'No description'}`)
        .join('\n');
    } catch (error) {
      console.warn('Failed to get tool descriptions:', error);
      return 'No tools available';
    }
  };

  const toolDescriptions = await getAgentToolDescriptions(agentId);
  const agentDescription = agent.description || 'You are a helpful AI assistant.';
  const model = agent.model || DEFAULT_MODEL;

  // Build system prompt
  const buildSystemPrompt = (
    agentDescription: string,
    toolDescriptions: string,
    contextString: string,
    userMessages: Message[]
  ): string => {
    const globalSystemPrompt = `${agentDescription}
/nothink

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. When calling any tool, every argument value must be copied verbatim from the most recent tool output or the user message. If a required value is not available, call a listing/search tool to obtain it.

CRITICAL: Avoid asking the user for help as much as possible. If one tool doesn't give the necessary information, try another tool WITHOUT asking the user for help.

CRITICAL: The system may respond content that includes preview format like "Preview text...\\$\\{VAR_X\\}". When you see this format, the \\$\\{VAR_X\\} references variables that contain the full content. The preview is just a summary to save context space. Do not ask the user about these variables or try to expand them - they are automatically handled by the system.

Available tools (ONLY use these exact tool names):
${toolDescriptions}

Example format:
Okay. I'll start by doing <action>.
\`\`\`tool_call
{"name":"exact_tool_name_from_above","arguments":{"param1":"value1","param2":"value2"}}
\`\`\`
`;

    let systemPrompt = `${globalSystemPrompt}\n\n${contextString}`;

    if (userMessages.length > 0) {
      const aggregatedUserRequests = userMessages
        .map((msg, index) => `${index + 1}. ${msg.content}`)
        .join('\n');

      systemPrompt = `${systemPrompt}

USER INSTRUCTION HISTORY (prioritize the most recent):
${aggregatedUserRequests}

Remember to follow ALL user instructions above, with priority on the most recent request. Always refer to this complete instruction history when using tools or providing responses.`;
    }

    return systemPrompt;
  };

  // Get filtered messages - exclude hidden messages and loading messages
  const filteredMessages = chat.messages.filter(m => !m.isLoading && !m.isHiddenFromUser);
  const userMessages = filteredMessages.filter(msg => msg.from?.id === 'user');

  const systemPrompt = buildSystemPrompt(
    agentDescription,
    toolDescriptions,
    contextString,
    userMessages
  );

  // Build model request
  const ollamaMessages = filteredMessages.map(msg => ({
    role: msg.from?.id === 'user' ? 'user' : 'assistant',
    content: msg.content,
  }));

  const messagesWithSystem = [
    {
      role: 'system' as const,
      content: systemPrompt,
    },
    ...ollamaMessages,
  ];

  return {
    model,
    messages: messagesWithSystem,
    stream: true,
    options: DEFAULT_MODEL_OPTIONS,
  };
};

interface MessageState {
  // Simple stream tracking
  activeStreams: Set<string>;
  stoppedChats: Set<string>;
  triggeringResponse: Set<string>; // Track chats that are triggering AI response to prevent duplicates

  // Store exact requests sent to model for each chat
  lastModelRequests: Record<string, any>; // chatId -> last model request

  // Core actions
  sendMessage: (options: Message) => Promise<void>;
  triggerAIResponse: (chatId: string, lastUserMessage: string, from?: Participant) => Promise<void>;
  buildModelRequestForExport: (chatId: string, agentId: string) => Promise<any>;
  isStreaming: (chatId: string) => boolean;
  stopStream: (chatId: string) => Promise<void>;
  hasAnyActivity: (chatId: string) => boolean;
}

export const useMessageStore = create<MessageState>((set, get) => ({
  activeStreams: new Set<string>(),
  stoppedChats: new Set<string>(),
  lastModelRequests: {},

  isStreaming: (chatId: string) => {
    return get().activeStreams.has(chatId);
  },

  stopStream: async (chatId: string) => {
    // Immediately update local state to show stopped in UI
    set(state => ({
      activeStreams: new Set([...state.activeStreams].filter(id => id !== chatId)),
      stoppedChats: new Set([...state.stoppedChats, chatId]),
    }));

    // Tell backend to stop the actual stream to reduce load
    try {
      await api.stopStream(chatId);
      console.log(`🛑 Stream stopped for chat ${chatId}`);
    } catch (error) {
      console.error(`❌ Failed to stop stream for chat ${chatId}:`, error);
    }
  },

  hasAnyActivity: (chatId: string) => {
    const state = get();
    return state.activeStreams.has(chatId) || state.stoppedChats.has(chatId);
  },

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
      chatId: targetChatId,
      from,
      to,
      type = 'task',
      isHiddenFromUser = false,
      id,
    } = options;

    if (!targetChatId) {
      throw new Error('ChatId is required for sendMessage');
    }

    // Get current chat
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
    if (!currentChat) {
      throw new Error(`Chat ${targetChatId} not found`);
    }

    // Default participants
    const defaultUser: Participant = { name: 'User', id: 'user' };
    const defaultAgent: Participant = {
      name: 'Assistant',
      id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
    };

    const fromParticipant = from || defaultUser;
    const toParticipant = to || defaultAgent;

    // Create and add message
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

    // DISABLED: No automatic AI responses to prevent infinite loops
    // if (type === 'task' && !isHiddenFromUser) {
    //   await get().triggerAIResponse(targetChatId, content, fromParticipant);
    // }
  },

  triggerAIResponse: async (chatId: string, lastUserMessage: string, from?: Participant) => {
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
    if (!currentChat) {
      throw new Error(`Chat ${chatId} not found`);
    }

    // Mark as streaming
    set(state => ({
      activeStreams: new Set([...state.activeStreams, chatId]),
    }));

    try {
      // Create assistant message
      const assistantParticipant: Participant = {
        name: 'Assistant',
        id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
      };

      // Add placeholder message (hidden until it gets content)
      const placeholderMessage: Message = {
        chatId,
        from: assistantParticipant,
        to: from || { name: 'User', id: 'user' },
        type: 'system',
        content: '',
        isHiddenFromUser: true, // Hide empty placeholder until it gets content
      };

      await useChatStateStore.getState().addMessageToChat(chatId, placeholderMessage);

      // Add the new user message to chat before building model request
      const newUserMessage: Message = {
        chatId,
        from: from || { name: 'User', id: 'user' },
        to: assistantParticipant,
        type: 'task',
        content: lastUserMessage,
        isHiddenFromUser: false,
      };

      // Temporarily add the new message for model request building (excluding placeholder)
      const chatWithNewMessage = {
        ...currentChat,
        messages: [...currentChat.messages.slice(0, -1), newUserMessage], // Replace placeholder with actual message
      };

      // Use shared helper to build model request
      const modelRequest = await buildModelRequestHelper(chatWithNewMessage, currentChat.agentId);

      // Store the exact request being sent
      set(state => ({
        lastModelRequests: { ...state.lastModelRequests, [chatId]: modelRequest },
      }));

      // Log the request being sent for debugging
      console.log(`📤 [FRONTEND-REQUEST] Sending to backend:`, {
        model: modelRequest.model,
        messageCount: modelRequest.messages.length,
        hasSystemPrompt: modelRequest.messages[0]?.role === 'system',
        systemPromptLength:
          modelRequest.messages[0]?.role === 'system' ? modelRequest.messages[0].content.length : 0,
        messages: modelRequest.messages.map((msg, index) => ({
          index,
          role: msg.role,
          contentLength: msg.content.length,
          contentPreview: msg.content.substring(0, 200) + (msg.content.length > 200 ? '...' : ''),
        })),
        stream: modelRequest.stream,
        options: modelRequest.options,
        agentId: currentChat.agentId,
      });

      // Start streaming from backend with proper format
      await api.streamChat(
        chatId,
        {
          modelRequest,
          chatId,
        },
        currentChat.agentId
      );
    } catch (error) {
      console.error('Failed to trigger AI response:', error);
      // Remove streaming status
      get().stopStream(chatId);
      throw error;
    }
  },

  buildModelRequestForExport: async (chatId: string, agentId: string) => {
    // First try to get the stored exact request
    const storedRequest = get().lastModelRequests[chatId];
    if (storedRequest) {
      return storedRequest;
    }

    // If no stored request, build it fresh
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
    if (!currentChat) {
      throw new Error(`Chat ${chatId} not found`);
    }

    // Use shared helper to build model request
    return await buildModelRequestHelper(currentChat, agentId);
  },
}));

// Simple stream event handling setup
if (typeof window !== 'undefined') {
  // Handle stream events from the unified API
  (window as any).handleStreamData = async (data: any) => {
    if (!data.chatId) return;

    const { text, done, chatId } = data;

    // Check if this chat has been stopped by user
    const messageStore = useMessageStore.getState();
    if (messageStore.stoppedChats.has(chatId)) {
      // User stopped this stream, ignore further updates
      return;
    }

    if (done) {
      // Stream completed - just remove from active streams, don't add to stopped
      const store = useMessageStore.getState();
      useMessageStore.setState(state => ({
        activeStreams: new Set([...state.activeStreams].filter(id => id !== chatId)),
      }));
      console.log(`✅ Stream completed for chat ${chatId}`);

      // Check if the last message contains tool calls - if so, tool execution will handle continuation
      const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
      if (currentChat && currentChat.messages.length > 0) {
        const lastMessage = currentChat.messages[currentChat.messages.length - 1];
        const hasToolCall = lastMessage.content.includes('```tool_call');
        console.log(`🔍 Stream ended - hasToolCall: ${hasToolCall}`);
      }
      return;
    }

    if (text) {
      // Update the last message with new content
      const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
      if (currentChat && currentChat.messages.length > 0) {
        const lastMessage = currentChat.messages[currentChat.messages.length - 1];
        if (lastMessage.from?.id !== 'user') {
          // Append text to the last AI message
          const updatedContent = lastMessage.content + text;
          const updateData: any = { content: updatedContent };

          // If this is the first text content, make the message visible
          if (lastMessage.content === '' && text.trim()) {
            updateData.isHiddenFromUser = false;
          }

          await useChatStateStore
            .getState()
            .updateMessageInChat(chatId, currentChat.messages.length - 1, updateData);
        }
      }
    }
  };
}

export default useMessageStore;
