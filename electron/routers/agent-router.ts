import { Request, Response, Router } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { AgentChatService } from './services/agent-chat-service.js';
import { AgentManagementService } from './services/agent-management-service.js';
import { claudeDesktopManager } from '../services/claude-desktop-manager.js';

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

  // Get agent tools
  router.get('/:agentId/tools', async (req, res) => {
    try {
      const { agentId } = req.params;
      const agent = await agentManagementService.getAgent(agentId);

      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Get all tools from the registry
      const allTools = deps.toolRegistry.getAllTools();
      
      // Filter tools that are available to this agent
      const agentTools = allTools.filter(tool => 
        agent.toolIds.includes(tool.id as any)
      ).map(tool => ({
        id: tool.id,
        name: tool.name,
        description: tool.description,
        providerId: tool.providerId,
        category: tool.category
      }));

      // Return in expected format matching AgentToolsResponse
      res.json({
        tools: agentTools,
        contexts: agent.contextsByTool || {},
        autoExecuteTools: agent.autoExecuteTools || {},
        total: agentTools.length,
        agentId
      });
    } catch (error) {
      console.error('Get agent tools error:', error);
      res.status(500).json({ error: 'Failed to get agent tools' });
    }
  });

  // MCP-compliant tools execution endpoint with optional streaming
  router.post('/:agentId/tools/execute', (req, res) => agentManagementService.executeAgentTool(req, res));

  // Send message to agent
  router.post('/:agentId/send', (req, res) => agentChatService.sendMessage(req, res));

  // Configure Claude Desktop with MCP server for this agent
  router.post('/:agentId/configure-claude', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { autoRestart = false } = req.body;
      
      // Get agent details to create a proper name
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ success: false, error: 'Agent not found' });
      }

      // Read current Claude Desktop config
      const claudeConfigPath = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
      
      let config: any = { mcpServers: {} };
      
      // Read existing config if it exists
      try {
        if (fs.existsSync(claudeConfigPath)) {
          const configContent = fs.readFileSync(claudeConfigPath, 'utf8');
          config = JSON.parse(configContent);
          if (!config.mcpServers) {
            config.mcpServers = {};
          }
        }
      } catch (readError) {
        console.warn('Failed to read existing Claude config, creating new:', readError);
        config = { mcpServers: {} };
      }

      // Remove legacy MCP server references (cleanup old proxy/script entries)
      const legacyScripts = [
        path.join(process.cwd(), 'scripts', 'mcp-server.js'),
        path.join(process.cwd(), 'scripts', 'mcp-proxy.js')
      ];
      const removedServers: string[] = [];
      for (const [serverName, serverConfig] of Object.entries(config.mcpServers)) {
        const typedServerConfig = serverConfig as any;
        if (typedServerConfig.args) {
          const hasLegacyScript = legacyScripts.some(script => 
            typedServerConfig.args.includes(script)
          );
          if (hasLegacyScript) {
            delete config.mcpServers[serverName];
            removedServers.push(serverName);
          }
        }
      }

      // Add or update the MCP server for this agent
      const serverName = agent.name || 'Unnamed Agent';
      const projectRoot = process.cwd();
      const standaloneMcp = path.join(projectRoot, 'dist-electron', 'electron', 'mcp-server', 'standalone.js');
      
      config.mcpServers[serverName] = {
        command: "node",
        args: [standaloneMcp, "--agent-id", agentId],
        env: {}
      };

      // Ensure the directory exists
      const configDir = path.dirname(claudeConfigPath);
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
      }

      // Write the updated config
      fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2));
      
      let restartResult = null;
      let message = `Claude Desktop has been configured with MCP server '${serverName}'.`;
      
      // Attempt auto-restart if requested
      if (autoRestart) {
        console.log(`🔄 [Configure Claude] Auto-restart requested for ${serverName}`);
        restartResult = await claudeDesktopManager.restartClaudeDesktop();
        
        if (restartResult.success) {
          message += ` Claude Desktop has been restarted automatically.`;
        } else {
          message += ` Please restart Claude Desktop manually to see the changes.`;
        }
      } else {
        message += ` Please restart Claude Desktop to see the changes.`;
      }
      
      if (removedServers.length > 0) {
        message += ` Cleaned up ${removedServers.length} legacy server(s).`;
      }
      
      res.json({ 
        success: true, 
        message,
        serverName,
        cleanedUpServers: removedServers,
        restartAttempted: autoRestart,
        restartSucceeded: restartResult?.success || false,
        restartMethod: restartResult?.method,
        restartError: restartResult?.error
      });
      
    } catch (error) {
      // Avoid console.error to prevent EPIPE issues
      const errorMessage = error instanceof Error ? error.message : 'Failed to configure Claude Desktop';
      res.status(500).json({ 
        success: false, 
        error: errorMessage 
      });
    }
  });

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

  // EMERGENCY: Cancel all streams to prevent GPU overheating
  router.post('/emergency/cancel-all-streams', (req, res) => {
    try {
      console.log('🚨 [EMERGENCY] Cancelling all active streams to prevent GPU overload');
      const cancelled = agentChatService.cancelAllStreams();
      res.json({ 
        success: true, 
        cancelled,
        message: `Emergency stop: Cancelled ${cancelled} active streams`
      });
    } catch (error) {
      console.error('Emergency cancel error:', error);
      res.status(500).json({ error: 'Failed to cancel streams' });
    }
  });

  // ENHANCED EMERGENCY: Cancel streams and optionally force model unload
  router.post('/emergency/full-stop', async (req, res) => {
    try {
      const { forceUnload } = req.body;
      
      console.log(`🚨 [ENHANCED-EMERGENCY] Full stop initiated, forceUnload: ${forceUnload}`);
      
      // Cancel all active streams
      const cancelledCount = agentChatService.cancelAllStreams();
      
      let unloadResult = null;
      if (forceUnload) {
        // Force unload model if requested
        await agentChatService.forceUnloadModel();
        unloadResult = 'Model force unload requested';
      }
      
      res.json({
        success: true,
        message: `Enhanced emergency stop completed. Cancelled ${cancelledCount} active streams.`,
        data: {
          cancelledStreams: cancelledCount,
          unloadResult
        }
      });
    } catch (error) {
      console.error('Enhanced emergency stop error:', error);
      res.status(500).json({ 
        success: false,
        error: error instanceof Error ? error.message : 'Failed to perform enhanced emergency stop' 
      });
    }
  });

  // EMERGENCY: Force unload Ollama model
  router.post('/emergency/unload-model', async (req, res) => {
    try {
      console.log('🔥 [EMERGENCY] Force unloading Ollama model');
      await agentChatService.forceUnloadModel();
      res.json({ 
        success: true, 
        message: 'Emergency model unload completed'
      });
    } catch (error) {
      console.error('Emergency unload error:', error);
      res.status(500).json({ error: 'Failed to unload model' });
    }
  });

  // Agent initialization is now handled via DEFAULT_AGENTS configuration
  // No dynamic agent management needed

  // Expose the agentChatService for external access
  (router as any).agentChatService = agentChatService;

  return router;
}
