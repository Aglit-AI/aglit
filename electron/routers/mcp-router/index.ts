import { Router, Request, Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { 
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { OAuthManager } from '../../core/mcp/auth/oauth-manager.js';
import { ToolRegistry } from '../../core/mcp/tools/tool-registry.js';
import { GoogleAuthProvider } from '../../core/mcp/providers/google-auth.js';
import { MicrosoftAuthProvider } from '../../core/mcp/providers/microsoft-auth.js';
import { GoogleToolsProvider } from '../../core/mcp/providers/google/google-tools.js';
import { MicrosoftToolsProvider } from '../../core/mcp/providers/microsoft/microsoft-tools.js';

export interface MCPRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  mcpServer: Server;
}

export function createMCPRouter(deps: MCPRouterDependencies) {
  const router = Router();
  const agentTools = new Map<string, string[]>();
  const agentContexts = new Map<string, Record<string, string>>();

  // OAuth routes
  router.get('/auth/:provider', async (req: Request, res: Response) => {
    try {
      const { provider } = req.params;
      const { userId } = req.query;
      
      if (!userId) {
        res.status(400).json({ error: 'userId is required' });
        return;
      }
      
      const authUrl = await deps.oauthManager.getAuthUrl(provider, userId as string);
      res.redirect(authUrl);
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(500).json({ error: 'Failed to start authentication' });
    }
  });

  router.get('/auth/:provider/callback', async (req: Request, res: Response) => {
    try {
      const { provider } = req.params;
      const { code, state } = req.query;
      
      if (!code || !state) {
        res.status(400).json({ error: 'Missing code or state' });
        return;
      }
      
      const connection = await deps.oauthManager.handleCallback(provider, code as string, state as string);
      res.json({ success: true, connection });
    } catch (error) {
      console.error('Auth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  });

  router.get('/auth/connections/:userId', async (req: Request, res: Response) => {
    try {
      const { userId } = req.params;
      const connections = deps.oauthManager.getConnections(userId);
      res.json({ connections });
    } catch (error) {
      console.error('Get connections error:', error);
      res.status(500).json({ error: 'Failed to get connections' });
    }
  });

  router.delete('/auth/connections/:userId/:provider', async (req: Request, res: Response) => {
    try {
      const { userId, provider } = req.params;
      const success = await deps.oauthManager.revokeConnection(userId, provider);
      res.json({ success });
    } catch (error) {
      console.error('Revoke connection error:', error);
      res.status(500).json({ error: 'Failed to revoke connection' });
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

  // Path-form agent filter (alias for query-form). Keeps backward compatibility.
  router.get('/mcp/tools/:agentId', async (req: Request, res: Response) => {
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
          const connection = deps.oauthManager.getConnection(userId, tool.providerId);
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

  router.post('/mcp/tools/execute', async (req: Request, res: Response) => {
    // Alias for backward compatibility - duplicate the logic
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
  router.get('/agents/:userId', async (req: Request, res: Response) => {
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

  router.get('/agents/:agentId/tools', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const toolNames = agentTools.get(agentId) || [];
      const tools = deps.toolRegistry.getAllTools().filter(tool => toolNames.includes(tool.name));
      
      res.json({ tools });
    } catch (error) {
      console.error('Get agent tools error:', error);
      res.status(500).json({ error: 'Failed to get agent tools' });
    }
  });

  router.put('/agents/:agentId/tools', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { toolNames } = req.body;
      
      if (!Array.isArray(toolNames)) {
        res.status(400).json({ error: 'toolNames must be an array' });
        return;
      }
      
      agentTools.set(agentId, toolNames);
      res.json({ success: true });
    } catch (error) {
      console.error('Set agent tools error:', error);
      res.status(500).json({ error: 'Failed to set agent tools' });
    }
  });

  router.delete('/agents/:agentId/tools', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const success = agentTools.delete(agentId);
      res.json({ success });
    } catch (error) {
      console.error('Remove agent tools error:', error);
      res.status(500).json({ error: 'Failed to remove agent tools' });
    }
  });
  
  // Health and diagnostics
  router.get('/health', async (req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  router.get('/health/detailed', async (req: Request, res: Response) => {
    try {
      const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        providers: deps.toolRegistry.getProviders().length,
        totalTools: deps.toolRegistry.getAllTools().length,
        agents: agentTools.size,
        uptime: process.uptime()
      };

      res.json(health);
    } catch (error) {
      console.error('Detailed health check error:', error);
      res.status(500).json({ error: 'Health check failed' });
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
