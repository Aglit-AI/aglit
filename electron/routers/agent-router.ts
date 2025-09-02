import { Request, Response, Router } from 'express';

import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { AgentChatService } from './services/agent-chat-service.js';
import { AgentManagementService } from './services/agent-management-service.js';
import { ToolDiscoveryService } from './services/tool-discovery-service.js';
import { ToolExecutionService } from './services/tool-execution-service.js';
import { UserToolsService } from './services/user-tools-service.js';

export interface AgentRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  chatService: any; // TODO: Import proper ChatService type
}

export function createAgentRouter(deps: AgentRouterDependencies) {
  const router = Router();
  const agentTools = new Map<string, string[]>();
  const agentContexts = new Map<string, Record<string, string>>();

  // Initialize services
  const userToolsService = new UserToolsService(deps.oauthManager, deps.toolRegistry);
  const toolDiscoveryService = new ToolDiscoveryService(deps.toolRegistry);
  const toolExecutionService = new ToolExecutionService(deps.toolRegistry);
  const agentChatService = new AgentChatService(deps.toolRegistry, deps.chatService);
  const agentManagementService = new AgentManagementService(deps.toolRegistry);

  // 1. /users/tools - Get all possible tools for a user
  router.get('/users/tools', (req, res) => userToolsService.getUserTools(req, res));

  // 2. /agents/{agent_id}/tools - Get tools registered on a specific agent
  router.get('/:agentId/tools', (req, res) =>
    agentManagementService.getAgentTools(req, res, agentTools, agentContexts)
  );

  // 3. /agents/{agent_id}/execute - Execute a tool based on agent configuration
  router.post('/:agentId/execute', (req, res) =>
    agentManagementService.executeAgentTool(req, res, agentTools)
  );

  // 4. /agents/{agent_id}/send - Send a chat message with agent tools
  router.post('/:agentId/send', (req, res) => agentChatService.sendMessage(req, res, agentTools));

  // Tool discovery routes
  router.get('/tools', (req, res) => {
    // Handle agentId filtering at router level since services don't have access to agentTools map
    const { agentId } = req.query;
    if (agentId) {
      const agentToolNames = agentTools.get(agentId as string) || [];
      const tools = deps.toolRegistry
        .getAllTools()
        .filter(tool => agentToolNames.includes(tool.name));
      return res.json({ tools });
    }
    toolDiscoveryService.listTools(req, res);
  });

  router.get('/tools/agent/:agentId', (req, res) =>
    agentManagementService.getToolsForAgent(req, res, agentTools)
  );

  router.get('/tools/available/:userId', (req, res) =>
    userToolsService.getAvailableTools(req, res)
  );

  router.get('/tools/categories', (req, res) => toolDiscoveryService.getToolCategories(req, res));

  router.get('/providers', (req, res) => toolDiscoveryService.getProviders(req, res));

  // Tool execution routes
  router.post('/tools/execute', (req, res) => {
    // Handle agent access validation at router level
    const { agentId } = req.body;
    if (agentId && agentTools.has(agentId)) {
      const allowed = new Set(agentTools.get(agentId));
      if (!allowed.has(req.body.toolName)) {
        return res.status(400).json({ error: `Unknown tool: ${req.body.toolName}` });
      }
    }
    toolExecutionService.executeTool(req, res);
  });

  // Agent management routes
  router.get('/:userId', (req, res) => agentManagementService.listAgents(req, res));

  router.get('/:agentId/contexts', (req, res) =>
    agentManagementService.getAgentContexts(req, res, agentContexts)
  );

  router.put('/:agentId/tools', (req, res) =>
    agentManagementService.setAgentTools(req, res, agentTools, agentContexts)
  );

  router.delete('/:agentId/tools', (req, res) =>
    agentManagementService.removeAgentTools(req, res, agentTools)
  );

  // Agent management methods - still exposed for backward compatibility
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

  // Initialize default agent with tools using the agent management service
  const initializeDefaultAgent = async (agentId: string, toolNames: string[]): Promise<void> => {
    console.log(
      `🔧 [AGENT-INIT] Starting initialization for agent: ${agentId} with tools:`,
      toolNames
    );
    try {
      // Verify all tools exist in the registry
      const allTools = deps.toolRegistry.getAllTools();
      console.log(
        `🔧 [AGENT-INIT] All registry tools:`,
        allTools.map(t => t.name)
      );
      const validTools = toolNames.filter(toolName =>
        allTools.some(tool => tool.name === toolName)
      );
      console.log(`🔧 [AGENT-INIT] Valid tools for ${agentId}:`, validTools);

      if (validTools.length !== toolNames.length) {
        const missingTools = toolNames.filter(
          toolName => !allTools.some(tool => tool.name === toolName)
        );
        console.warn(`⚠️ Some tools not found in registry for agent ${agentId}:`, missingTools);
      }

      // Set the agent tools
      agentTools.set(agentId, validTools);
      console.log(`🔧 [AGENT-INIT] Set agentTools for ${agentId}:`, agentTools.get(agentId));
      console.log(`🔧 [AGENT-INIT] AgentTools map size after set:`, agentTools.size);

      // Set default contexts for the tools
      const defaultContexts: Record<string, string> = {
        google_calendar_list: 'Schedule meetings and manage calendar events',
        google_drive_list: 'Organize and locate important documents',
        google_gmail_list: 'Help with professional email management and reading',
        google_gmail_send: 'Send professional emails and manage communication',
        google_find_contact: 'Find and manage contacts in Google Workspace',
      };

      const agentContextsForTools = Object.fromEntries(
        validTools.map(toolName => [
          toolName,
          defaultContexts[toolName] || `Use the ${toolName} tool`,
        ])
      );

      agentContexts.set(agentId, agentContextsForTools);
      console.log(`🔧 [AGENT-INIT] Set contexts for ${agentId}:`, agentContextsForTools);

      console.log(`✅ Agent ${agentId} initialized with ${validTools.length} tools:`, validTools);
    } catch (error) {
      console.error(`❌ Failed to initialize agent ${agentId}:`, error);
      throw error;
    }
  };

  // Expose methods on the router for external access
  (router as any).setAgentTools = setAgentTools;
  (router as any).getAgentTools = getAgentTools;
  (router as any).removeAgentTools = removeAgentTools;
  (router as any).setAgentContext = setAgentContext;
  (router as any).getAgentContext = getAgentContext;
  (router as any).initializeDefaultAgent = initializeDefaultAgent;

  return router;
}
