import { Request, Response } from 'express';

export class AgentChatService {
  constructor(
    private toolRegistry: any,
    private chatService: any
  ) {}

  async sendMessage(req: Request, res: Response, agentTools: Map<string, string[]>) {
    try {
      const { agentId } = req.params;
      const {
        messages,
        userId,
        provider = 'ollama',
        model = 'qwen3:latest',
        systemPrompt = 'You are a helpful AI assistant.',
        chatId,
      } = req.body;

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

      // Get agent's tools
      const agentToolNames = agentTools.get(agentId) || [];
      const allTools = this.toolRegistry.getAllTools();

      // Always include system tools regardless of agent configuration
      const systemTools = ['conversation_complete', 'prompt_user'];
      const allRequiredTools = [...new Set([...agentToolNames, ...systemTools])];

      const agentToolsList = allTools.filter((tool: any) => allRequiredTools.includes(tool.name));

      // Convert tools to Vercel AI format AND create tool descriptions for qwen3
      const vercelTools = agentToolsList.map((tool: any) => ({
        type: 'function' as const,
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema || {
            type: 'object',
            properties: {},
            required: [],
          },
        },
      }));

      // Create tool descriptions for qwen3 (since it doesn't support native function calling)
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

          return `${tool.name}(${params}) - ${tool.description}`;
        })
        .join('\n');

      const fullSystemPrompt =
        systemPrompt +
        `      
When working through complex requests, use <think></think> tags to show your reasoning process. ALWAYS provide a clear one-sentence summary after your thinking to explain what you'll do next that it OUTSIDE of the <think></think> tags. The thinking in the think tags should always be under 50 words. You MUST be short and concise with your thinking.

Example format:
<think>
Let me analyze what the user needs. I should first check their calendar, then search for contacts.
</think>

I'll search for contacts matching your criteria and check your calendar for availability.

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. 

IMPORTANT: Never end with just thinking tags - always include a response that tells the user what action you're taking.

CRITICAL: Use as few tools as possible. If you already have the information you need, don't request another tool to give that information. The tool you select should reflect your thinking process.

IMPORTANT: Use tools when necessary to fulfill the user's request. For requests that require accessing external data or taking actions, use the appropriate tools. For simple greetings, questions, or responses that don't require external actions, you can respond directly without tool calls.

Available tools (ONLY use these exact tool names):
${toolDescriptions}

IMPORTANT: To use a tool, format it EXACTLY as a code block like this:
\`\`\`tool_call
{"name":"exact_tool_name_from_above","arguments":{"param1":"value1","param2":"value2"}}
\`\`\`
`;

      console.log(`🔧 FULL System prompt being sent:`);
      console.log(fullSystemPrompt);
      console.log(`🔧 END System prompt`);

      if (wantsStreaming) {
        // Handle streaming requests directly
        return await this.handleStreamingResponse(
          req,
          res,
          messages,
          fullSystemPrompt,
          model,
          vercelTools
        );
      } else {
        // Handle non-streaming requests directly
        return await this.handleNonStreamingResponse(
          req,
          res,
          messages,
          fullSystemPrompt,
          model,
          vercelTools,
          agentToolsList
        );
      }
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
    systemPrompt: string,
    model: string,
    vercelTools: any[]
  ) {
    const { chatId } = req.body;
    const streamId = `stream_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    // Set up SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control',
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

    try {
      // Use direct Ollama API call with concurrent support
      const response = await fetch('http://localhost:11434/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: model,
          messages: ollama_messages,
          stream: true,
          options: {
            temperature: 0.7,
            // Add keep_alive to prevent connection issues with concurrent requests
            keep_alive: '5m',
          },
        }),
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
      }

      console.log(`🔧 [${streamId}] Stream completed, processing tool calls asynchronously...`);

      // Process tool calls asynchronously to not block stream completion
      setImmediate(() => {
        this.processToolCallsAsync(streamId, fullResponse, res);
      });

      // Send final done event immediately
      const doneData = JSON.stringify({ text: '', done: true, chatId });
      res.write(`data: ${doneData}\n\n`);
      res.end();

      console.log(`🔧 [${streamId}] Response completed and sent to client`);
    } catch (streamError) {
      console.error(`🔧 [${streamId}] Streaming failed:`, streamError);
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

  private filterThinkTags(content: string): string {
    // Remove <think>...</think> tags and their content from streaming output
    return content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<think>[\s\S]*$/g, '');
  }

  private async processToolCallsAsync(
    streamId: string,
    fullResponse: string,
    res: Response
  ): Promise<void> {
    try {
      console.log(`🔧 [${streamId}] Processing tool calls asynchronously...`);

      // Clean up the full response by removing <think> tags
      const cleanResponse = fullResponse.replace(/<think>[\s\S]*?<\/think>/g, '');

      const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
      let match;
      const toolCalls: Array<{ name: string; arguments: any }> = [];

      while ((match = toolCallPattern.exec(cleanResponse)) !== null) {
        try {
          const jsonStr = match[1].trim().replace(/\n\s*/g, ' ');
          const toolCallData = JSON.parse(jsonStr);

          if (toolCallData.name && toolCallData.arguments) {
            toolCalls.push({
              name: toolCallData.name,
              arguments: toolCallData.arguments,
            });
            console.log(`🔧 [${streamId}] Found tool call: ${toolCallData.name}`);
          }
        } catch (parseError) {
          console.error(`🔧 [${streamId}] Failed to parse tool call:`, parseError);
        }
      }

      // Send tool calls if any were found (only if response is still writable)
      if (toolCalls.length > 0 && !res.writableEnded) {
        console.log(`🔧 [${streamId}] Sending ${toolCalls.length} tool calls to frontend`);
        // Extract chatId from the request context (we need to get this from the stream context)
        // Since this is async, we'll need to pass the request context differently
        // For now, I'll leave this as is and handle it in the frontend stream router
        const toolCallsData = JSON.stringify({
          text: '',
          done: false,
          toolCalls: toolCalls,
        });
        res.write(`data: ${toolCallsData}\n\n`);
      }

      console.log(`🔧 [${streamId}] Tool call processing completed`);
    } catch (error) {
      console.error(`🔧 [${streamId}] Tool call processing failed:`, error);
    }
  }

  private async handleNonStreamingResponse(
    req: Request,
    res: Response,
    messages: any[],
    systemPrompt: string,
    model: string,
    vercelTools: any[],
    agentToolsList: any[]
  ) {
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
      `🔧 Non-streaming: Starting AI with ${aiMessages.length} messages and ${vercelTools.length} tools...`
    );
    console.log(`🔧 Non-streaming model:`, model);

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
          model: model,
          prompt: prompt,
          stream: false,
          options: {
            temperature: 0.1,
            top_p: 0.8,
            top_k: 20,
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
