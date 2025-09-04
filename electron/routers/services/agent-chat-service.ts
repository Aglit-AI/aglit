import { Request, Response } from 'express';
import { streamText } from 'ai';
import { createOllama } from 'ollama-ai-provider';

import { AgentManagementService } from './agent-management-service.js';
import { ModelManagementService } from './model-management-service.js';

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
      const { messages, userId, chatId } = req.body;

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
            const firstUserMessage = messages.find(m => m.role === 'user');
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
      console.log(`🔧 [TOOL-RESULTS-DEBUG] Received ${messages.length} messages:`);
      messages.forEach((msg, i) => {
        console.log(
          `🔧 [TOOL-RESULTS-DEBUG] Message ${i}: role=${msg.role}, isHiddenFromUser=${msg.isHiddenFromUser}, content=${msg.content?.substring(0, 100)}...`
        );
      });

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

    // Get available tools for this agent
    const agentToolIds = agentConfig.toolIds || [];
    const allTools = this.toolRegistry.getAllTools();
    const systemTools = ['conversation_complete', 'prompt_user'];
    const allRequiredTools = [...new Set([...agentToolIds, ...systemTools])];
    const agentToolsList = allTools.filter((tool: any) => allRequiredTools.includes(tool.id));

    // Convert tools to Vercel AI SDK format
    const aiTools = this.formatToolsForAI(agentToolsList);

    // Create Ollama instance
    const ollama = createOllama({
      baseURL: 'http://localhost:11434/api',
    });

    try {
      console.log(`🔧 Using Vercel AI SDK streamText with model: ${modelConfig.id}`);
      console.log('🔧 Tools available:', Object.keys(aiTools));

      const result = await streamText({
        model: ollama(modelConfig.id) as any,
        messages: messages,
        tools: aiTools,
        temperature: modelConfig.options?.temperature || 0.1,
        topP: modelConfig.options?.top_p,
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

When working through complex requests, use <think></think> tags to show your reasoning process. ALWAYS provide a clear one-sentence summary after your thinking to explain what you'll do next that it OUTSIDE of the <think></think> tags. The thinking in the think tags should always be under 100 words. You MUST be short and concise with your thinking but have full plan that ensures tool inputs are properly populated. Be user eccentric. Try to do everything yourself if you can and rarely ask the user for help.

Example format:
<think>
Let me analyze what the user needs... 
I should first check their calendar, then search for contacts.
</think>

I'll search for contacts matching your criteria and check your calendar for availability.

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. 

IMPORTANT: Never end with just thinking tags - always include a response that tells the user what action you're taking and why.

CRITICAL: Use as few tools as possible. If you already have the information you need, don't request another tool to give that information. The tool you select should reflect your thinking process. But you MUST NOT HALLUCINATE TOOL INPUTS!!!

CRITICAL: Each response must include at least one tool call.

Available tools (ONLY use these exact tool names):
${toolDescriptions}

IMPORTANT: To use a tool, format it EXACTLY as a code block like this:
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
    const ollama_messages = messages.map(msg => ({
      role: msg.role,
      content: msg.content,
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
    console.log(`📏 Streaming context sizes: System prompt: ${systemPromptLength} chars, Total content: ${totalContentLength} chars, Est. tokens: ${estimatedTokens}`);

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

      console.log(`🔧 [${streamId}] Stream completed, processing tool calls asynchronously...`);

      // Only end response if no auto-tools were executed (manual approval case)
      if (!res.writableEnded) {
        const doneData = JSON.stringify({ text: '', done: true, chatId });
        res.write(`data: ${doneData}\n\n`);
        res.end();
      }

      console.log(`🔧 [${streamId}] Response completed and sent to client`);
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

  private async handleNonStreamingResponse(
    req: Request,
    res: Response,
    messages: any[],
    agentId: string
  ) {
    // Look up agent and model configuration (same as streaming)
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

When working through complex requests, use <think></think> tags to show your reasoning process. ALWAYS provide a clear one-sentence summary after your thinking to explain what you'll do next that it OUTSIDE of the <think></think> tags. The thinking in the think tags should always be under 100 words. You MUST be short and concise with your thinking but have full plan that ensures tool inputs are properly populated. Do everything for the user. Avoid asking the users questions. Do everything yourself and never ask for user help unless it's impossible.

Example format:
<think>
Let me analyze what the user needs... 
I should first check their calendar, then search for contacts.
</think>

I'll search for contacts matching your criteria and check your calendar for availability.

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. 

IMPORTANT: Never end with just thinking tags - always include a response that tells the user what action you're taking and why.

CRITICAL: Use as few tools as possible. If you already have the information you need, don't request another tool to give that information. The tool you select should reflect your thinking process. But you MUST NOT HALLUCINATE TOOL INPUTS!!!

CRITICAL: Each response must include at least one tool call.

Available tools (ONLY use these exact tool names):
${toolDescriptions}

IMPORTANT: To use a tool, format it EXACTLY as a code block like this:
\`\`\`tool_call
{"name":"exact_tool_name_from_above","arguments":{"param1":"value1","param2":"value2"}}
\`\`\`
`;
    // Prepare messages for the AI model
    const aiMessages = messages.map(msg => ({
      role: msg.role,
      content: msg.content,
    }));

    // Add system prompt if provided
    if (systemPrompt) {
      aiMessages.unshift({
        role: 'system',
        content: systemPrompt,
      });
    }

    console.log(
      `🔧 Non-streaming: Starting AI with ${aiMessages.length} messages and ${agentToolsList.length} tools...`
    );
    console.log(`🔧 Non-streaming model:`, modelConfig.id);

    // Log context sizes for debugging
    const systemPromptLength = systemPrompt.length;
    const totalContentLength = aiMessages.reduce((total, msg) => total + msg.content.length, 0);
    const estimatedTokens = Math.ceil(totalContentLength / 4); // Rough estimation
    console.log(`📏 Context sizes: System prompt: ${systemPromptLength} chars, Total content: ${totalContentLength} chars, Est. tokens: ${estimatedTokens}`);

    // Build prompt from messages for Ollama
    let prompt = '';
    for (const msg of aiMessages) {
      if (msg.role === 'system') {
        prompt += `System: ${msg.content}\n\n`;
      } else if (msg.role === 'user') {
        prompt += `User: ${msg.content}\n\n`;
      } else if (msg.role === 'assistant') {
        prompt += `Assistant: ${msg.content}\n\n`;
      }
    }
    prompt += 'Assistant: ';

    try {
      // Call Ollama directly using fetch
      const response = await fetch('http://localhost:11434/api/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelConfig.id,
          prompt: prompt,
          stream: false,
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
      });

      if (!response.ok) {
        throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
      }

      const result = await response.json();
      const content = result.response;

      console.log(`🔧 Final content:`, content);

      // Check if the response contains tool calls and execute them
      const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
      let match;
      const toolCalls: Array<{ name: string; arguments: any }> = [];

      while ((match = toolCallPattern.exec(content)) !== null) {
        try {
          // Clean up the JSON by removing extra whitespace and newlines
          const jsonStr = match[1].trim().replace(/\n\s*/g, ' ');
          const toolCallData = JSON.parse(jsonStr);

          if (toolCallData.name && toolCallData.arguments) {
            toolCalls.push({
              name: toolCallData.name,
              arguments: toolCallData.arguments,
            });
            console.log(`🔧 Found tool call: ${toolCallData.name}`, toolCallData.arguments);
          }
        } catch (parseError) {
          console.error('Failed to parse tool call:', match[1], parseError);
        }
      }

      res.json({
        success: true,
        content: content,
        tools: agentToolsList,
        toolCalls: toolCalls, // Frontend will handle execution
      });
    } catch (error) {
      console.error(`🔧 Non-streaming error:`, error);
      throw error;
    }
  }
}
