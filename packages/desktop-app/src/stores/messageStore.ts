import { create } from 'zustand';

import { ExtendedJSONSchema } from '@aglit-ai/types';
import { AgentId, Chat, Message, MessageType, Participant } from '@aglit-ai/types';
import { DEFAULT_MODEL, DEFAULT_MODEL_OPTIONS } from '../config/constants';
import api from '../hooks/api';
import { useAgentStore } from './agentStore';
import { useChatStateStore } from './chatStateStore';
import { useToastStore } from '../hooks/useToast';

// Utility function for variable substitution
const substituteVariables = (content: string, contextVariables: Record<string, any>): string => {
  if (!content || !contextVariables) return content;

  let substituted = content;
  for (const [varName, varValue] of Object.entries(contextVariables)) {
    const pattern = new RegExp(`\\$\\{${varName}\\}`, 'g');
    substituted = substituted.replace(pattern, JSON.stringify(varValue));
  }

  return substituted;
};

// Shared helper function for building model requests
const buildModelRequestHelper = async (chat: Chat, agentId: string) => {
  const agentStore = useAgentStore.getState();
  const agent = agentStore.agents.find(a => a.id === agentId);

  if (!agent) {
    throw new Error(`Agent ${agentId} not found`);
  }

  // Get user context and tool descriptions
  const { useUserContextStore } = await import('./userContextStore');
  const userContext = await useUserContextStore.getState().getUserContext();
  const contextString = useUserContextStore.getState().formatForSystemPrompt(userContext);

  // Get tool descriptions
  const getAgentToolDescriptions = async (agentId: string) => {
    try {
      const toolsResponse = await api.call<{ tools?: any[] }>({ method: 'GET', path: '/user/tools' });
      if (!toolsResponse?.tools) return 'No tools available';

      const agent = agentStore.agents.find(a => a.id === agentId);
      const agentToolIds = agent?.toolIds || [];

      const byId: Record<string, any> = Object.fromEntries(
        (toolsResponse.tools || []).map((t: any) => [t.id, t])
      );

      const relevantTools = agentToolIds.map(id => byId[id]).filter(Boolean);

      if (relevantTools.length === 0) return 'No tools available';

      return relevantTools
        .map((tool: any) => {
          let toolDesc = `${tool.id}: ${tool.description || 'No description'}`;

          if (tool.inputSchema && tool.inputSchema.properties) {
            const params = Object.entries(tool.inputSchema.properties)
              .map(([name, schema]: [string, any]) => {
                const required = tool.inputSchema.required?.includes(name) ? ' (required)' : '';
                const type = (schema as any).type || 'string';
                const desc = (schema as any).description || '';
                return `  - ${name}${required}: ${type} - ${desc}`;
              })
              .join('\n');
            if (params) toolDesc += `\n${params}`;
          }

          return toolDesc;
        })
        .join('\n\n');
    } catch (error) {
      console.warn('Failed to get tool descriptions:', error);
      return 'No tools available';
    }
  };

  const toolDescriptions = await getAgentToolDescriptions(agentId);
  const agentDescription = agent.systemPrompt || 'You are a helpful AI assistant.';
  const model = DEFAULT_MODEL;

  // Build system prompt
  const buildSystemPrompt = (
    agentDescription: string,
    toolDescriptions: string,
    contextString: string,
    userMessages: Message[]
  ): string => {
    const globalSystemPrompt = `${agentDescription}
/nothink

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. When calling any tool, every argument value must be copied verbatim from the most recent tool output or the user message.

CRITICAL: Use as few tools as possible. If you already have the tool results, do not try to get it again.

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

    // Add most recent user request to keep the model focused on the original task
    const mostRecentUserMessage = userMessages[userMessages.length - 1];
    const userRequestSection = mostRecentUserMessage
      ? `

CURRENT USER REQUEST:
"${mostRecentUserMessage.content}"

Remember: Always work towards completing this specific user request. In delegation workflows, ensure all subtasks contribute to fulfilling this original request.`
      : '';

    const systemPrompt = `${globalSystemPrompt}\n\n${contextString}${userRequestSection}`;

    return systemPrompt;
  };

  // Get filtered messages - exclude loading messages, empty messages; include hidden tool results for model context
  const filteredMessages = chat.messages.filter((message): message is Message => {
    if (message.isLoading) {
      return false;
    }
    if (message.isHiddenFromUser && message.type !== 'tool') {
      return false;
    }
    const content = message.content ?? '';
    return content.trim().length > 0;
  });
  const userMessages = filteredMessages.filter(msg => msg.from?.id === 'user');

  const systemPrompt = buildSystemPrompt(
    agentDescription,
    toolDescriptions,
    contextString,
    userMessages
  );

  // Get current chat context for variable substitution
  const contextVariables = chat.contextVariables || {};

  // Convert messages to Ollama format with variable substitution and MCP processing
  const ollamaMessages = [];
  for (const msg of filteredMessages) {
    const originalRole = msg.from?.id || 'user';
    let content = msg.content;

    // Set role for model
    let role: 'user' | 'system' | 'assistant' = 'user';
    if (msg.type === 'tool') {
      role = 'system'; // Treat tool results as system context to guide continuation
    } else if (originalRole === 'executive-assistant-default' || originalRole === 'assistant') {
      role = 'assistant';
    } else if (originalRole === 'user') {
      role = 'user';
    }

    // Process tool messages to extract MCP format and apply context optimization
    if (msg.type === 'tool') {
      try {
        console.log(
          '🔧 [buildModelRequest] Processing tool message:',
          msg.content.substring(0, 200)
        );
        const toolResponse = JSON.parse(msg.content);
        console.log('🔧 [buildModelRequest] Tool response:', toolResponse);

        // Handle MCP format: extract content from result and replace with variables
        if ('result' in toolResponse && toolResponse.result) {
          const result = toolResponse.result;

          if (!result.isError) {
            if (result.structuredContent) {
              const fullContent = JSON.stringify(result.structuredContent);

              // Check if content already contains variable references (from ToolExecution)
              const hasVariableRefs = fullContent.includes('${VAR_');

              if (hasVariableRefs) {
                // Content already has field-level variables, use it directly
                console.log(
                  `🔧 [buildModelRequest] Using pre-variablized structured content (${fullContent.length} chars)`
                );
                content = `Tool ${toolResponse.toolName} responded with: ${fullContent}`;
              } else {
                // Create variable for the entire structured content to save tokens
                const { createVariable } = useChatStateStore.getState();
                const varName = createVariable(chat.id, fullContent);

                console.log(
                  `🔧 [buildModelRequest] Created variable ${varName} for structured content (${fullContent.length} chars)`
                );

                // Use the variable reference instead of full content
                content = `Tool ${toolResponse.toolName} responded with: \${${varName}}`;
              }
            } else {
              // No structured content, check if text content is large enough for variable
              const textContent = result.content?.[0]?.text || 'Success';
              if (textContent.length > 500) {
                // Create variable for large text responses
                const { createVariable } = useChatStateStore.getState();
                const varName = createVariable(chat.id, textContent);
                console.log(
                  `🔧 [buildModelRequest] Created variable ${varName} for large text content (${textContent.length} chars)`
                );
                content = `Tool ${toolResponse.toolName} responded with: \${${varName}}`;
              } else {
                // Keep small text responses as-is
                content = `Tool ${toolResponse.toolName} responded with: ${textContent}`;
              }
            }
          } else {
            // Error response
            content = `Tool ${toolResponse.toolName} failed: ${result.content?.[0]?.text || 'Unknown error'}`;
            console.log('🔧 [buildModelRequest] Tool execution error, using error content');
          }

          const sessionContext = result.sessionContext as
            | { sessionId?: string; url?: string }
            | undefined;
          const toolMeta = result.toolMeta as { sessionId?: string; url?: string } | undefined;
          const sessionIdForPrompt =
            (sessionContext?.sessionId && String(sessionContext.sessionId)) ||
            (result.sessionId && String(result.sessionId)) ||
            (toolMeta?.sessionId && String(toolMeta.sessionId));

          if (sessionIdForPrompt) {
            const details: string[] = [`Active browser session: ${sessionIdForPrompt}`];
            const lastUrl = sessionContext?.url || toolMeta?.url;
            if (lastUrl) {
              details.push(`Last URL: ${lastUrl}`);
            }
            content = `${content}\n${details.join(' | ')}`;
          }
        } else if ('error' in toolResponse) {
          // JSON-RPC error response
          content = `Tool execution error: ${toolResponse.error.message}`;
          console.log('🔧 [buildModelRequest] JSON-RPC error, using error message');
        }
      } catch (parseError) {
        console.warn('Failed to parse tool response:', parseError);
        // Keep original content if parsing fails
      }
    }

    // For model context, keep variable references as-is to save tokens
    // Variable substitution only happens in UI rendering via useVariableSubstitution hook

    ollamaMessages.push({
      role,
      content,
    });
  }

  // Update chat context variables if we created any new ones
  if (Object.keys(contextVariables).length > Object.keys(chat.contextVariables || {}).length) {
    // We created new variables, update the chat
    const chatState = useChatStateStore.getState();
    chatState.updateChat(chat.id, { contextVariables });
  }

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

  // Store exact requests sent to model for each chat
  lastModelRequests: Record<string, any>; // chatId -> last model request

  // In-flight tools tracking
  inFlightTools: Record<string, Set<string>>;

  // Core actions
  sendMessage: (options: Message) => Promise<void>;
  triggerAIResponse: (chatId: string) => Promise<void>;
  triggerAssistantContinue: (chatId: string) => Promise<void>;
  buildModelRequestForExport: (chatId: string, agentId: string) => Promise<any>;
  isStreaming: (chatId: string) => boolean;
  stopStream: (chatId: string, markStopped?: boolean) => Promise<void>;
  hasAnyActivity: (chatId: string) => boolean;

  // In-flight tools management
  hasInFlightTool: (chatId: string, key: string) => boolean;
  addInFlightTool: (chatId: string, key: string) => void;
  removeInFlightTool: (chatId: string, key: string) => void;

  // Variable management for context optimization
  replaceWithVariableValue: (data: any, chatId: string, schema?: ExtendedJSONSchema) => any;
}

export const useMessageStore = create<MessageState>((set, get) => ({
  activeStreams: new Set<string>(),
  stoppedChats: new Set<string>(),
  lastModelRequests: {},
  inFlightTools: {} as Record<string, Set<string>>,
  hasInFlightTool: (chatId: string, key: string) => {
    const set = get().inFlightTools[chatId];
    return !!set && set.has(key);
  },
  addInFlightTool: (chatId: string, key: string) => {
    const map = { ...get().inFlightTools };
    const setForChat = new Set(map[chatId] || []);
    setForChat.add(key);
    map[chatId] = setForChat;
    set({ inFlightTools: map });
  },
  removeInFlightTool: (chatId: string, key: string) => {
    const map = { ...get().inFlightTools };
    const setForChat = new Set(map[chatId] || []);
    setForChat.delete(key);
    map[chatId] = setForChat;
    set({ inFlightTools: map });
  },

  isStreaming: (chatId: string) => {
    return get().activeStreams.has(chatId);
  },

  // Trigger assistant to continue regardless of who sent the last message (used after tool execution)
  triggerAssistantContinue: async (targetChatId: string) => {
    if (get().isStreaming(targetChatId)) return;

    const currentChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
    if (!currentChat) {
      throw new Error(`Chat ${targetChatId} not found`);
    }

    // Create initial loading AI message
    const aiMessage: Message = {
      chatId: targetChatId,
      from: {
        name: 'Assistant',
        id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
      },
      to: { name: 'User', id: 'user' },
      type: 'response',
      content: '',
      isLoading: true,
      isHiddenFromUser: false,
    };

    await useChatStateStore.getState().addMessageToChat(targetChatId, aiMessage);

    // Mark as streaming and clear user-stopped flag
    set(state => ({
      activeStreams: new Set([...state.activeStreams, targetChatId]),
      stoppedChats: new Set([...state.stoppedChats].filter(id => id !== targetChatId)),
    }));

    try {
      const freshChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
      if (!freshChat) {
        throw new Error(`Chat ${targetChatId} not found after message creation`);
      }

      {
        const effectiveAgentId = freshChat.agentId || 'executive-assistant-default';
        const baseReq = await buildModelRequestHelper(freshChat, effectiveAgentId);
        const reqWithContinue = {
          ...baseReq,
          messages: [
            ...baseReq.messages,
            {
              role: 'user' as const,
              content: 'Continue with the next step using the latest tool results.',
            },
          ],
        };
        await api.streamChat(
          targetChatId,
          { modelRequest: reqWithContinue, chatId: targetChatId },
          effectiveAgentId
        );
      }
    } catch (error: any) {
      // Remove streaming status on error
      set(state => ({
        activeStreams: new Set([...state.activeStreams].filter(id => id !== targetChatId)),
      }));

      // Update the AI message to show error
      const chatAfterError = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
      if (chatAfterError && chatAfterError.messages.length > 0) {
        const lastIndex = chatAfterError.messages.length - 1;
        const lastMsg = chatAfterError.messages[lastIndex];
        if (lastMsg.isLoading && lastMsg.from?.id !== 'user') {
          await useChatStateStore.getState().updateMessageInChat(targetChatId, lastIndex, {
            content: `Error: ${error?.message || 'Failed to start AI response'}`,
            isLoading: false,
            isHiddenFromUser: false,
          });
        }
      }
    }
  },

  stopStream: async (chatId: string, markStopped: boolean = true) => {
    // Immediately update local state to show stopped in UI
    set(state => ({
      activeStreams: new Set([...state.activeStreams].filter(id => id !== chatId)),
      stoppedChats: markStopped ? new Set([...state.stoppedChats, chatId]) : state.stoppedChats,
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

    const hasPriorVisibleUserMessage = (currentChat.messages || []).some(existing =>
      !existing.isHiddenFromUser && existing.from?.id === 'user'
    );

    await useChatStateStore.getState().addMessageToChat(targetChatId, message);

    if (type === 'task' && !isHiddenFromUser && !hasPriorVisibleUserMessage) {
      const agentStore = useAgentStore.getState();
      const agentName = agentStore.agents.find(agent => agent.id === currentChat.agentId)?.name
        || currentChat.agentId
        || 'Assistant';

      useToastStore.getState().addToast(
        `Launching session with ${agentName}...`,
        'info',
        3000
      );
    }

    // Auto-trigger AI response for non-hidden task messages (user messages)
    if (type === 'task' && !isHiddenFromUser) {
      console.log(`🚀 Auto-triggering AI response for user message in chat ${targetChatId}`);
      console.log(`🔍 [DEBUG] currentChat.agentId: ${currentChat.agentId}, chat:`, currentChat);

      // Create initial loading AI message with better initialization
      const aiMessage: Message = {
        chatId: targetChatId,
        from: {
          name: 'Assistant',
          id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
        },
        to: { name: 'User', id: 'user' },
        type: 'response',
        content: '',
        isLoading: true,
        isHiddenFromUser: false, // Show immediately to display thinking box
      };

      await useChatStateStore.getState().addMessageToChat(targetChatId, aiMessage);
      console.log(
        `📝 [SEND-MESSAGE] Created AI message for chat ${targetChatId}, total messages now: ${currentChat.messages.length + 1}`
      );

      // Mark as streaming and clear user-stopped flag
      set(state => ({
        activeStreams: new Set([...state.activeStreams, targetChatId]),
        stoppedChats: new Set([...state.stoppedChats].filter(id => id !== targetChatId)),
      }));

      try {
        // Get fresh chat state for building model request (important for first messages)
        const freshChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
        if (!freshChat) {
          throw new Error(`Chat ${targetChatId} not found after message creation`);
        }

        // Use the unified API to start streaming
        const effectiveAgentId = freshChat.agentId || 'executive-assistant-default';
        console.log(
          `🌐 [SEND-MESSAGE] Starting stream for chat ${targetChatId} with agent ${effectiveAgentId}`
        );
        await api.streamChat(
          targetChatId,
          {
            modelRequest: await buildModelRequestHelper(freshChat, effectiveAgentId),
            chatId: targetChatId,
          },
          effectiveAgentId
        );
        console.log(`✅ [SEND-MESSAGE] Stream initiated successfully for chat ${targetChatId}`);
      } catch (error) {
        console.error(
          `❌ [SEND-MESSAGE] Failed to auto-trigger AI response for chat ${targetChatId}:`,
          error
        );
        // Remove streaming status on error
        set(state => ({
          activeStreams: new Set([...state.activeStreams].filter(id => id !== targetChatId)),
        }));

        // Update the AI message to show error instead of staying in loading state
        const currentChatAfterError = useChatStateStore
          .getState()
          .chats.find(c => c.id === targetChatId);
        if (currentChatAfterError && currentChatAfterError.messages.length > 0) {
          const lastMessageIndex = currentChatAfterError.messages.length - 1;
          const lastMessage = currentChatAfterError.messages[lastMessageIndex];
          if (lastMessage.isLoading && lastMessage.from?.id !== 'user') {
            await useChatStateStore.getState().updateMessageInChat(targetChatId, lastMessageIndex, {
              content: `Error: ${error.message || 'Failed to start AI response'}`,
              isLoading: false,
              isHiddenFromUser: false,
            });
          }
        }
      }
    }
  },

  // Trigger an AI response based on the existing last user message without adding a duplicate user message
  triggerAIResponse: async (targetChatId: string) => {
    // Prevent duplicate streams
    if (get().isStreaming(targetChatId)) return;

    const currentChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
    if (!currentChat) {
      throw new Error(`Chat ${targetChatId} not found`);
    }

    if (!currentChat.messages || currentChat.messages.length === 0) return;

    const last = currentChat.messages[currentChat.messages.length - 1];
    const isLastFromUser = last?.from?.id === 'user' || (last as any).role === 'user';
    if (!isLastFromUser) return;

    // Create initial loading AI message
    const aiMessage: Message = {
      chatId: targetChatId,
      from: {
        name: 'Assistant',
        id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
      },
      to: { name: 'User', id: 'user' },
      type: 'response',
      content: '',
      isLoading: true,
      isHiddenFromUser: false,
    };

    await useChatStateStore.getState().addMessageToChat(targetChatId, aiMessage);

    // Mark as streaming and clear user-stopped flag
    set(state => ({
      activeStreams: new Set([...state.activeStreams, targetChatId]),
      stoppedChats: new Set([...state.stoppedChats].filter(id => id !== targetChatId)),
    }));

    try {
      const freshChat = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
      if (!freshChat) {
        throw new Error(`Chat ${targetChatId} not found after message creation`);
      }

      {
        const effectiveAgentId = freshChat.agentId || 'executive-assistant-default';
        await api.streamChat(
          targetChatId,
          {
            modelRequest: await buildModelRequestHelper(freshChat, effectiveAgentId),
            chatId: targetChatId,
          },
          effectiveAgentId
        );
      }
    } catch (error: any) {
      // Remove streaming status on error
      set(state => ({
        activeStreams: new Set([...state.activeStreams].filter(id => id !== targetChatId)),
      }));

      // Update the AI message to show error
      const chatAfterError = useChatStateStore.getState().chats.find(c => c.id === targetChatId);
      if (chatAfterError && chatAfterError.messages.length > 0) {
        const lastIndex = chatAfterError.messages.length - 1;
        const lastMsg = chatAfterError.messages[lastIndex];
        if (lastMsg.isLoading && lastMsg.from?.id !== 'user') {
          await useChatStateStore.getState().updateMessageInChat(targetChatId, lastIndex, {
            content: `Error: ${error?.message || 'Failed to start AI response'}`,
            isLoading: false,
            isHiddenFromUser: false,
          });
        }
      }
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

    // Use shared helper to build model request with default agent
    const effectiveAgentId = agentId || currentChat.agentId || 'executive-assistant-default';
    return await buildModelRequestHelper(currentChat, effectiveAgentId);
  },

  // Variable management for context optimization
  // This function converts large structured content to variables based on output schema
  // Fields marked with x-type: 'id' or 'url' become variables, 'plaintext' stays as-is
  //
  // Example tool output schema:
  // {
  //   "type": "object",
  //   "properties": {
  //     "id": { "type": "string", "x-type": "id" },        // -> ${VAR_123}
  //     "name": { "type": "string", "x-type": "plaintext" }, // -> "My Document"
  //     "driveUrl": { "type": "string", "x-type": "url" }    // -> ${VAR_456}
  //   }
  // }
  replaceWithVariableValue: (data: any, chatId: string, schema?: ExtendedJSONSchema) => {
    if (Array.isArray(data)) {
      // For arrays, apply the same schema to all items
      const itemSchema = schema?.items;
      return data.map(item => get().replaceWithVariableValue(item, chatId, itemSchema));
    } else if (data && typeof data === 'object') {
      const processed: any = {};
      for (const [key, value] of Object.entries(data)) {
        if (typeof value === 'string' || typeof value === 'number') {
          // Check if this field should use variables based on x-type
          const fieldSchema = schema?.properties?.[key];
          const xType = fieldSchema?.['x-type'];
          // Only create variables for fields explicitly marked as 'id' or 'url',
          // or if no schema is provided (default behavior)
          if (!schema || xType === 'id' || xType === 'url') {
            const { createVariable } = useChatStateStore.getState();
            const varName = createVariable(chatId, String(value));
            processed[key] = `\${${varName}}`;
          } else {
            // Keep as plaintext for fields marked as 'plaintext' or no x-type specified
            processed[key] = value;
          }
        } else {
          // Recursively process nested objects/arrays
          const fieldSchema = schema?.properties?.[key];
          processed[key] = get().replaceWithVariableValue(value, chatId, fieldSchema);
        }
      }
      return processed;
    }
    return data;
  },
}));

// Simple stream event handling setup
if (typeof window !== 'undefined') {
  // Track which chats have already logged the first-content event to avoid spammy logs
  const firstContentLogged = new Set<string>();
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
      // Reset first-content log tracker for this chat
      firstContentLogged.delete(chatId);

      // Check if the last message contains tool calls - if so, tool execution will handle continuation
      const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
      if (currentChat && currentChat.messages.length > 0) {
        const lastMessage = currentChat.messages[currentChat.messages.length - 1];
        const hasToolCall = lastMessage.content.includes('```tool_call');
        console.log(`🔍 Stream ended - hasToolCall: ${hasToolCall}`);

        // Ensure thinking state ends even if model left an open <think> tag
        if (lastMessage.from?.id !== 'user') {
          let updatedContent = lastMessage.content || '';
          let needsUpdate = false;
          if (updatedContent.includes('<think>') && !updatedContent.includes('</think>')) {
            updatedContent = `${updatedContent}</think>`;
            needsUpdate = true;
          }
          // Fallback text if no assistant content was produced at all
          if (!updatedContent.trim()) {
            updatedContent = '(no response received)';
            needsUpdate = true;
          }
          // Always clear loading on completion
          const shouldClearLoading = lastMessage.isLoading === true;
          if (needsUpdate || shouldClearLoading) {
            await useChatStateStore
              .getState()
              .updateMessageInChat(chatId, currentChat.messages.length - 1, {
                content: updatedContent,
                isLoading: false,
              });
          }
        }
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

          // If this is the first text content, make the message visible AND clear loading state
          if (lastMessage.content === '' && text.trim()) {
            updateData.isHiddenFromUser = false;
            updateData.isLoading = false; // Clear loading state when content starts arriving
            if (!firstContentLogged.has(chatId)) {
              firstContentLogged.add(chatId);
              console.log(
                `🎯 [STREAM] First content received for chat ${chatId} - clearing loading state`
              );
            }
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
