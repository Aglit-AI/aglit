import { CallToolResult, TextContent } from '@modelcontextprotocol/sdk/types.js';
import jsonic from 'jsonic';
import { create } from 'zustand';

import { ExtendedJSONSchema, JSONRPCResponse } from '../../shared/types/api.js';
import { calculateEffectiveTokens } from '../../shared/utils/message-processing.js';
import { AgentId, Message, MessageType, Participant } from '../components/types';
import { getApiUrl } from '../config/api';
import { agentKeys } from '../hooks/useAgents';
import { userContextService } from '../services/user-context';
import { simplifyMimeType } from '../utils/mimeTypes';
import api from '../services/api';
import { useAgentStore } from './agentStore';
import { useChatStateStore } from './chatStateStore';

interface MessageState {
  // Track active streams by chat ID
  activeStreams: Set<string>;

  // Actions
  startStream: (chatId: string) => void;
  stopStream: (chatId: string) => void;
  isStreaming: (chatId: string) => boolean;
  sendMessage: (options: Message) => Promise<void>;
  triggerAIResponse: (chatId: string, lastUserMessage: string, from?: Participant) => Promise<void>;
  buildModelRequestForExport: (chatId: string, agentId: string) => Promise<any>;

  // Variable management for context optimization
  replaceWithVariableValue: (data: any, chatId: string, schema?: ExtendedJSONSchema) => any;
}

// Simple think tag filter
const filterThinkTags = (content: string): string => {
  if (!content) return content;

  // Remove all complete think blocks
  let filtered = content.replace(/<think>[\s\S]*?<\/think>/g, '');

  // Remove incomplete think blocks (everything from <think> to end if no closing tag)
  const thinkStart = filtered.indexOf('<think>');
  if (thinkStart !== -1) {
    filtered = filtered.substring(0, thinkStart);
  }

  return filtered;
};

// Build system prompt with agent description, tools, and user context
const buildSystemPrompt = (
  agentDescription: string,
  toolDescriptions: string,
  contextString: string,
  userMessages: Message[]
): string => {
  // Global system prompt with critical instructions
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

  // Enhance the system prompt with all user requests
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

// Show desktop notification for completed chat responses (inactive chats only)
const showNotificationIfNeeded = async (targetChatId: string): Promise<void> => {
  console.log('🔔 [NOTIFICATION] Checking notification for chat:', targetChatId);
  try {
    if (api.getEnvironmentInfo().isElectron) {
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

          await api.showNotification(
            `💬 ${chatTitle}`, `🔔 New Message: ${messagePreview}`, false);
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

function describeSchema(schema: any, isArray: boolean = false): string {
  if (!schema || typeof schema !== 'object') return '';

  let description = '';

  if (schema.type === 'object' && schema.properties) {
    const props = Object.entries(schema.properties).map(([name, prop]: [string, any]) => {
      const isRequired = schema.required?.includes(name);
      const propDesc = prop.description ? ` - ${prop.description}` : '';
      const typeInfo =
        prop.type === 'array' && prop.items ? `array of ${prop.items.type || 'items'}` : prop.type;
      return `${name} (${typeInfo})${isRequired ? '' : '?'}${propDesc}`;
    });

    if (props.length > 0) {
      description = props.map(p => `    • ${p}`).join('\n');
    }
  } else if (schema.type === 'array' && schema.items) {
    description = `Array of: ${describeSchema(schema.items, true)}`;
  }

  return description;
}

// Build optimized model request with context optimization

// Helper function to get tool descriptions for an agent using REST API
const getAgentToolDescriptions = async (agentId: string): Promise<string> => {
  try {
    // Define system tools at the top
    const systemTools = ['conversation_complete', 'prompt_user', 'delegate'];

    // Get the agent from the agentStore first (it's already loaded)
    const agentStore = useAgentStore.getState();
    const agent = agentStore.agents.find(a => a.id === agentId);

    if (!agent) {
      console.log('Agent not found:', agentId);
      return 'No tools available';
    }

    const agentToolIds = agent.toolIds || [];
    const allRequiredTools = [...new Set([...agentToolIds, ...systemTools])];

    console.log('🔍 [AGENT DEBUG] Agent found:', {
      id: agent.id,
      name: agent.name,
      toolIds: agent.toolIds,
      totalToolIds: agent.toolIds?.length || 0
    });
    console.log('🔍 [AGENT DEBUG] System tools being added:', systemTools);
    console.log('🔍 [AGENT DEBUG] All required tools:', allRequiredTools);

    // Use REST API directly - works in both Electron and web
    const response = await fetch(getApiUrl('/user/tools'), {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const allToolsResponse = await response.json();

    console.log('🔍 [TOOL DEBUG] All tools from API:', allToolsResponse.tools?.map(t => t.id) || []);
    console.log('🔍 [TOOL DEBUG] Agent required tools:', allRequiredTools);

    // Filter tools for this agent including system tools
    const agentTools =
      allToolsResponse.tools?.filter(tool => allRequiredTools.includes(tool.id)) || [];

    console.log('🔍 [TOOL DEBUG] Filtered agent tools:', agentTools.map(t => t.id));
    console.log('🔍 [TOOL DEBUG] Missing tools:', allRequiredTools.filter(id => !agentTools.find(t => t.id === id)));

    // Build tool descriptions with schema information
    const toolDescriptions = agentTools.map(tool => {
      // IMPORTANT: Use tool.id (the executable name) not tool.name (display name)
      // The model must call tools using the exact ID that matches our auto-execute settings
      let description = `${tool.id} - ${tool.description || 'No description'}`;

      // Add input parameters with descriptions if available
      if (tool.inputSchema?.properties) {
        const params = Object.entries(tool.inputSchema.properties).map(
          ([name, prop]: [string, any]) => {
            const isRequired = tool.inputSchema.required?.includes(name);
            const paramDesc = prop.description ? ` - ${prop.description}` : '';
            return `${name} (${prop.type})${isRequired ? '' : '?'}${paramDesc}`;
          }
        );
        if (params.length > 0) {
          description += `\\n  Parameters:\\n${params.map((p: string) => `    • ${p}`).join('\\n')}`;
        }
      }

      return description;
    });

    const result = toolDescriptions.join('\\n\\n') || 'No tools available';
    return result;
  } catch (error) {
    console.error('Failed to get agent tool descriptions:', error);
    // Fallback to basic tool list if API fails
    const agentStore = useAgentStore.getState();
    const agent = agentStore.agents.find(a => a.id === agentId);
    const systemTools = ['conversation_complete', 'prompt_user', 'delegate'];
    const agentToolIds = agent?.toolIds || [];
    const allRequiredTools = [...new Set([...agentToolIds, ...systemTools])];

    if (allRequiredTools.length > 0) {
      return allRequiredTools.map(id => `${id} - Tool available`).join('\\n\\n');
    }
    return 'No tools available';
  }
};

const buildModelRequest = async (
  messages: Message[],
  systemPrompt: string,
  model: string,
  chatId: string,
  agentId: string
) => {
  // The backend already builds the complete system prompt with /nothink, tool descriptions,
  // and all critical instructions via buildSystemPrompt method.
  // We need to enhance it with the user's last request.

  // Find all user messages to provide complete context for instruction following
  const userMessages = messages.filter(msg => msg.from?.id === 'user');
  const aggregatedUserRequests = userMessages
    .map((msg, index) => `${index + 1}. ${msg.content}`)
    .join('\n');

  // Enhance the system prompt with all user requests
  let enhancedSystemPrompt = systemPrompt;
  if (userMessages.length > 0) {
    enhancedSystemPrompt = `${systemPrompt}

USER INSTRUCTION HISTORY (prioritize the most recent):
${aggregatedUserRequests}

Remember to follow ALL user instructions above, with priority on the most recent request. Always refer to this complete instruction history when using tools or providing responses.`;
  }

  console.log('🔧 [SYSTEM PROMPT DEBUG] Using enhanced system prompt:', {
    promptLength: enhancedSystemPrompt.length,
    hasNothink: enhancedSystemPrompt.includes('/nothink'),
    hasTools: enhancedSystemPrompt.includes('Available tools:'),
    hasUserHistory: enhancedSystemPrompt.includes('USER INSTRUCTION HISTORY'),
    userMessageCount: userMessages.length,
    mostRecentRequest:
      userMessages.length > 0
        ? userMessages[userMessages.length - 1].content?.substring(0, 100) + '...'
        : 'None',
  });

  // Get current chat context for variable substitution
  const chat = useChatStateStore.getState().chats.find(c => c.id === chatId);
  const contextVariables = chat?.contextVariables || {};

  // Convert messages to Ollama format with variable substitution
  // Need to process messages sequentially due to async schema lookup
  const ollamaMessages = [];
  for (const msg of messages) {
    const originalRole = msg.from?.id || 'user';

    // Set role for Ollama - tool results should be from assistant with prefix
    let role: 'user' | 'system' | 'assistant' = 'user';
    if (msg.type === 'tool') {
      role = 'assistant'; // Tool results come from assistant
    } else if (originalRole === 'executive-assistant-default' || originalRole === 'assistant') {
      role = 'assistant';
    } else if (originalRole === 'user') {
      role = 'user';
    }

    // Get message content (including tool results)
    let content = msg.content || '';

    // Handle tool execution results - convert structuredContent fields to variables
    if (msg.type === 'tool' && msg.content) {
      try {
        const toolResponse: JSONRPCResponse = jsonic(msg.content);
        console.log('🔧 [buildModelRequest] Tool response:', toolResponse);

        // Handle MCP format: extract content from result and replace with variables
        // Use type-safe approach to handle success vs error responses
        if ('result' in toolResponse && toolResponse.result) {
          // Success response - cast to CallToolResult
          const result = toolResponse.result as CallToolResult;

          if (!result.isError) {
            if (result.structuredContent) {
              // Get tool schema if available from metadata
              let outputSchema: ExtendedJSONSchema | undefined;
              const toolName = (result as any)._meta?.toolName;
              if (toolName && api.getEnvironmentInfo().isElectron) {
                try {
                  const toolsResponse = await api.getUserTools();
                  const tool = toolsResponse.tools?.find((t: any) => t.id === toolName);
                  outputSchema = tool?.outputSchema;
                } catch (error) {
                  console.warn('Failed to get tool schema:', error);
                }
              }

              // Process structured content and convert to variables based on schema
              const { replaceWithVariableValue } = useMessageStore.getState();
              let processedContent = result.structuredContent;

              // Helper function to recursively apply mimeType simplification
              const simplifyMimeTypesInData = (data: any): any => {
                if (Array.isArray(data)) {
                  return data.map(item => simplifyMimeTypesInData(item));
                } else if (data && typeof data === 'object') {
                  const result = { ...data };
                  // Apply mimeType simplification if this object has mimeType
                  if (result.mimeType && typeof result.mimeType === 'string') {
                    result.mimeType = simplifyMimeType(result.mimeType);
                  }
                  // Recursively process nested objects
                  for (const [key, value] of Object.entries(result)) {
                    if (key !== 'mimeType') {
                      // Skip mimeType since we already processed it
                      result[key] = simplifyMimeTypesInData(value);
                    }
                  }
                  return result;
                }
                return data;
              };

              // Apply mimeType simplification recursively
              processedContent = simplifyMimeTypesInData(processedContent);

              const optimizedStructuredContent = replaceWithVariableValue(
                processedContent,
                chatId,
                outputSchema
              );
              const toolResultContent = JSON.stringify(optimizedStructuredContent, null, 2);
              content = toolResultContent;
              console.log(
                `🔧 Context optimization: Processed structured content for chat ${chatId} with schema:`,
                !!outputSchema
              );
            } else if (result.content && result.content.length > 0) {
              // Fall back to text content if no structured content
              const textContents = result.content
                .filter(c => c.type === 'text')
                .map(c => (c as TextContent).text)
                .join('\n');
              content = textContents || content;
              console.log(`🔧 Context optimization: Using text content for chat ${chatId}`);
            }
          } else {
            // Error case - extract error message from content
            if (result.content && result.content.length > 0) {
              const errorText = result.content
                .filter(c => c.type === 'text')
                .map(c => (c as TextContent).text)
                .join('\n');
              content = errorText || content;
            }
            console.log('🔧 [buildModelRequest] Tool execution error, using error content');
          }
        } else if ('error' in toolResponse) {
          // JSON-RPC error response
          content = `Error: ${toolResponse.error.message}`;
          console.log('🔧 [buildModelRequest] JSON-RPC error, using error message');
        }
      } catch (parseError) {
        console.warn('Failed to parse tool response:', parseError);
        // Keep original content if parsing fails
      }
    }

    // Tool messages use assistant role but no prefix needed
    // (prefix was removed per user request)

    ollamaMessages.push({
      role,
      content,
    });
  }

  // Add enhanced system prompt as the first message
  const messagesWithSystem = [
    {
      role: 'system' as const,
      content: enhancedSystemPrompt,
    },
    ...ollamaMessages,
  ];
  console.log(messagesWithSystem);
  return {
    model,
    messages: messagesWithSystem,
    stream: true,
    options: {},
  };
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
    console.log(`🚫 [STREAM-BLOCKED] Chat ${chatId} is already streaming, blocking new request`);
    return;
  }
  console.log(`🚀 [STREAM-START] Starting stream for chat ${chatId}`);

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

    // Get chat messages for context
    const chat = useChatStateStore.getState().chats.find(c => c.id === chatId);
    if (!chat) {
      throw new Error(`Chat ${chatId} not found`);
    }

    // Get user context (timezone, location, current time)
    console.log(`🌍 [USER-CONTEXT] Getting user context for chat ${chatId}...`);
    const userContext = await userContextService.getUserContext();
    console.log(`✅ [USER-CONTEXT] User context loaded successfully`);
    const contextString = userContextService.formatForSystemPrompt(userContext);

    // Get tool descriptions BEFORE starting stream - critical for proper tool calling
    console.log(`🔧 [TOOL-LOAD] Loading tool descriptions for agent ${currentAgentId}...`);
    let toolDescriptions;
    try {
      toolDescriptions = await getAgentToolDescriptions(currentAgentId);
      console.log('✅ [TOOL-LOAD] Tool descriptions loaded successfully, now starting stream');
      console.log('Available tools:', toolDescriptions.split('\\n\\n').map(t => t.split(' - ')[0]).join(', '));
    } catch (toolError) {
      console.error('❌ Failed to load tool descriptions:', toolError);
      throw new Error(`System not ready: ${toolError instanceof Error ? toolError.message : 'Tool registry unavailable'}. Please wait for the system to fully initialize before sending messages.`);
    }

    // Start streaming ONLY after tools are loaded
    startStream(chatId);

    // Use agent's description and build complete system prompt
    const agentDescription = currentAgent?.description || 'You are a helpful AI assistant.';
    const model = currentAgent?.model || 'qwen3:latest';

    // Prepare request
    let filteredMessages = chat.messages.filter(m => !m.isLoading); // Exclude loading message

    // Find all user messages to provide complete context for instruction following
    const userMessages = filteredMessages.filter(msg => msg.from?.id === 'user');

    // Build system prompt using shared method
    const systemPrompt = buildSystemPrompt(agentDescription, toolDescriptions, contextString, userMessages);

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

    // Build optimized model request with context optimization
    const modelRequest = await buildModelRequest(
      filteredMessages,
      systemPrompt,
      model,
      chatId,
      currentAgentId
    );

    const params = {
      modelRequest,
      agentId: currentAgentId,
      userId: 'default-user',
      chatId,
    };

    // Call backend using REST API with streaming (works in both Electron and browser)
    try {
      console.log('🚀 [REST API] Sending streaming request to:', getApiUrl(`/agents/${currentAgentId}/send`));
      console.log('🚀 [REST API] Request params:', params);
      console.log(`🔍 [REST API] About to make fetch request for chat ${chatId}`);

      const response = await fetch(getApiUrl(`/agents/${currentAgentId}/send`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
          'x-streaming': 'true',
        },
        body: JSON.stringify(params),
      });

      console.log('📡 [REST API] Response status:', response.status);
      console.log('📡 [REST API] Response headers:', Object.fromEntries(response.headers.entries()));

      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ [REST API] Error response:', errorText);
        throw new Error(`HTTP error! status: ${response.status} - ${errorText}`);
      }

      // Handle Server-Sent Events directly from the response body
      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        console.log('✅ Starting to read streaming response');

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value);
          buffer += chunk;

          // Process Server-Sent Events
          const lines = buffer.split('\n');
          buffer = lines.pop() || ''; // Keep incomplete line in buffer

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.slice(6));
                // Use the same handler function that was set up for electronAPI
                if (window.handleStreamData) {
                  try {
                    const result = (window as any).handleStreamData({ ...data, chatId });
                    if (result && typeof result.catch === 'function') {
                      result.catch((error: any) => {
                        console.error('Error in handleStreamData:', error);
                      });
                    }
                  } catch (error) {
                    console.error('Error in handleStreamData:', error);
                  }
                }
              } catch (e) {
                console.warn('Failed to parse SSE data:', line, e);
              }
            }
          }
        }

        console.log('✅ Streaming response completed');
      }
    } catch (fetchError) {
      console.error('❌ Failed to send streaming request:', fetchError);
      throw fetchError;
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
    
    // Note: Stream cancellation on backend is not implemented and not needed
    // Streams will close naturally when complete or on page refresh
    console.debug(`[messageStore] Stopped tracking stream for chat ${chatId}`);
  },

  isStreaming: (chatId: string) => {
    return get().activeStreams.has(chatId);
  },

  // Export helper - build model request for export without sending
  buildModelRequestForExport: async (chatId: string, agentId: string) => {
    const get = useMessageStore.getState;
    const chatState = useChatStateStore.getState();
    const agentStore = useAgentStore.getState();

    // Find the chat and agent
    const currentChat = chatState.chats.find(c => c.id === chatId);
    const currentAgent = agentStore.agents.find(a => a.id === agentId);

    if (!currentChat || !currentAgent) {
      throw new Error('Chat or agent not found');
    }

    // Get user context (timezone, location, current time)
    const userContext = await userContextService.getUserContext();
    const contextString = userContextService.formatForSystemPrompt(userContext);

    // Get tool descriptions first
    const toolDescriptions = await getAgentToolDescriptions(agentId);

    // Use agent's description and build complete system prompt
    const agentDescription = currentAgent?.description || 'You are a helpful AI assistant.';
    const model = currentAgent?.model || 'qwen3:latest';

    // Prepare request - use the chat's messages
    const filteredMessages = currentChat.messages.filter(m => !m.isLoading);

    // Find all user messages to provide complete context for instruction following
    const userMessages = filteredMessages.filter(msg => msg.from?.id === 'user');

    // Build system prompt using shared method
    const systemPrompt = buildSystemPrompt(agentDescription, toolDescriptions, contextString, userMessages);

    // Build and return the model request
    return await buildModelRequest(filteredMessages, systemPrompt, model, chatId, agentId);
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

  triggerAIResponse: async (chatId: string, lastUserMessage: string, from?: Participant) => {
    // Get the current chat
    const currentChat = useChatStateStore.getState().chats.find(c => c.id === chatId);
    if (!currentChat) {
      console.error('Chat not found for triggerAIResponse:', chatId);
      return;
    }

    // Create proper participants
    const userParticipant: Participant = from || { name: 'User', id: 'user' };
    const assistantParticipant: Participant = {
      name: 'Assistant',
      id: (currentChat.agentId || 'executive-assistant-default') as AgentId,
    };

    try {
      console.log('🤖 [TRIGGER-AI] Triggering AI response without adding user message');
      await streamMessage(chatId, lastUserMessage, userParticipant, assistantParticipant);
    } catch (error) {
      console.error('Failed to trigger AI response:', error);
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

  // Variable management for context optimization with x-type support
  // Supports x-type field in JSON schemas:
  // - "id": Convert to variable (for IDs, references, etc.)
  // - "url": Convert to variable (for URLs, links, etc.)
  // - "plaintext": Keep as plaintext (for readable text, names, etc.)
  // - undefined/missing: Convert to variable (default behavior for backward compatibility)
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

          // Only create variables for fields marked as 'id' or 'url', or if no schema is provided (default behavior)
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

// Setup stream handler when needed
let streamHandlerSetup = false;
const setupStreamHandler = () => {
  if (streamHandlerSetup) return;

  if (typeof window !== 'undefined') {
    streamHandlerSetup = true;

    // Set up EventSource for Server-Sent Events (works in both browser and Electron)
    // Note: We'll create EventSource connections dynamically per chat when needed
    // For now, set up a global handler that can process streaming data from any source

    // Function to handle streaming data (common logic for both EventSource and electronAPI)
    const handleStreamData = async (data: { text: string; done: boolean; chatId: string }) => {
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

            // Debug logging to help identify the issue
            console.log('🔍 [STREAM DEBUG]', {
              chatId: data.chatId,
              newTextLength: data.text.length,
              newText: data.text.substring(0, 50) + '...',
              totalContentLength: newContent.length,
              displayContentLength: displayContent.length,
              displayContent: displayContent.substring(0, 100) + '...',
            });

            updatedMessages[lastMessageIndex] = {
              ...updatedMessages[lastMessageIndex],
              content: displayContent,
              rawContent: newContent,
              isLoading: false,
            };

            // Use proper backend-synced update instead of direct state manipulation
            const finalMessage = updatedMessages[lastMessageIndex];
            if (!finalMessage?.isLoading) {
              // Streaming is complete, persist final message to backend
              await useChatStateStore.getState().updateMessageInChat(data.chatId, lastMessageIndex, {
                content: displayContent,
                rawContent: newContent,
                isLoading: false,
              });
            } else {
              // During streaming, update local state only (for real-time UI updates)
              // Final persistence will happen when isLoading becomes false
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
    };

    // Set up EventSource for browser/web environments (REST API streaming)
    // Store active EventSource connections per chat
    const eventSources = new Map<string, EventSource>();

    // Function to create EventSource connection for a specific chat
    const createEventSourceForChat = (chatId: string) => {
      if (eventSources.has(chatId)) {
        eventSources.get(chatId)?.close();
      }

      const eventSource = new EventSource(getApiUrl(`/api/stream/${chatId}`));

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          handleStreamData({ ...data, chatId }).catch((error: any) => {
            console.error('Error in handleStreamData from EventSource:', error);
          });
        } catch (error) {
          console.warn('Failed to parse EventSource data:', error);
        }
      };

      eventSource.onerror = (error) => {
        console.error('EventSource error for chat', chatId, ':', error);
        eventSource.close();
        eventSources.delete(chatId);
      };

      eventSources.set(chatId, eventSource);
    };

    // Export the handleStreamData function so it can be used by both REST API and electronAPI
    (window as any).handleStreamData = handleStreamData;

    // Note: Chat streaming is now handled via EventSource in setupStreamListener
    // The unified API service handles the appropriate transport automatically

    // Export function to start streaming for a specific chat (for EventSource approach)
    (window as any).startStreamForChat = createEventSourceForChat;

    // Export function to stop streaming for a specific chat  
    (window as any).stopStreamForChat = (chatId: string) => {
      const eventSource = eventSources.get(chatId);
      if (eventSource) {
        eventSource.close();
        eventSources.delete(chatId);
      }
    };
  }
};
