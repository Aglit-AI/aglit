import { Request, Response, Router } from 'express';

import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { AgentChatService } from './services/agent-chat-service.js';
import { AgentManagementService } from './services/agent-management-service.js';

export interface AgentRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  chatService: any; // TODO: Import proper ChatService type
}

export function createAgentRouter(deps: AgentRouterDependencies) {
  const router = Router();

  // Initialize services
  const agentManagementService = new AgentManagementService(deps.toolRegistry);
  const agentChatService = new AgentChatService(
    deps.toolRegistry,
    deps.chatService,
    agentManagementService
  );

  // Get all agents
  router.get('/', async (req, res) => {
    try {
      const agents = await agentManagementService.getAllAgents();
      res.json({ agents });
    } catch (error) {
      console.error('Get all agents error:', error);
      res.status(500).json({ error: 'Failed to get agents' });
    }
  });

  // Get agent data
  router.get('/:agentId', async (req, res) => {
    try {
      const { agentId } = req.params;
      const agent = await agentManagementService.getAgent(agentId);

      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      res.json(agent);
    } catch (error) {
      console.error('Get agent error:', error);
      res.status(500).json({ error: 'Failed to get agent' });
    }
  });

  // Update agent data
  router.put('/:agentId', async (req, res) => {
    // TODO: Implement agent update functionality
    res.status(501).json({ error: 'Not implemented yet' });
  });


  // MCP-compliant tools execution endpoint with optional streaming
  router.post('/:agentId/tools/execute', (req, res) => agentManagementService.executeAgentTool(req, res));

  // Send message to agent
  router.post('/:agentId/send', (req, res) => agentChatService.sendMessage(req, res));

  // Cancel stream for a specific chat
  router.post('/:agentId/cancel-stream', (req, res) => {
    try {
      const { chatId } = req.body;
      if (!chatId) {
        return res.status(400).json({ error: 'chatId is required' });
      }
      
      const cancelled = agentChatService.cancelStream(chatId);
      res.json({ 
        success: true, 
        cancelled,
        message: cancelled ? 'Stream cancelled' : 'No active stream found'
      });
    } catch (error) {
      console.error('Cancel stream error:', error);
      res.status(500).json({ error: 'Failed to cancel stream' });
    }
  });

  // Agent initialization is now handled via DEFAULT_AGENTS configuration
  // No dynamic agent management needed

  // Expose the agentChatService for external access
  (router as any).agentChatService = agentChatService;

  return router;
}
