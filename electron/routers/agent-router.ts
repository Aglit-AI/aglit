import { Router, Request, Response } from 'express';
import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';

// Default contexts for each tool
const DEFAULT_TOOL_CONTEXTS: Record<string, string> = {
  // Google Workspace tools
  'google_calendar_list': 'Schedule meetings and manage calendar events',
  'google_drive_list': 'Organize and locate important documents',
  'google_gmail_list': 'Help with professional email management and reading',
  'google_gmail_send': 'Send professional emails and manage communication',
  'google_find_contact': 'Find and manage contacts in Google Workspace',
  // Microsoft 365 tools
  'microsoft_calendar_list': 'Schedule meetings and manage calendar events in Microsoft 365',
  'microsoft_drive_list': 'Organize and locate important documents in OneDrive/SharePoint',
  'microsoft_mail_list': 'Help with professional email management and reading in Outlook'
};

// Helper function to get tool context with fallback to default
const getToolContext = (toolName: string, agentContexts?: Record<string, string>): string => {
  return agentContexts?.[toolName] || DEFAULT_TOOL_CONTEXTS[toolName] || `Use the ${toolName} tool`;
};

export interface AgentRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  chatService: any; // TODO: Import proper ChatService type
}

export function createAgentRouter(deps: AgentRouterDependencies) {
  const router = Router();
  const agentTools = new Map<string, string[]>();
  const agentContexts = new Map<string, Record<string, string>>();

  // 1. /users/tools - Get all possible tools for a user
  router.get('/users/tools', async (req: Request, res: Response) => {
    try {
      const { userId } = req.query;
      
      if (!userId) {
        res.status(400).json({ error: 'userId query parameter is required' });
        return;
      }

      const allTools = deps.toolRegistry.getAllTools();
      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];
      
      for (const tool of allTools) {
        if (tool.requiresAuth) {
          const connection = deps.oauthManager.getConnection(userId as string, tool.providerId || '');
          if (connection) {
            availableTools.push(tool);
          } else {
            unavailableTools.push({ ...tool, reason: 'Authentication required' });
          }
        } else {
          availableTools.push(tool);
        }
      }
      
      res.json({ 
        availableTools, 
        unavailableTools,
        total: allTools.length,
        available: availableTools.length,
        unavailable: unavailableTools.length
      });
    } catch (error) {
      console.error('Get user tools error:', error);
      res.status(500).json({ error: 'Failed to get user tools' });
    }
  });

  // 2. /agents/{agent_id}/tools - Get tools registered on a specific agent
  router.get('/:agentId/tools', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const toolNames = agentTools.get(agentId) || [];
      const allTools = deps.toolRegistry.getAllTools();
      
      // Get the actual tool objects for the agent's registered tools
      const agentToolsList = allTools.filter(tool => toolNames.includes(tool.name));
      
      // Also get the contexts for these tools with fallback to defaults
      const agentContextsData = agentContexts.get(agentId) || {};
      const contexts = agentToolsList.reduce((acc, tool) => {
        acc[tool.name] = getToolContext(tool.name, agentContextsData);
        return acc;
      }, {} as Record<string, string>);
      
      res.json({ 
        tools: agentToolsList,
        contexts,
        total: agentToolsList.length,
        agentId
      });
    } catch (error) {
      console.error('Get agent tools error:', error);
      res.status(500).json({ error: 'Failed to get agent tools' });
    }
  });

  // 3. /agents/{agent_id}/execute - Execute a tool based on agent configuration
  router.post('/:agentId/execute', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { toolName, arguments: args, userId } = req.body;
      
      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }
      
      // Check if agent has access to this tool
      const agentToolNames = agentTools.get(agentId) || [];
      if (!agentToolNames.includes(toolName)) {
        res.status(403).json({ 
          error: `Agent ${agentId} does not have access to tool: ${toolName}`,
          availableTools: agentToolNames
        });
        return;
      }
      
      // Execute the tool
      const result = await deps.toolRegistry.executeTool(toolName, args, userId);
      res.json({ success: true, result });
    } catch (error: any) {
      console.error('Execute tool error:', error);
      
      // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        res.status(200).json({ 
          success: false, 
          error: 'SCOPE_REQUIRED',
          requiredScope: error.scopeError.requiredScope,
          providerId: error.scopeError.providerId,
          authUrl: error.scopeError.authUrl,
          message: error.scopeError.message
        });
        return;
      }
      
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Failed to execute tool' 
      });
    }
  });

  // 4. /agents/{agent_id}/send - Send a chat message with agent tools
  router.post('/:agentId/send', async (req: Request, res: Response) => {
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
          const existingChat = await deps.chatService.getChat(userId, chatId);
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
            (deps.chatService as any).chats.set(key, newChat);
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
      const allTools = deps.toolRegistry.getAllTools();
      const agentToolsList = allTools.filter(tool => agentToolNames.includes(tool.name));

      console.log(`🔧 Agent ${agentId} has ${agentToolsList.length} tools:`, agentToolsList.map(t => t.name));

      // Convert tools to Vercel AI format AND create tool descriptions for qwen3
      const vercelTools = agentToolsList.map(tool => ({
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

      console.log(`🔧 Converted ${vercelTools.length} tools to Vercel AI format:`, vercelTools.map(t => t.function.name));

      // Create tool descriptions for qwen3 (since it doesn't support native function calling)
      const toolDescriptions = agentToolsList.map(tool => {
        const params = tool.inputSchema?.properties ? 
          Object.entries(tool.inputSchema.properties).map(([key, value]: [string, any]) => 
            `${key}: ${value.description || value.type || 'string'}`
          ).join(', ') : '';
        
        return `${tool.name}(${params}) - ${tool.description}`;
      }).join('\n');
      
      
      const fullSystemPrompt = systemPrompt + `      
When working through complex requests, use <think></think> tags to show your reasoning process. ALWAYS provide a clear one-sentence summary after your thinking to explain what you'll do next that it OUTSIDE of the <think></think> tags.

Example format:
<think>
Let me analyze what the user needs...
I should first check their calendar, then search for contacts...
</think>

I'll search for contacts matching your criteria and check your calendar for availability.

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. Only if it's impoosible to proceed should you ask the user for more information. You may think internally, but please keep the think tags under 100 tokens

IMPORTANT: Never end with just thinking tags - always include a response that tells the user what action you're taking.

Available tools (ONLY use these exact tool names):
${toolDescriptions}

IMPORTANT: To use a tool, format it EXACTLY as a code block like this:
\`\`\`tool_call
{"name":"exact_tool_name_from_above","arguments":{"param1":"value1","param2":"value2"}}
\`\`\`

DO NOT make up tool names. Only use the tool names listed above.
`;
      

      if (wantsStreaming) {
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
        if (fullSystemPrompt) {
          aiMessages.unshift({
            role: 'system',
            content: fullSystemPrompt
          });
        }

        try {
          
          // For qwen3, don't use native tools since it doesn't support them well
          // Instead, rely on the tool instructions in the system prompt
          const result = await streamText({
            model: ollama(model) as any,
            messages: aiMessages,
            // Disable tools for qwen3 to avoid compatibility issues
            // tools: vercelTools.length > 0 ? vercelTools as any : undefined,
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
      } else {
        // Non-streaming response for compatibility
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
        if (fullSystemPrompt) {
          aiMessages.unshift({
            role: 'system',
            content: fullSystemPrompt
          });
        }

        console.log(`🔧 Non-streaming: Starting AI with ${aiMessages.length} messages and ${vercelTools.length} tools...`);
        console.log(`🔧 Non-streaming model:`, model);
        console.log(`🔧 Non-streaming messages:`, JSON.stringify(aiMessages, null, 2));

        // For qwen3, don't use native tools since it doesn't support them well
        const result = await streamText({
          model: ollama(model) as any,
          messages: aiMessages,
          // Disable tools for qwen3 to avoid compatibility issues
          // tools: vercelTools.length > 0 ? vercelTools as any : undefined,
          temperature: 0.1,
          topP: 0.8,        // More focused sampling
          topK: 20,         // Limit token diversity
        });

        console.log(`🔧 Non-streaming result created:`, !!result);

        // Get the final text content
        const content = await result.text;
        console.log(`🔧 Final content:`, content);

        // Check if the response contains tool calls and execute them
        const toolCallPattern = /```tool_call\s*\n([\s\S]*?)\n```/g;
        let match;
        const toolCalls: Array<{ name: string; arguments: any }> = [];
        let toolResults: Array<{ toolCall: { name: string; arguments: any }; result?: any; error?: string }> = [];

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

        // Tool execution will be handled by frontend

        res.json({
          success: true,
          content: content,
          tools: agentToolsList,
          toolCalls: toolCalls // Frontend will handle execution
        });
      }

    } catch (error) {
      console.error('Agent send error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // Tool discovery routes
  router.get('/tools', async (req: Request, res: Response) => {
    try {
      const { agentId, category, provider } = req.query;
      let tools = deps.toolRegistry.getAllTools();
      
      // Apply filters
      if (agentId) {
        const agentToolNames = agentTools.get(agentId as string) || [];
        tools = tools.filter(tool => agentToolNames.includes(tool.name));
      }
      
      if (category) {
        tools = tools.filter(tool => tool.category === category);
      }
      
      if (provider) {
        tools = tools.filter(tool => tool.providerId === provider);
      }
      
      res.json({ tools });
    } catch (error) {
      console.error('List tools error:', error);
      res.status(500).json({ error: 'Failed to list tools' });
    }
  });

  router.get('/tools/agent/:agentId', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      let tools = deps.toolRegistry.getAllTools();
      
      // Apply agent filter
      const agentToolNames = agentTools.get(agentId) || [];
      tools = tools.filter(tool => agentToolNames.includes(tool.name));
      
      res.json({ tools });
    } catch (error) {
      console.error('List tools error:', error);
      res.status(500).json({ error: 'Failed to list tools' });
    }
  });

  router.get('/tools/available/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];
      
      const allTools = deps.toolRegistry.getAllTools();
      
      for (const tool of allTools) {
        if (tool.requiresAuth) {
          const connection = deps.oauthManager.getConnection(userId, tool.providerId || '');
          if (connection) {
            availableTools.push(tool);
          } else {
            unavailableTools.push({ ...tool, reason: 'Authentication required' });
          }
        } else {
          availableTools.push(tool);
        }
      }
      
      res.json({ availableTools, unavailableTools });
    } catch (error) {
      console.error('List available tools error:', error);
      res.status(500).json({ error: 'Failed to list available tools' });
    }
  });

  router.get('/tools/categories', async (req: Request, res: Response) => {
    try {
      const categories = new Map<string, number>();
      
      for (const tool of deps.toolRegistry.getAllTools()) {
        categories.set(tool.category, (categories.get(tool.category) || 0) + 1);
      }
      
      const result = Array.from(categories.entries()).map(([category, count]) => ({
        category,
        count
      }));
      
      res.json({ categories: result });
    } catch (error) {
      console.error('Get tool categories error:', error);
      res.status(500).json({ error: 'Failed to get tool categories' });
    }
  });

  router.get('/providers', async (req: Request, res: Response) => {
    try {
      const providers = deps.toolRegistry.getProviders().map(p => ({
        id: p.name,
        name: p.name,
        requiresAuth: p.requiresAuth
      }));
      
      res.json({ providers });
    } catch (error) {
      console.error('List providers error:', error);
      res.status(500).json({ error: 'Failed to list providers' });
    }
  });
  
  // Tool execution routes
  router.post('/tools/execute', async (req: Request, res: Response) => {
    try {
      const { toolName, arguments: args, userId, agentId } = req.body;
      
      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }
      
      // Check if agent has access to this tool
      if (agentId && agentTools.has(agentId)) {
        const allowed = new Set(agentTools.get(agentId));
        if (!allowed.has(toolName)) {
          res.status(400).json({ error: `Unknown tool: ${toolName}` });
          return;
        }
      }
      
      const result = await deps.toolRegistry.executeTool(toolName, args || {}, userId);
      res.json({ success: true, result });
    } catch (error: any) {
      console.error('Execute tool error:', error);
      
      // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        res.status(200).json({ 
          success: false, 
          error: 'SCOPE_REQUIRED',
          requiredScope: error.scopeError.requiredScope,
          providerId: error.scopeError.providerId,
          authUrl: error.scopeError.authUrl,
          message: error.scopeError.message
        });
        return;
      }
      
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });
  
  // Agent management routes
  router.get('/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      // For now, return mock agents - this would be replaced with actual agent storage
      const agents = [
        { id: 'default', name: 'Default Agent', userId, tools: [] },
        { id: 'assistant', name: 'Assistant Agent', userId, tools: ['google_calendar_list', 'google_drive_list'] }
      ];
      
      res.json({ agents });
    } catch (error) {
      console.error('List agents error:', error);
      res.status(500).json({ error: 'Failed to list agents' });
    }
  });

  router.get('/:agentId/contexts', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const contexts = getAgentContext(agentId);
      
      res.json({ contexts });
    } catch (error) {
      console.error('Get agent contexts error:', error);
      res.status(500).json({ error: 'Failed to get agent contexts' });
    }
  });

  router.put('/:agentId/tools', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { toolNames, contexts } = req.body;
      
      if (!Array.isArray(toolNames)) {
        res.status(400).json({ error: 'toolNames must be an array' });
        return;
      }
      
      agentTools.set(agentId, toolNames);
      
      // Store contexts if provided
      if (contexts && typeof contexts === 'object') {
        setAgentContext(agentId, contexts);
      }
      
      res.json({ success: true });
    } catch (error) {
      console.error('Set agent tools error:', error);
      res.status(500).json({ error: 'Failed to set agent tools' });
    }
  });

  router.delete('/:agentId/tools', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const success = agentTools.delete(agentId);
      res.json({ success });
    } catch (error) {
      console.error('Remove agent tools error:', error);
      res.status(500).json({ error: 'Failed to remove agent tools' });
    }
  });

  // Agent management methods
  const setAgentTools = (agentId: string, toolNames: string[]): void => {
    agentTools.set(agentId, toolNames);
  };

  const getAgentTools = (agentId: string): string[] => {
    return agentTools.get(agentId) || [];
  };

  const removeAgentTools = (agentId: string): boolean => {
    return agentTools.delete(agentId);
  };

  const setAgentContext = (agentId: string, context: Record<string, string>): void => {
    agentContexts.set(agentId, context);
  };

  const getAgentContext = (agentId: string): Record<string, string> => {
    return agentContexts.get(agentId) || {};
  };

  // Expose methods on the router for external access
  (router as any).setAgentTools = setAgentTools;
  (router as any).getAgentTools = getAgentTools;
  (router as any).removeAgentTools = removeAgentTools;
  (router as any).setAgentContext = setAgentContext;
  (router as any).getAgentContext = getAgentContext;

  return router;
}

