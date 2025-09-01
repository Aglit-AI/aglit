import { Request, Response } from 'express';

export class AgentChatService {
  constructor(
    private toolRegistry: any,
    private chatService: any
  ) {}

  async sendMessage(req: Request, res: Response, agentTools: Map<string, string[]>) {
    try {
      const { agentId } = req.params;
      const { messages, userId, provider = 'ollama', model = 'qwen3:latest', systemPrompt, chatId } = req.body;

      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Invalid messages array'
        });
      }

      if (!userId) {
        return res.status(400).json({
          success: false,
          error: 'userId is required'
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
            const chatTitle = firstUserMessage ? 
              firstUserMessage.content.substring(0, 50).replace(/\s+/g, ' ').trim() + (firstUserMessage.content.length > 50 ? '...' : '') 
              : 'New Chat';
            
            const newChat = {
              id: chatId,
              title: chatTitle,
              messages: [],
              createdAt: new Date(),
              updatedAt: new Date(),
              userId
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
      const wantsStreaming = req.headers.accept?.includes('text/event-stream') || 
                            req.headers['x-streaming'] === 'true';

      // Get agent's tools
      const agentToolNames = agentTools.get(agentId) || [];
      const allTools = this.toolRegistry.getAllTools();
      const agentToolsList = allTools.filter((tool: any) => agentToolNames.includes(tool.name));

      console.log(`🔧 Agent ${agentId} has ${agentToolsList.length} tools:`, agentToolsList.map((t: any) => t.name));

      // Convert tools to Vercel AI format AND create tool descriptions for qwen3
      const vercelTools = agentToolsList.map((tool: any) => ({
        type: 'function' as const,
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema || {
            type: 'object',
            properties: {},
            required: []
          }
        }
      }));

      console.log(`🔧 Converted ${vercelTools.length} tools to Vercel AI format:`, vercelTools.map((t: any) => t.function.name));

      // Create tool descriptions for qwen3 (since it doesn't support native function calling)
      const toolDescriptions = agentToolsList.map((tool: any) => {
        const params = tool.inputSchema?.properties ? 
          Object.entries(tool.inputSchema.properties).map(([key, value]: [string, any]) => 
            `${key}: ${value.description || value.type || 'string'}`
          ).join(', ') : '';
        
        return `${tool.name}(${params}) - ${tool.description}`;
      }).join('\n');
      
      const fullSystemPrompt = systemPrompt + `      
When working through complex requests, use <think></think> tags to show your reasoning process. ALWAYS provide a clear one-sentence summary after your thinking to explain what you'll do next that it OUTSIDE of the <think></think> tags. The thinking in the think tags should always be under 100 words. You MUST be short and concise with your thinking.

Example format:
<think>
Let me analyze what the user needs...
I should first check their calendar, then search for contacts...
</think>

I'll search for contacts matching your criteria and check your calendar for availability.

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. Only if it's impossible to proceed and you've exhausted all your tools should you ask the user for more information.

IMPORTANT: Never end with just thinking tags - always include a response that tells the user what action you're taking. Also include the tool calls for each tool you use.

CRITICAL: Use as few tools as possible. If you already have the information you need, don't request another tool to give that information. The tool you select should reflect your thinking process.

USER PROMPTING RULES:
- ONLY use the prompt_user tool when you are 100% certain that ALL existing available tools cannot solve the user's task
- You must have exhaustively tried or considered every single relevant available tool before using prompt_user
- prompt_user is a LAST RESORT - use it only when you need specific information from the user that absolutely cannot be obtained through any available tool
- When using prompt_user, provide a detailed explanation of why each relevant existing tool is insufficient for the task
- The prompt_user response appears as regular text to continue the conversation, not as a tool execution interface

Available tools (ONLY use these exact tool names):
${toolDescriptions}

IMPORTANT: To use a tool, format it EXACTLY as a code block like this:
\`\`\`tool_call
{"name":"exact_tool_name_from_above","arguments":{"param1":"value1","param2":"value2"}}
\`\`\`

DO NOT make up tool names. Only use the tool names listed above.
`;

      if (wantsStreaming) {
        return await this.handleStreamingResponse(req, res, messages, fullSystemPrompt, model, vercelTools);
      } else {
        return await this.handleNonStreamingResponse(req, res, messages, fullSystemPrompt, model, vercelTools, agentToolsList);
      }

    } catch (error) {
      console.error('Agent send error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  private async handleStreamingResponse(req: Request, res: Response, messages: any[], systemPrompt: string, model: string, vercelTools: any[]) {
    // Set up SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control'
    });

    // Use Ollama with specified model
    const { createOllama } = await import('ollama-ai-provider');
    const { streamText } = await import('ai');
    
    const ollama = createOllama({
      baseURL: 'http://localhost:11434/api',
    });

    // Prepare messages for the AI model
    const aiMessages = messages.map(msg => ({
      role: msg.role,
      content: msg.content
    }));

    // Add system prompt if provided
    if (systemPrompt) {
      aiMessages.unshift({
        role: 'system',
        content: systemPrompt
      });
    }

    try {
      // For qwen3, don't use native tools since it doesn't support them well
      const result = await streamText({
        model: ollama(model) as any,
        messages: aiMessages,
        temperature: 0.7,
      });

      // Stream each chunk and parse for tool calls
      let fullResponse = '';
      for await (const chunk of result.textStream) {
        fullResponse += chunk;
        const data = JSON.stringify({ text: chunk, done: false });
        res.write(`data: ${data}\n\n`);
      }

      // Check if the response contains tool calls (frontend format)
      console.log(`🔧 Checking for tool calls in response...`);
      const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
      let match;
      const toolCalls: Array<{ name: string; arguments: any }> = [];

      while ((match = toolCallPattern.exec(fullResponse)) !== null) {
        try {
          // Clean up the JSON by removing extra whitespace and newlines
          const jsonStr = match[1].trim().replace(/\n\s*/g, ' ');
          const toolCallData = JSON.parse(jsonStr);
          
          if (toolCallData.name && toolCallData.arguments) {
            toolCalls.push({
              name: toolCallData.name,
              arguments: toolCallData.arguments
            });
            console.log(`🔧 Found tool call: ${toolCallData.name}`, toolCallData.arguments);
          }
        } catch (parseError) {
          console.error('Failed to parse tool call:', match[1], parseError);
        }
      }

      // Send toolCalls to frontend for execution
      if (toolCalls.length > 0) {
        const toolCallsData = JSON.stringify({ 
          text: '', 
          done: false,
          toolCalls: toolCalls
        });
        res.write(`data: ${toolCallsData}\n\n`);
      }

      // Send final done event
      const doneData = JSON.stringify({ text: '', done: true });
      res.write(`data: ${doneData}\n\n`);
      res.end();
      
    } catch (streamError) {
      console.error('Streaming failed:', streamError);
      const errorData = JSON.stringify({ 
        text: 'Sorry, I encountered an error while processing your request. Please try again.',
        done: true,
        error: streamError instanceof Error ? streamError.message : 'Unknown error'
      });
      res.write(`data: ${errorData}\n\n`);
      res.end();
    }
  }

  private async handleNonStreamingResponse(req: Request, res: Response, messages: any[], systemPrompt: string, model: string, vercelTools: any[], agentToolsList: any[]) {
    const { createOllama } = await import('ollama-ai-provider');
    const { streamText } = await import('ai');
    
    const ollama = createOllama({
      baseURL: 'http://localhost:11434/api',
    });

    // Prepare messages for the AI model
    const aiMessages = messages.map(msg => ({
      role: msg.role,
      content: msg.content
    }));

    // Add system prompt if provided
    if (systemPrompt) {
      aiMessages.unshift({
        role: 'system',
        content: systemPrompt
      });
    }

    console.log(`🔧 Non-streaming: Starting AI with ${aiMessages.length} messages and ${vercelTools.length} tools...`);
    console.log(`🔧 Non-streaming model:`, model);
    console.log(`🔧 Non-streaming messages:`, JSON.stringify(aiMessages, null, 2));

    // For qwen3, don't use native tools since it doesn't support them well
    const result = await streamText({
      model: ollama(model) as any,
      messages: aiMessages,
      temperature: 0.1,
      topP: 0.8,
      topK: 20,
    });

    console.log(`🔧 Non-streaming result created:`, !!result);

    // Get the final text content
    const content = await result.text;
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
            arguments: toolCallData.arguments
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
      toolCalls: toolCalls // Frontend will handle execution
    });
  }
}