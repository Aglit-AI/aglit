import { Request, Response, Router } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { container } from 'tsyringe';

import { OAuthManager } from '../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { AgentChatService } from './services/agent-chat-service.js';
import { AgentManagementService } from './services/agent-management-service.js';
import { ClaudeDesktopManager } from '../services/claude-desktop-manager.js';
import { AgentToolContext, CompareVersionsResponse, ToolName } from '../../shared/types/agent-types.js';
import { ChatService } from '../services/chat-service.js';

export interface AgentRouterDependencies {
  oauthManager: OAuthManager;
  toolRegistry: ToolRegistry;
  chatService: ChatService;
  agentManagementService?: AgentManagementService; // Optional - will create new if not provided
}

export function createAgentRouter(deps: AgentRouterDependencies) {
  const router = Router();

  // Initialize services - use provided AgentManagementService or resolve from container
  const agentManagementService = deps.agentManagementService || container.resolve(AgentManagementService);
  const agentChatService = container.resolve(AgentChatService);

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

  // Get agent data with complete tool information
  router.get('/:agentId', async (req, res) => {
    try {
      const { agentId } = req.params;
      const agent = await agentManagementService.getAgent(agentId);

      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Get all tools from the registry with complete schemas
      const allTools = deps.toolRegistry.getAllTools();

      // Get tools for this agent with complete data including flagsSchema
      const agentTools = allTools
        .filter(tool => agent.toolIds.includes(tool.id as any))
        .map(tool => ({
          id: tool.id,
          name: tool.name,
          description: tool.description,
          providerId: tool.providerId,
          category: tool.category,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
          security: tool.security,
        }));

      const agentSpecificToolContext: Partial<Record<ToolName, AgentToolContext>> = {
        ...(agent.agentSpecificToolContext || {}),
      };

      agentTools.forEach(tool => {
        const toolId = tool.id as ToolName;
        const existingContext = agentSpecificToolContext[toolId] || {};

        agentSpecificToolContext[toolId] = {
          ...existingContext,
          toolMetadata: {
            id: tool.id,
            name: tool.name,
            description: tool.description,
            providerId: tool.providerId,
            category: tool.category,
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
            security: tool.security,
          },
        };
      });

      // Return agent with embedded tools data
      const agentWithTools = {
        ...agent,
        tools: agentTools,
        agentSpecificToolContext,
      };

      res.json(agentWithTools);
    } catch (error) {
      console.error('Get agent error:', error);
      res.status(500).json({ error: 'Failed to get agent' });
    }
  });

  // Delete an agent (user-created only)
  router.delete('/:agentId', async (req, res) => {
    try {
      const { agentId } = req.params;
      const success = await agentManagementService.deleteAgent(agentId);
      return res.json({ success });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete agent';
      console.error('Delete agent error:', message);
      return res.status(400).json({ success: false, error: message });
    }
  });

  // Update agent data
  router.put('/:agentId', async (req, res) => {
    try {
      const { agentId } = req.params;
      const updateData = req.body;

      const updatedAgent = await agentManagementService.updateAgent(agentId, updateData);

      if (!updatedAgent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      res.json(updatedAgent);
    } catch (error) {
      console.error('Update agent error:', error);
      res.status(500).json({ error: 'Failed to update agent' });
    }
  });


  // MCP-compliant tools execution endpoint with optional streaming
  router.post('/:agentId/tools/execute', (req, res) => agentManagementService.executeAgentTool(req, res));

  // Versioned tool execution endpoints
  router.post('/:agentId/v:version/tools/execute', (req, res) => {
    // Add version to request for processing
    req.body._meta = { ...req.body._meta, agentVersion: req.params.version };
    return agentManagementService.executeAgentTool(req, res);
  });

  router.post('/:agentId/latest/tools/execute', (req, res) => {
    // Add 'latest' version to request for processing
    req.body._meta = { ...req.body._meta, agentVersion: 'latest' };
    return agentManagementService.executeAgentTool(req, res);
  });

  // // Send message to agent
  // router.post('/:agentId/send', (req, res) => agentChatService.sendMessage(req, res));

  // Configure Claude Desktop with MCP server for this agent
  router.post('/:agentId/configure-claude', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { autoRestart = false, version } = req.body;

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

      // Add or update the MCP server for this agent with version support
      const versionSuffix = version ? ` (${version})` : '';
      const serverName = `${agent.name || 'Unnamed Agent'}${versionSuffix}`;
      const projectRoot = process.cwd();
      const standaloneMcp = path.join(projectRoot, 'dist-electron', 'electron', 'mcp-server', 'standalone.js');

      const serverArgs = ["--agent-id", agentId];
      if (version) {
        serverArgs.push("--version", version);
      }

      config.mcpServers[serverName] = {
        command: "node",
        args: [standaloneMcp, ...serverArgs],
        env: {}
      };

      // Ensure the directory exists
      const configDir = path.dirname(claudeConfigPath);
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
      }

      // Write the updated config
      fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2));

      let restartResult: any = null;
      const versionInfo = version ? ` (version: ${version})` : ' (latest version)';
      let message = `Claude Desktop has been configured with MCP server '${serverName}'${versionInfo}.`;

      // Auto-restart functionality
      if (autoRestart) {
        console.log(`🔄 [Configure Claude] Auto-restart requested for ${serverName}`);
        try {
          const { ClaudeDesktopManager } = await import('../services/claude-desktop-manager.js');
          const claudeDesktopManager = new ClaudeDesktopManager(agentManagementService);
          restartResult = await claudeDesktopManager.restartClaudeDesktop();

          if (restartResult.success) {
            message += ` Claude Desktop restarted successfully using ${restartResult.method} method.`;
          } else {
            message += ` Failed to restart Claude Desktop automatically: ${restartResult.message}. Please restart manually.`;
          }
        } catch (restartError) {
          console.error('Failed to restart Claude Desktop:', restartError);
          message += ` Failed to restart Claude Desktop automatically. Please restart manually.`;
          restartResult = { success: false, error: String(restartError) };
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

  // Configure ChatGPT/OpenAI with custom action/instruction for this agent
  router.post('/:agentId/configure-chatgpt', async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { type = 'instruction' } = req.body; // 'instruction' or 'action'

      // Get agent details
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({
          success: false,
          error: `Agent with ID ${agentId} not found`
        });
      }

      // Generate ChatGPT configuration
      const agentName = agent.name || 'Custom Agent';
      const agentDescription = agent.description || 'A specialized AI agent';

      let configuration: any;
      let instructions: string = '';

      if (type === 'instruction') {
        // Generate custom GPT instructions
        instructions = `You are "${agentName}", ${agentDescription}

Available Tools:
${agent.toolIds.map((toolId, index) => `${index + 1}. ${toolId}`).join('\n')}

Instructions:
- Follow the agent's specific guidelines and context
- Use the available tools to accomplish tasks effectively
- Maintain the agent's personality and expertise focus
- Provide clear, actionable responses based on your capabilities

Agent Context:
${Object.entries(agent.agentSpecificToolContext || {}).map(([tool, context]) =>
  `- ${tool}: ${(context as any)?.customDescription || 'Standard usage'}`
).join('\n')}`;

        configuration = {
          type: 'custom_gpt_instructions',
          name: agentName,
          description: agentDescription,
          instructions: instructions,
          capabilities: agent.toolIds,
          setup_guide: [
            '1. Copy the instructions below',
            '2. Create a new Custom GPT in ChatGPT',
            '3. Paste the instructions in the "Instructions" field',
            '4. Configure any additional settings as needed',
            '5. Save your Custom GPT'
          ]
        };
      } else {
        // Generate OpenAI action configuration (for future use)
        configuration = {
          type: 'openai_action',
          name: agentName,
          description: agentDescription,
          schema: {
            // This would contain OpenAI Actions schema
            // For now, provide placeholder
          },
          setup_guide: [
            '1. This feature is coming soon',
            '2. OpenAI Actions integration will be available in a future update'
          ]
        };
      }

      res.json({
        success: true,
        message: `${agentName} configuration generated for ChatGPT`,
        configuration: configuration,
        type: type,
        agentId: agentId,
        instructions: type === 'instruction' ? instructions : undefined
      });

    } catch (error) {
      console.warn('Failed to configure ChatGPT:', error);
      const errorMessage = error instanceof Error ? error.message : 'Failed to configure ChatGPT';
      res.status(500).json({
        success: false,
        error: errorMessage
      });
    }
  });

  // // Cancel stream for a specific chat
  // router.post('/:agentId/cancel-stream', (req, res) => {
  //   try {
  //     const { chatId } = req.body;
  //     if (!chatId) {
  //       return res.status(400).json({ error: 'chatId is required' });
  //     }

  //     const cancelled = agentChatService.cancelStream(chatId);
  //     res.json({
  //       success: true,
  //       cancelled,
  //       message: cancelled ? 'Stream cancelled' : 'No active stream found'
  //     });
  //   } catch (error) {
  //     console.error('Cancel stream error:', error);
  //     res.status(500).json({ error: 'Failed to cancel stream' });
  //   }
  // });

  // // EMERGENCY: Cancel all streams to prevent GPU overheating
  // router.post('/emergency/cancel-all-streams', (req, res) => {
  //   try {
  //     console.log('🚨 [EMERGENCY] Cancelling all active streams to prevent GPU overload');
  //     const cancelled = agentChatService.cancelAllStreams();
  //     res.json({
  //       success: true,
  //       cancelled,
  //       message: `Emergency stop: Cancelled ${cancelled} active streams`
  //     });
  //   } catch (error) {
  //     console.error('Emergency cancel error:', error);
  //     res.status(500).json({ error: 'Failed to cancel streams' });
  //   }
  // });

  // // ENHANCED EMERGENCY: Cancel streams and optionally force model unload
  // router.post('/emergency/full-stop', async (req, res) => {
  //   try {
  //     const { forceUnload } = req.body;

  //     console.log(`🚨 [ENHANCED-EMERGENCY] Full stop initiated, forceUnload: ${forceUnload}`);

  //     // Cancel all active streams
  //     const cancelledCount = agentChatService.cancelAllStreams();

  //     let unloadResult = null;
  //     if (forceUnload) {
  //       // Force unload model if requested
  //       await agentChatService.forceUnloadModel();
  //       unloadResult = 'Model force unload requested';
  //     }

  //     res.json({
  //       success: true,
  //       message: `Enhanced emergency stop completed. Cancelled ${cancelledCount} active streams.`,
  //       data: {
  //         cancelledStreams: cancelledCount,
  //         unloadResult
  //       }
  //     });
  //   } catch (error) {
  //     console.error('Enhanced emergency stop error:', error);
  //     res.status(500).json({
  //       success: false,
  //       error: error instanceof Error ? error.message : 'Failed to perform enhanced emergency stop'
  //     });
  //   }
  // });

  // // EMERGENCY: Force unload Ollama model
  // router.post('/emergency/unload-model', async (req, res) => {
  //   try {
  //     console.log('🔥 [EMERGENCY] Force unloading Ollama model');
  //     await agentChatService.forceUnloadModel();
  //     res.json({
  //       success: true,
  //       message: 'Emergency model unload completed'
  //     });
  //   } catch (error) {
  //     console.error('Emergency unload error:', error);
  //     res.status(500).json({ error: 'Failed to unload model' });
  //   }
  // });

  // Agent initialization is now handled via DEFAULT_AGENTS configuration
  // Version management endpoints

  // Get agent version history
  router.get('/:agentId/versions', async (req, res) => {
    try {
      const { agentId } = req.params;
      const versionHistory = agentManagementService.getAgentVersionHistory(agentId);

      if (!versionHistory) {
        return res.status(404).json({ error: 'No version history found for agent' });
      }

      res.json(versionHistory);
    } catch (error) {
      console.error('Get agent version history error:', error);
      res.status(500).json({ error: 'Failed to get agent version history' });
    }
  });

  // Get specific agent version
  router.get('/:agentId/versions/:versionId', async (req, res) => {
    try {
      const { agentId, versionId } = req.params;
      const agentVersion = agentManagementService.getAgentVersion(agentId, parseInt(versionId, 10));

      if (!agentVersion) {
        return res.status(404).json({ error: 'Agent version not found' });
      }

      res.json(agentVersion);
    } catch (error) {
      console.error('Get agent version error:', error);
      res.status(500).json({ error: 'Failed to get agent version' });
    }
  });

  // Compare two agent versions
  router.get('/:agentId/compare/:fromVersion/:toVersion', async (req, res) => {
    try {
      const { agentId, fromVersion, toVersion } = req.params;
      const delta = agentManagementService.compareAgentVersions(agentId, parseInt(fromVersion, 10), parseInt(toVersion, 10));

      if (!delta) {
        return res.status(404).json({ error: 'Could not compare versions - agent or versions not found' });
      }

      const response: CompareVersionsResponse = {
        agentId,
        delta
      };

      res.json(response);
    } catch (error) {
      console.error('Compare agent versions error:', error);
      res.status(500).json({ error: 'Failed to compare agent versions' });
    }
  });

  // No dynamic agent management needed

  // Expose the agentChatService for external access
  (router as any).agentChatService = agentChatService;

  return router;
}
