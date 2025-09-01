import { Router, Request, Response } from 'express';
import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { UserToolsService } from './services/user-tools-service.js';
import { ToolDiscoveryService } from './services/tool-discovery-service.js';
import { ToolExecutionService } from './services/tool-execution-service.js';
import { AgentChatService } from './services/agent-chat-service.js';
import { AgentManagementService } from './services/agent-management-service.js';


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
  router.get('/:agentId/tools', (req, res) => agentManagementService.getAgentTools(req, res, agentTools, agentContexts));

  // 3. /agents/{agent_id}/execute - Execute a tool based on agent configuration
  router.post('/:agentId/execute', (req, res) => agentManagementService.executeAgentTool(req, res, agentTools));

  // 4. /agents/{agent_id}/send - Send a chat message with agent tools
  router.post('/:agentId/send', (req, res) => agentChatService.sendMessage(req, res, agentTools));

  // Tool discovery routes
  router.get('/tools', (req, res) => {
    // Handle agentId filtering at router level since services don't have access to agentTools map
    const { agentId } = req.query;
    if (agentId) {
      const agentToolNames = agentTools.get(agentId as string) || [];
      let tools = deps.toolRegistry.getAllTools().filter(tool => agentToolNames.includes(tool.name));
      return res.json({ tools });
    }
    toolDiscoveryService.listTools(req, res);
  });

  router.get('/tools/agent/:agentId', (req, res) => agentManagementService.getToolsForAgent(req, res, agentTools));

  router.get('/tools/available/:userId', (req, res) => userToolsService.getAvailableTools(req, res));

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

  router.get('/:agentId/contexts', (req, res) => agentManagementService.getAgentContexts(req, res, agentContexts));

  router.put('/:agentId/tools', (req, res) => agentManagementService.setAgentTools(req, res, agentTools, agentContexts));

  router.delete('/:agentId/tools', (req, res) => agentManagementService.removeAgentTools(req, res, agentTools));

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

  // Expose methods on the router for external access
  (router as any).setAgentTools = setAgentTools;
  (router as any).getAgentTools = getAgentTools;
  (router as any).removeAgentTools = removeAgentTools;
  (router as any).setAgentContext = setAgentContext;
  (router as any).getAgentContext = getAgentContext;

  return router;
}

