import { Router, Request, Response } from 'express';
import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';

export interface AgentRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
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
      
      // Also get the contexts for these tools
      const contexts = agentContexts.get(agentId) || {};
      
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
    } catch (error) {
      console.error('Execute tool error:', error);
      res.status(500).json({ error: 'Failed to execute tool' });
    }
  });

  // 4. /agents/{agent_id}/send - Send a chat message with agent tools
  router.post('/:agentId/send', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { messages, userId, provider = 'ollama', model = 'qwen2.5:7b-instruct', systemPrompt } = req.body;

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

      // Check if client wants streaming
      const wantsStreaming = req.headers.accept?.includes('text/event-stream') || 
                            req.headers['x-streaming'] === 'true';

      // Get agent's tools
      const agentToolNames = agentTools.get(agentId) || [];
      const allTools = deps.toolRegistry.getAllTools();
      const agentToolsList = allTools.filter(tool => agentToolNames.includes(tool.name));

      console.log(`🔧 Agent ${agentId} has ${agentToolsList.length} tools:`, agentToolsList.map(t => t.name));

      // Convert tools to Vercel AI format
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

      // Create system prompt
      const defaultSystemPrompt = 'You are a helpful AI assistant with access to various tools. When users ask for information that could be retrieved using your available tools, you should actively propose using those tools to provide the most helpful and accurate responses.';
      const fullSystemPrompt = systemPrompt || defaultSystemPrompt;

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
          console.log(`🔧 Starting AI streaming with ${aiMessages.length} messages and ${vercelTools.length} tools...`);
          console.log(`🔧 System prompt:`, fullSystemPrompt);
          console.log(`🔧 Tools:`, vercelTools);
          
          // Stream the response with tools
          const result = await streamText({
            model: ollama(model) as any,
            messages: aiMessages,
            // Temporarily disable tools to test basic integration
            // tools: vercelTools.length > 0 ? vercelTools as any : undefined,
            temperature: 0.7
          });

          console.log(`🔧 Stream result:`, result);

          // Stream each chunk
          for await (const chunk of result.textStream) {
            const data = JSON.stringify({ text: chunk, done: false });
            res.write(`data: ${data}\n\n`);
          }

          // Send final done event
          const doneData = JSON.stringify({ text: '', done: true });
          res.write(`data: ${doneData}\n\n`);
          res.end();
          
          console.log(`🔧 Streaming completed successfully`);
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

        const result = await streamText({
          model: ollama(model) as any,
          messages: aiMessages,
          // Temporarily disable tools to test basic integration
          // tools: vercelTools.length > 0 ? vercelTools as any : undefined,
          temperature: 0.7
        });

        console.log(`🔧 Non-streaming result type:`, typeof result);
        console.log(`🔧 Non-streaming result keys:`, Object.keys(result));

        // Get the final text content
        const content = await result.text;
        console.log(`🔧 Final content:`, content);

        res.json({
          success: true,
          content: content,
          tools: agentToolsList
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
    } catch (error) {
      console.error('Execute tool error:', error);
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

