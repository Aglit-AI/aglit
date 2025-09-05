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
      
      console.log('🔍 [BACKEND DEBUG] Agent Chat Service received agentId:', agentId);
      console.log('🔍 [BACKEND DEBUG] Request body:', { messages: messages?.length ? `${messages.length} messages` : messages, userId, chatId });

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
            const chatTitle = firstUserMessage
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

      // Check if client wants streaming
      const wantsStreaming =
        req.headers.accept?.includes('text/event-stream') || req.headers['x-streaming'] === 'true';

      // Debug: Log received messages to see if tool results are included

      if (wantsStreaming) {
        // Handle streaming requests directly
        return await this.handleStreamingResponse(req, res, messages, agentId);
      } else {
        // Handle non-streaming requests using Vercel AI SDK
        return await this.handleStreamTextResponse(req, res, messages, agentId);
      }
    } catch (error) {
      console.error('Agent send error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  // New method using Vercel AI SDK's streamText
  private async handleStreamTextResponse(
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

    // Create Ollama instance
    const ollama = createOllama({
      baseURL: 'http://localhost:11434/api',
    });

    try {
      // Convert participant-based messages to role-based for Vercel AI SDK
      const convertedMessages: CoreMessage[] = messages.map(msg => ({
        role: msg.from?.id || 'user',
        content: msg.content || '',
      })) as CoreMessage[];

      const result = await streamText({
        model: ollama(modelConfig.id) as any,
        messages: convertedMessages,
        // tools doesn't seem to work as an arg
        temperature: modelConfig.options?.temperature || 0.1,
        topP: modelConfig.options?.top_p,
        headers: {
          keep_alive: '24h',
        }
        // Note: top_k, max_tokens, frequency_penalty, presence_penalty are not supported by Vercel AI SDK streamText
        // These would need to be passed through the model provider directly
      });

      // Return response with Vercel AI SDK's native tool calls
      const toolCalls = await result.toolCalls;

      return res.json({
        success: true,
        content: 'Response generated successfully',
        toolCalls: toolCalls?.map(call => ({
          name: call.toolName,
          arguments: (call as any).args || (call as any).arguments || {},
        })),
      });
    } catch (error) {
      console.error(`🔧 StreamText error:`, error);
      throw error;
    }
  }

  // Helper function to format tools for Vercel AI SDK
  private formatToolsForAI(tools: any[]): Record<string, any> {
    const toolSet: Record<string, any> = {};
    tools.forEach(tool => {
      toolSet[tool.id] = {
        type: 'function' as const,
        name: tool.id,
        description: tool.description,
        parameters: tool.inputSchema || {},
      };
    });
    return toolSet;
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

Available tools (ONLY use these exact tool names):
${toolDescriptions}

Example format:
I'll start by searching in drive.
\`\`\`tool_call
{"name":"exact_tool_name_from_above","arguments":{"param1":"value1","param2":"value2"}}
\`\`\`
`;
    const { chatId } = req.body;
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

    // Prepare messages for Ollama chat API - format for chat completion
    // Convert participant-based messages to role-based for Ollama
    const ollama_messages = messages.map(msg => ({
      role: msg.from?.id || 'user',
      content: msg.content || '',
    }));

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
    const estimatedTokens = Math.ceil(totalContentLength / 4); // Rough estimation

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

      console.error(`🔧 [${streamId}] Streaming failed:`, streamError);
      if (!res.writableEnded) {
        const errorData = JSON.stringify({
          text: 'Sorry, I encountered an error while processing your request. Please try again.',
          done: true,
          chatId,
          error: streamError instanceof Error ? streamError.message : 'Unknown error',
        });
        res.write(`data: ${errorData}\n\n`);
        res.end();
      }
    }
  }
}
