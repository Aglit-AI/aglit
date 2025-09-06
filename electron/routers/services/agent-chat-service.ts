import { Request, Response } from 'express';
import { streamText, type CoreMessage } from 'ai';
import { createOllama } from 'ollama-ai-provider';

import { AgentManagementService } from './agent-management-service.js';
import { ModelManagementService } from './model-management-service.js';
import { Message } from '../../../shared/types/message-types.js';

export class AgentChatService {
  private modelManagementService: ModelManagementService;
  private activeStreams: Map<string, AbortController> = new Map();

  constructor(
    private toolRegistry: any,
    private chatService: any,
    private agentManagementService: AgentManagementService
  ) {
    this.modelManagementService = new ModelManagementService();
  }

  // Method to cancel a stream for a specific chat
  cancelStream(chatId: string): boolean {
    const controller = this.activeStreams.get(chatId);
    if (controller) {
      console.log(`🛑 Cancelling stream for chat ${chatId}`);
      controller.abort();
      this.activeStreams.delete(chatId);
      return true;
    }
    return false;
  }

  // Method to cancel all active streams
  cancelAllStreams(): number {
    let cancelled = 0;
    for (const [chatId, controller] of this.activeStreams.entries()) {
      console.log(`🛑 Cancelling stream for chat ${chatId}`);
      controller.abort();
      cancelled++;
    }
    this.activeStreams.clear();
    return cancelled;
  }

  async sendMessage(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      const { messages, userId, chatId }: { messages: Message[], userId: string, chatId: string } = req.body;


      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Invalid messages array',
        });
      }

      if (!userId) {
        return res.status(400).json({
          success: false,
          error: 'userId is required',
        });
      }

      // Ensure chat exists - create if it doesn't
      if (chatId) {
        try {
          const existingChat = await this.chatService.getChat(userId, chatId);
          if (!existingChat) {
            console.log(`🔄 Chat ${chatId} not found, creating it manually for user ${userId}`);
            // Manually create chat entry with specific chatId to avoid ID mismatch
            const firstUserMessage = messages.find(m => m.from?.id === 'user');
            const chatTitle = firstUserMessage && typeof firstUserMessage.content === 'string'
              ? firstUserMessage.content.substring(0, 50).replace(/\s+/g, ' ').trim() +
              (firstUserMessage.content.length > 50 ? '...' : '')
              : 'New Chat';

            const newChat = {
              id: chatId,
              title: chatTitle,
              messages: [],
              createdAt: new Date(),
              updatedAt: new Date(),
              userId,
            };

            // Add directly to ChatService internal map (temporary fix)
            const key = `${userId}:${chatId}`;
            (this.chatService as any).chats.set(key, newChat);
            console.log(`✅ Manually created chat ${chatId} for user ${userId}`);
          }
        } catch (error) {
          console.error(`❌ Failed to ensure chat exists:`, error);
          // Continue anyway - let the downstream error handling deal with it
        }
      }

      // Always use streaming
      return await this.handleStreamingResponse(req, res, messages, agentId);
    } catch (error) {
      console.error('Agent send error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async handleStreamingResponse(
    req: Request,
    res: Response,
    messages: any[],
    agentId: string
  ) {
    // Look up agent and model configuration
    const agentConfig = await this.agentManagementService.getAgent(agentId);
    if (!agentConfig) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const modelId = agentConfig.model || this.modelManagementService.getDefaultModelId();
    const modelConfig = await this.modelManagementService.getModel(modelId);
    if (!modelConfig) {
      throw new Error(`Model ${modelId} not found`);
    }

    const agentDescription = agentConfig.description || 'You are a helpful AI assistant.';


    // Build system prompt with agent description and tool instructions
    const agenttoolIds = agentConfig.toolIds || [];
    const allTools = this.toolRegistry.getAllTools();
    const systemTools = ['conversation_complete', 'prompt_user'];
    const allRequiredTools = [...new Set([...agenttoolIds, ...systemTools])];
    const agentToolsList = allTools.filter((tool: any) => allRequiredTools.includes(tool.id));

    const toolDescriptions = agentToolsList
      .map((tool: any) => {
        const params = tool.inputSchema?.properties
          ? Object.entries(tool.inputSchema.properties)
            .map(
              ([key, value]: [string, any]) =>
                `${key}: ${value.description || value.type || 'string'}`
            )
            .join(', ')
          : '';
        return `${tool.id}(${params}) - ${tool.description}`;
      })
      .join('\n');

    const systemPrompt = `${agentDescription}
/nothink

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need.

CRITICAL: Avoid asking the user for help as much as possible. If one tool doesn't give the necessary information, try another tool WITHOUT asking the user for help.

CRITICAL: Use as few tools as possible. If you already have the information you need, don't request another tool to give that information. You MUST NOT HALLUCINATE TOOL INPUTS!!! i.e. don't assume a folder exists or that a file exists.

CRITICAL: Each response must include at least one tool call.

CRITICAL: Tool responses use preview format for long content: "Preview text...\${VAR_1}"
- The preview shows you what the content is, the variable contains the full data
- When you see "Resume for John...\${VAR_1}", you have the complete resume content
- Variables are automatically expanded - you can work with the full content immediately
- Don't re-request data that's already in variables

Available tools (ONLY use these exact tool names):
${toolDescriptions}

Example format:
I'll start by searching in drive.
\`\`\`tool_call
{"name":"exact_tool_name_from_above","arguments":{"param1":"value1","param2":"value2"}}
\`\`\`
`;
    const { chatId, userId } = req.body;
    const streamId = `stream_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    // Create abort controller for this stream
    const abortController = new AbortController();
    if (chatId) {
      // Cancel any existing stream for this chat
      this.cancelStream(chatId);
      // Store new controller
      this.activeStreams.set(chatId, abortController);
    }

    // Set up SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control',
    });

    // Clean up controller when client disconnects
    req.on('close', () => {
      if (chatId) {
        this.cancelStream(chatId);
      }
    });

    // Filter messages to only include from latest startChatFromHere flag
    let messagesToProcess = messages;

    // Find the latest message with startChatFromHere flag
    let latestSummaryIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].startChatFromHere) {
        latestSummaryIndex = i;
        break;
      }
    }
    if (latestSummaryIndex !== -1) {
      messagesToProcess = messages.slice(latestSummaryIndex);
      console.log(`🔄 [CONTEXT FILTER] Found startChatFromHere at index ${latestSummaryIndex}, using ${messagesToProcess.length} messages instead of ${messages.length}`);
    }

    // Get current chat for variable substitution
    let currentChat: any = undefined;
    if (chatId) {
      try {
        currentChat = await this.chatService.getChat(userId, chatId);
      } catch (error) {
        console.warn('Could not get chat for variable substitution:', error);
      }
    }

    // Prepare messages for Ollama chat API - format for chat completion
    // Convert participant-based messages to role-based for Ollama
    const ollama_messages = messagesToProcess.map((msg: any) => {
      let originalRole = msg.from?.id || 'user';
      let role = originalRole;

      // Normalize roles for Ollama (same logic as non-streaming)
      if (role === 'system') {
        role = 'user'; // Map system messages to user role so AI treats them as context
      } else if (role.includes('assistant') || role === 'executive-assistant-default') {
        role = 'assistant';
      } else {
        role = 'user';
      }

      // Handle tool messages differently - ONLY use forModel data for tools
      let content = '';
      
      if (msg.type === 'tool') {
        console.log(`🔧 [TOOL MESSAGE] Processing tool message, ignoring original content`);
        // For tool messages, start with empty content and ONLY add forModel data
        content = '';
      } else {
        // For non-tool messages, use original content with variable substitution
        content = msg.content || '';
        if (currentChat && this.toolRegistry.getContextMiddleware()) {
          content = this.toolRegistry.getContextMiddleware()!.substituteVariables(content, currentChat);
        }
      }

      // Process toolExecutions for data.forModel
      if (msg.toolExecutions && Array.isArray(msg.toolExecutions)) {
        console.log(`🔧 [TOOL PROCESSING] Processing ${msg.toolExecutions.length} tool executions for message`);

        for (const toolExecution of msg.toolExecutions) {
          if (toolExecution.success && toolExecution.data?.forModel) {
            let forModelData = typeof toolExecution.data.forModel === 'string'
              ? toolExecution.data.forModel
              : JSON.stringify(toolExecution.data.forModel, null, 2);

            // CRITICAL: Substitute variables in forModel data so model gets actual content
            if (currentChat && this.toolRegistry.getContextMiddleware()) {
              const substitutedData = this.toolRegistry.getContextMiddleware()!.substituteVariables(forModelData, currentChat);
              console.log(`🔧 [VARIABLE SUBSTITUTION] Original: ${forModelData.length} chars, Substituted: ${substitutedData.length} chars`);
              forModelData = substitutedData;
            }

            content += `\n\nTool Execution Result:\n${forModelData}`;
            console.log(`✅ [TOOL PROCESSING] Added forModel data from tool execution:`, {
              executionId: toolExecution.executionId,
              dataLength: forModelData.length,
              hasVariables: forModelData.includes('${'),
            });
          } else if (msg.toolExecutions.length > 0) {
            console.log(`⚠️ [TOOL PROCESSING] Skipping tool execution:`, {
              success: toolExecution.success,
              hasForModel: !!toolExecution.data?.forModel,
              executionId: toolExecution.executionId
            });
          }
        }
      }

      // Check if the message content itself is a tool execution response
      if (msg.type === 'tool' && msg.content) {
        console.log(`🔧 [TOOL CONTENT] Processing tool message content: ${msg.content.length} chars`);
        try {
          const toolResponse = JSON.parse(msg.content);
          console.log(`🔧 [TOOL CONTENT] Parsed tool response:`, {
            success: toolResponse.success,
            hasForModel: !!toolResponse.data?.forModel,
            hasForUI: !!toolResponse.data?.forUI,
            forModelType: Array.isArray(toolResponse.data?.forModel) ? `array[${toolResponse.data.forModel.length}]` : typeof toolResponse.data?.forModel,
            forUIType: Array.isArray(toolResponse.data?.forUI) ? `array[${toolResponse.data.forUI.length}]` : typeof toolResponse.data?.forUI
          });
          
          if (toolResponse.success && toolResponse.data?.forModel) {
            let forModelData = typeof toolResponse.data.forModel === 'string'
              ? toolResponse.data.forModel
              : JSON.stringify(toolResponse.data.forModel, null, 2);

            console.log(`🔧 [TOOL CONTENT] ForModel data before substitution: ${forModelData.substring(0, 200)}...`);

            // CRITICAL: Substitute variables in forModel data so model gets actual content
            if (currentChat && this.toolRegistry.getContextMiddleware()) {
              const substitutedData = this.toolRegistry.getContextMiddleware()!.substituteVariables(forModelData, currentChat);
              console.log(`🔧 [VARIABLE SUBSTITUTION] Original: ${forModelData.length} chars, Substituted: ${substitutedData.length} chars`);
              forModelData = substitutedData;
            }

            content += `\n\nTool Execution Result:\n${forModelData}`;
            console.log(`✅ [TOOL PROCESSING] Added forModel data from message content:`, {
              executionId: toolResponse.executionId,
              dataLength: forModelData.length,
              success: toolResponse.success
            });
          } else {
            console.log(`⚠️ [TOOL PROCESSING] Tool message has no forModel data or failed - content will be empty`);
          }
        } catch (error) {
          console.log(`⚠️ [TOOL PROCESSING] Could not parse tool response from message content:`, error);
        }
      }

      // Log final content for debugging
      if (msg.type === 'tool') {
        console.log(`🔧 [FINAL TOOL CONTENT] Final content for model (${content.length} chars):`, content.substring(0, 300) + (content.length > 300 ? '...' : ''));
      }

      return {
        role,
        content, // Now includes both original content AND tool execution data
      };
    });

    // Add system prompt as first message
    if (systemPrompt) {
      ollama_messages.unshift({
        role: 'system',
        content: systemPrompt,
      });
    }


    // Log context sizes for debugging
    const systemPromptLength = systemPrompt.length;
    const totalContentLength = ollama_messages.reduce((total, msg) => total + msg.content.length, 0);
    const estimatedInputTokens = Math.ceil(totalContentLength / 4); // Rough estimation

    console.log(`📊 [TOKEN INFO] System prompt: ${systemPromptLength} chars, Total content: ${totalContentLength} chars, Estimated input tokens: ${estimatedInputTokens}, Messages: ${ollama_messages.length} (filtered from ${messages.length})`);
    
    // Log individual message sizes for debugging
    ollama_messages.forEach((msg, index) => {
      if (msg.content.length > 1000) {
        console.log(`📊 [LARGE MESSAGE] Message ${index} (${msg.role}): ${msg.content.length} chars, ~${Math.ceil(msg.content.length / 4)} tokens`);
      }
    });
    
    // Log the actual request being sent to model
    console.log(`📤 [MODEL REQUEST] Sending ${JSON.stringify({
      model: modelConfig.id,
      messages: ollama_messages.map(m => ({ role: m.role, content: m.content.substring(0, 100) + '...' })),
      stream: true
    }).length} chars to model`);

    try {
      // Use direct Ollama API call with concurrent support and abort controller
      const response = await fetch('http://localhost:11434/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelConfig.id,
          messages: ollama_messages,
          stream: true,
          options: {
            temperature: modelConfig.options?.temperature || 0.1,
            top_p: modelConfig.options?.top_p,
            // Type-safe access to Ollama-specific options
            ...(modelConfig.apiType === 'ollama' && {
              top_k: (modelConfig.options as any).top_k,
              keep_alive: (modelConfig.options as any).keep_alive,
              num_predict: (modelConfig.options as any).num_predict || 4096, // Set max tokens for response
            }),
            // Type-safe access to OpenAI-specific options
            ...(modelConfig.apiType === 'openai' && {
              max_tokens: (modelConfig.options as any).max_tokens,
              frequency_penalty: (modelConfig.options as any).frequency_penalty,
              presence_penalty: (modelConfig.options as any).presence_penalty,
            }),
            // Type-safe access to Anthropic-specific options
            ...(modelConfig.apiType === 'anthropic' && {
              max_tokens: (modelConfig.options as any).max_tokens,
            }),
          },
        }),
        signal: abortController.signal,
      });

      if (!response.body) {
        throw new Error('No response body from Ollama');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let fullResponse = '';
      let isComplete = false;

      try {
        while (!isComplete) {
          const { done, value } = await reader.read();

          if (done) {
            isComplete = true;
            break;
          }

          const chunk = decoder.decode(value);
          const lines = chunk.split('\n').filter(line => line.trim());

          for (const line of lines) {
            try {
              const data = JSON.parse(line);
              if (data.message && data.message.content) {
                const content = data.message.content;
                fullResponse += content;

                // Send the chunk to the frontend immediately without filtering
                // Filtering will happen at the frontend level
                const streamData = JSON.stringify({ text: content, done: false, chatId });
                res.write(`data: ${streamData}\n\n`);
              }

              // Check if this chunk indicates completion
              if (data.done) {
                isComplete = true;
              }
            } catch (parseError) {
              console.warn(`🔧 [${streamId}] Failed to parse chunk:`, line);
            }
          }
        }
      } finally {
        reader.releaseLock();
        // Clean up this stream from active streams
        if (chatId) {
          this.activeStreams.delete(chatId);
        }
      }


      // Only end response if no auto-tools were executed (manual approval case)
      if (!res.writableEnded) {
        const doneData = JSON.stringify({ text: '', done: true, chatId });
        res.write(`data: ${doneData}\n\n`);
        res.end();
      }

    } catch (streamError: any) {
      // Clean up active stream
      if (chatId) {
        this.activeStreams.delete(chatId);
      }

      // Handle AbortError (stream was cancelled)
      if (streamError.name === 'AbortError') {
        console.log(`🛑 [${streamId}] Stream was cancelled for chat ${chatId}`);
        if (!res.writableEnded) {
          const cancelledData = JSON.stringify({
            text: '',
            done: true,
            chatId,
            cancelled: true,
          });
          res.write(`data: ${cancelledData}\n\n`);
          res.end();
        }
        return;
      }

      const errorMessage = streamError instanceof Error ? streamError.message : 'Unknown error';
      console.error(`🔧 [${streamId}] Streaming failed:`, errorMessage);
      if (!res.writableEnded) {
        const errorData = JSON.stringify({
          text: `Error: ${errorMessage}`,
          done: true,
          chatId,
          error: errorMessage,
        });
        res.write(`data: ${errorData}\n\n`);
        res.end();
      }
    }
  }

  // Build the model request that gets sent to Ollama
  private async buildModelRequest(agent: any, messages: any[], systemPrompt: string): Promise<any> {
    const modelId = agent.model || this.modelManagementService.getDefaultModelId();
    const modelConfig = await this.modelManagementService.getModel(modelId);
    
    if (!modelConfig) {
      throw new Error(`Model ${modelId} not found`);
    }

    // Process messages exactly like streamChat does
    const messagesToProcess = messages.filter((m: any) => !m.isLoading);
    
    const ollama_messages = messagesToProcess.map((msg: any) => {
      let originalRole = msg.from?.id || 'user';
      let content = msg.content;
      
      // Check if this is a tool message BEFORE we change the role
      // Look for tool message indicators in original message structure
      const isToolMessage = originalRole === 'tool' || msg.type === 'tool' || msg.messageType === 'tool';
      
      // If this is a tool message, parse the content and use ONLY forModel data
      if (isToolMessage) {
        try {
          const parsedContent = JSON.parse(msg.content);
          if (parsedContent?.data?.forModel !== undefined) {
            content = JSON.stringify(parsedContent.data.forModel);
          }
        } catch (e) {
          // If parsing fails, use original content
          console.warn('Failed to parse tool message content:', e);
        }
      }
      
      // Now set the role for Ollama
      let role = originalRole;
      if (originalRole === 'executive-assistant-default' || originalRole === 'assistant') {
        role = 'assistant';
      } else if (originalRole === 'user') {
        role = 'user';
      } else if (isToolMessage) {
        role = 'system'; // Tool messages become system messages for Ollama
      }
      
      return { role, content };
    });

    // Add system prompt if available
    if (systemPrompt) {
      ollama_messages.unshift({
        role: 'system',
        content: systemPrompt
      });
    }

    return {
      model: modelConfig.id,
      messages: ollama_messages,
      stream: true,
      options: {
        temperature: modelConfig.options?.temperature || 0.1,
        top_p: modelConfig.options?.top_p,
        // Type-safe access to Ollama-specific options
        ...(modelConfig.apiType === 'ollama' && {
          top_k: (modelConfig.options as any).top_k,
          keep_alive: (modelConfig.options as any).keep_alive,
          num_predict: (modelConfig.options as any).num_predict || 4096, // Set max tokens for response
        }),
        // Type-safe access to OpenAI-specific options
        ...(modelConfig.apiType === 'openai' && {
          max_tokens: (modelConfig.options as any).max_tokens,
          frequency_penalty: (modelConfig.options as any).frequency_penalty,
          presence_penalty: (modelConfig.options as any).presence_penalty,
        }),
        // Type-safe access to Anthropic-specific options
        ...(modelConfig.apiType === 'anthropic' && {
          max_tokens: (modelConfig.options as any).max_tokens,
        }),
      },
    };
  }

  // Build system prompt for an agent
  private async buildSystemPrompt(agent: any): Promise<string> {
    const agentDescription = agent.description || 'You are a helpful AI assistant.';

    // Build system prompt with agent description and tool instructions
    const agenttoolIds = agent.toolIds || [];
    const allTools = this.toolRegistry.getAllTools();
    const systemTools = ['conversation_complete', 'prompt_user'];
    const allRequiredTools = [...new Set([...agenttoolIds, ...systemTools])];
    const agentToolsList = allTools.filter((tool: any) => allRequiredTools.includes(tool.id));

    // Build tool descriptions for system prompt
    const toolDescriptions = agentToolsList
      .map((tool: any) => {
        const params = tool.inputSchema?.properties
          ? Object.keys(tool.inputSchema.properties)
              .map((key) => key)
              .join(', ')
          : '';
        return `${tool.id}(${params}) - ${tool.description}`;
      })
      .join('\n');

    const systemPrompt = `${agentDescription}
/nothink

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need.

CRITICAL: Avoid asking the user for help as much as possible. If one tool doesn't give the necessary information, try another tool WITHOUT asking the user for help.

CRITICAL: You are a helpful AI assistant.

The user may share content that includes preview format like "Preview text...\\$\{VAR_X\}". When you see this format, the \\$\{VAR_X\} references variables that contain the full content. The preview is just a summary to save context space. Do not ask the user about these variables or try to expand them - they are automatically handled by the system.

Available tools:
${toolDescriptions}`;

    return systemPrompt;
  }

  // Get the exact model request for a chat (for exports)
  public async getRawModelRequest(chatId: string, agentId: string): Promise<any> {
    const agent = await this.agentManagementService.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const chat = await this.chatService.getChat('default-user', chatId);
    if (!chat) {
      throw new Error(`Chat ${chatId} not found`);
    }

    const messages = chat.messages;
    const systemPrompt = await this.buildSystemPrompt(agent);
    
    // Use the exact same method that streamChat uses to build the model request
    return await this.buildModelRequest(agent, messages, systemPrompt);
  }
}
