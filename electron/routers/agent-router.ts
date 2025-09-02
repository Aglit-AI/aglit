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

  // Initialize services
  const userToolsService = new UserToolsService(deps.oauthManager, deps.toolRegistry);
  const toolDiscoveryService = new ToolDiscoveryService(deps.toolRegistry);
  const toolExecutionService = new ToolExecutionService(deps.toolRegistry);
  const agentManagementService = new AgentManagementService(deps.toolRegistry);
  const agentChatService = new AgentChatService(deps.toolRegistry, deps.chatService, agentManagementService);

  // 1. /users/tools - Get all possible tools for a user
  router.get('/users/tools', (req, res) => userToolsService.getUserTools(req, res));

  // 2. /agents/{agent_id}/tools - Get tools registered on a specific agent
  router.get('/:agentId/tools', (req, res) =>
    agentManagementService.getAgentTools(req, res)
  );

  // 3. /agents/{agent_id}/execute - Execute a tool based on agent configuration
  router.post('/:agentId/execute', (req, res) =>
    agentManagementService.executeAgentTool(req, res)
  );

  // 4. /agents/{agent_id}/send - Send a chat message with agent tools
  router.post('/:agentId/send', (req, res) => agentChatService.sendMessage(req, res));

  // Tool discovery routes
  router.get('/tools', (req, res) => {
    // Handle agentId filtering at router level 
    const { agentId } = req.query;
    if (agentId) {
      const agentConfig = agentManagementService.getAgent(agentId as string);
      const agentToolIds = agentConfig?.toolIds || [];
      const tools = deps.toolRegistry
        .getAllTools()
        .filter(tool => agentToolIds.includes(tool.id as any));
      return res.json({ tools });
    }
    toolDiscoveryService.listTools(req, res);
  });

  router.get('/tools/agent/:agentId', (req, res) =>
    agentManagementService.getToolsForAgent(req, res)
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
    if (agentId) {
      const agentConfig = agentManagementService.getAgent(agentId);
      if (agentConfig) {
        const allowed = new Set(agentConfig.toolIds);
        if (!allowed.has(req.body.toolName)) {
          return res.status(400).json({ error: `Unknown tool: ${req.body.toolName}` });
        }
      }
    }
    toolExecutionService.executeTool(req, res);
  });

  // Agent management routes
  router.get('/:userId', (req, res) => agentManagementService.listAgents(req, res));


  router.put('/:agentId/tools', (req, res) =>
    agentManagementService.setAgentTools(req, res)
  );

  router.delete('/:agentId/tools', (req, res) =>
    agentManagementService.removeAgentTools(req, res)
  );

  // Agent initialization is now handled via DEFAULT_AGENTS configuration
  // No dynamic agent management needed

  return router;
}
