import * as crypto from 'crypto';
import { Request, Response } from 'express';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';

import { AgentConfig, AgentExamplePhrase, AgentToolContext, ApiKey, CompareVersionsResponse, PathManager } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { EvaluationStorageService } from '../services/agent/evaluation-storage-service';
import { ApiKeyService } from '../services/auth/api-key-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { ProviderInvocationService } from '../services/provider/provider-invocation-service';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import {
  registerExecuteOneShotProcess,
  unregisterExecuteOneShotProcess
} from './execute-one-shot-registry';

interface CodexToolExecutionState {
  id: string;
  toolName: string;
  arguments: Record<string, any>;
  startedAtIso?: string;
  completedAtIso?: string;
  waitingForResult?: boolean;
  collectingResult?: boolean;
  resultLines: string[];
  isError?: boolean;
  fileName?: string;
  filePath?: string;
}

export interface AgentRouterDependencies {
  agentManagementService?: AgentManagementService; // Optional - will create new if not provided
  remoteAccessService?: RemoteAccessService; // Optional - will resolve from container if not provided
  apiKeyService?: ApiKeyService; // Optional - will resolve from container if not provided
}
export function createAgentRouter(deps: AgentRouterDependencies, config: BaseRouterConfig) {
  const baseRouter = new BaseRouter(config);

  // Initialize services - use provided services or resolve from container
  const agentManagementService = deps.agentManagementService || container.resolve(AgentManagementService);
  const remoteAccessService = deps.remoteAccessService || container.resolve<RemoteAccessService>('RemoteAccessService');
  const apiKeyService = deps.apiKeyService || container.resolve<ApiKeyService>('ApiKeyService');
  const storageManager = container.resolve<FileStorageManager>('StorageManager');
  const providerInvocationService = container.resolve(ProviderInvocationService);
  const evaluationStorageService = container.resolve(EvaluationStorageService);

  // Get all agents handler
  const getAllAgentsHandler = async (req: any, res: any) => {
    try {
      const agents = await agentManagementService.getAllAgents();

      // Enhance agents with remote access status from RemoteAccessService
      const enhancedAgents = await Promise.all(agents.map(async (agent) => {
        const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agent.id);
        return {
          ...agent,
          remoteAccessEnabled: remoteMapping?.enabled || false,
          remoteAccessDomain: remoteMapping?.domain || undefined,
          remoteAccessPublicKey: remoteMapping?.enabled ? await remoteAccessService.getAppPublicKey() : undefined,
        };
      }));

      res.json({ agents: enhancedAgents });
    } catch (error) {
      console.error('Get all agents error:', error);
      res.status(500).json({ error: 'Failed to get agents' });
    }
  };

  // Get agent data with complete tool information
  const getAgentHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;

      const agent = await agentManagementService.getAgent(agentId);

      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Temporarily bypass tool enhancement to fix hanging issue
      // TODO: Re-enable when ToolsProviderService is fully leveraged for provider hydration
      const agentTools: any[] = [];

      const toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>> = {
        ...(agent.toolIdToAgentSpecificToolContext || {}),
      };

      // Enhance agent with remote access status from RemoteAccessService
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agent.id);

      // Example phrases (feedback now only appears in Feedback tab)
      const examplePhrases: AgentExamplePhrase[] = [];

      // Return agent with embedded tools data, remote access status, and example phrases
      const agentWithTools = {
        ...agent,
        tools: agentTools,
        toolIdToAgentSpecificToolContext,
        remoteAccessEnabled: remoteMapping?.enabled || false,
        remoteAccessDomain: remoteMapping?.domain || undefined,
        remoteAccessPublicKey: remoteMapping?.enabled ? await remoteAccessService.getAppPublicKey() : undefined,
        examplePhrases,
      };

      res.json(agentWithTools);
    } catch (error) {
      console.error('Get agent error:', error);
      res.status(500).json({ error: 'Failed to get agent' });
    }
  };

  // Delete an agent (user-created only)
  const deleteAgentHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;

      // First, clean up remote access mappings if they exist
      try {
        const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
        if (remoteMapping) {
          console.log(`🧹 [DELETE-AGENT] Cleaning up remote access for agent: ${agentId}`);

          // Clean up DNS record at Cloudflare Worker level first
          try {
            console.log(`🌐 [DELETE-AGENT] Attempting to unregister DNS record for ${agentId}`);
            const unregistrationResult = await remoteAccessService.unregisterAgentDNS(
              agentId,
              remoteMapping.subdomainHash
            );

            if (unregistrationResult.success) {
              console.log(`✅ [DELETE-AGENT] Successfully unregistered DNS record for agent: ${agentId}`);
            } else {
              console.warn(`⚠️ [DELETE-AGENT] Failed to unregister DNS record for ${agentId}:`, unregistrationResult.error);
            }
          } catch (dnsError) {
            console.warn(`⚠️ [DELETE-AGENT] DNS unregistration error for ${agentId}:`, dnsError);
            // Continue with local cleanup even if DNS cleanup fails
          }

          // Clean up local mapping and tunnels
          await remoteAccessService.disableRemoteAccess(agentId, true); // true = remove mapping file completely
          console.log(`✅ [DELETE-AGENT] Remote access cleaned up for agent: ${agentId}`);
        }
      } catch (remoteError) {
        console.warn(`⚠️ [DELETE-AGENT] Failed to clean up remote access for ${agentId}:`, remoteError);
        // Don't fail the deletion if remote access cleanup fails, but log the warning
      }

      // Then delete the agent itself
      const success = await agentManagementService.deleteAgent(agentId);
      console.log(`✅ [DELETE-AGENT] Agent deleted: ${agentId}`);

      return res.json({ success });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete agent';
      console.error('❌ [DELETE-AGENT] Delete agent error:', message);
      return res.status(400).json({ success: false, error: message });
    }
  };

  // Update agent data
  const updateAgentHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const updateData = req.body;
      console.log('🔧 [UPDATE-AGENT] Updating agent:', agentId, 'with data:', JSON.stringify(updateData, null, 2));

      const updatedAgent = await agentManagementService.updateAgent(agentId, updateData);

      if (!updatedAgent) {
        console.log('❌ [UPDATE-AGENT] Agent not found:', agentId);
        return res.status(404).json({ error: 'Agent not found' });
      }

      console.log('✅ [UPDATE-AGENT] Successfully updated agent:', agentId);
      res.json(updatedAgent);
    } catch (error) {
      console.error('❌ [UPDATE-AGENT] Update agent error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      // Check for specific error types
      if (errorMessage.includes('Agent not found')) {
        return res.status(404).json({ error: 'Agent not found', details: errorMessage });
      }

      if (errorMessage.includes('Cannot update default agent')) {
        return res.status(403).json({ error: 'Cannot update default agent', details: errorMessage });
      }

      if (errorMessage.includes('validation failed')) {
        return res.status(400).json({ error: 'Agent validation failed', details: errorMessage });
      }

      res.status(500).json({ error: 'Failed to update agent', details: errorMessage });
    }
  };

  // Create a new agent
  const createAgentHandler = async (req: any, res: any) => {
    try {
      const agentData = req.body;

      // Validate required fields
      if (!agentData.name || !agentData.systemPrompt) {
        return res.status(400).json({ error: 'Name and systemPrompt are required' });
      }

      const newAgent = await agentManagementService.createAgent(agentData);
      res.status(201).json(newAgent);
    } catch (error) {
      console.error('Create agent error:', error);
      res.status(500).json({ error: 'Failed to create agent' });
    }
  };

  // MCP-compliant tools execution endpoint with optional streaming
  const executeToolHandler = (req: any, res: any) => {
    console.log('🔧 [AgentRouter] Direct tool execution via /tools/execute endpoint');
    return agentManagementService.executeAgentTool(req, res);
  };

  // Versioned tool execution endpoints
  const executeVersionedToolHandler = (req: any, res: any) => {
    // Add version to request for processing
    req.body._meta = { ...req.body._meta, agentVersion: req.params.version };
    return agentManagementService.executeAgentTool(req, res);
  };

  const executeLatestToolHandler = (req: any, res: any) => {
    // Add 'latest' version to request for processing
    req.body._meta = { ...req.body._meta, agentVersion: 'latest' };
    return agentManagementService.executeAgentTool(req, res);
  };

  const approvePendingToolHandler = async (req: Request, res: Response) => {
    const { agentId, toolExecutionId } = req.params;
    try {
      const result = await agentManagementService.approvePendingTool(agentId, toolExecutionId);
      res.json({ success: true, result });
    } catch (error: any) {
      console.error('Approve pending tool error:', error);
      res.status(404).json({ success: false, error: error instanceof Error ? error.message : 'Pending approval not found' });
    }
  };

  const rejectPendingToolHandler = async (req: Request, res: Response) => {
    const { agentId, toolExecutionId } = req.params;
    const { reason } = req.body || {};
    try {
      await agentManagementService.rejectPendingTool(agentId, toolExecutionId, typeof reason === 'string' ? reason : undefined);
      res.json({ success: true });
    } catch (error: any) {
      console.error('Reject pending tool error:', error);
      res.status(404).json({ success: false, error: error instanceof Error ? error.message : 'Pending approval not found' });
    }
  };

  // // Send message to agent

  // Configure Claude Desktop with MCP server for this agent
  const configureClaudeHandler = async (req: any, res: any) => {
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
        const configContent = await fs.readFile(claudeConfigPath, 'utf8');
        config = JSON.parse(configContent);
        if (!config.mcpServers) {
          config.mcpServers = {};
        }
      } catch (readError) {
        // File doesn't exist or is invalid, use default
        config = { mcpServers: {} };
      }

      // Backup existing config before making changes
      try {
        const backupDir = path.join(os.homedir(), '.aglit-ai', 'backups', 'claude-desktop');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = path.join(backupDir, `claude_desktop_config.backup.${timestamp}.json`);

        if (await fs.access(claudeConfigPath).then(() => true).catch(() => false)) {
          await fs.mkdir(backupDir, { recursive: true });
          await fs.copyFile(claudeConfigPath, backupPath);
          console.log(`📦 [Configure Claude] Backed up existing config to: ${backupPath}`);
        }
      } catch (backupError) {
        console.warn('⚠️  [Configure Claude] Failed to backup existing config:', backupError);
      }

      // Remove all existing Aglit agents and legacy MCP server references
      const legacyScripts = [
        path.join(process.cwd(), 'scripts', 'mcp-server.js'),
        path.join(process.cwd(), 'scripts', 'mcp-proxy.js')
      ];
      const removedServers: string[] = [];

      for (const [serverName, serverConfig] of Object.entries(config.mcpServers)) {
        const typedServerConfig = serverConfig as any;
        let shouldRemove = false;

        // Remove legacy scripts
        if (typedServerConfig.args) {
          const hasLegacyScript = legacyScripts.some(script =>
            typedServerConfig.args.includes(script)
          );
          if (hasLegacyScript) {
            shouldRemove = true;
          }

          // Remove any existing Aglit agents (check for mcp-stdio-server.js with --agent-id)
          const isAglitAgent = typedServerConfig.args.some((arg: string, index: number) =>
            arg.includes('mcp-stdio-server.js') ||
            (arg === '--agent-id' && index < typedServerConfig.args.length - 1)
          );

          if (isAglitAgent) {
            shouldRemove = true;
          }
        }

        if (shouldRemove) {
          delete config.mcpServers[serverName];
          removedServers.push(serverName);
        }
      }

      // Add or update the MCP server for this agent with version support
      const versionSuffix = version ? ` (${version})` : '';
      const serverName = `${agent.name || 'Unnamed Agent'}${versionSuffix}`;
      const standaloneMcp = PathManager.getMCPStandalonePath();

      const serverArgs = ["--agent-id", agentId];
      if (version) {
        serverArgs.push("--version", version);
      }

      config.mcpServers[serverName] = {
        command: "node",
        args: [standaloneMcp, ...serverArgs],
        env: {
          "AGLIT_AI_PATH": PathManager.getAppInstallationPath()
        }
      };

      // Ensure the directory exists and write config
      const configDir = path.dirname(claudeConfigPath);
      await fs.mkdir(configDir, { recursive: true });
      await fs.writeFile(claudeConfigPath, JSON.stringify(config, null, 2));

      let restartResult: any = null;
      const versionInfo = version ? ` (version: ${version})` : ' (latest version)';
      let message = `Claude Desktop has been configured with MCP server '${serverName}'${versionInfo}.`;

      // Auto-restart functionality
      if (autoRestart) {
        console.log(`🔄 [Configure Claude] Auto-restart requested for ${serverName}`);
        try {
          const { ClaudeDesktopAgentManager } = await import('../services/agent/claude-desktop-agent-manager');
          const claudeDesktopManager = new ClaudeDesktopAgentManager(agentManagementService);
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
  };

  // Disable Claude Desktop agent configuration
  const disableClaudeHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const { autoRestart = false } = req.body;

      // Get agent details to find the server name
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ success: false, error: 'Agent not found' });
      }

      // Read current Claude Desktop config
      const claudeConfigPath = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');

      let config: any = { mcpServers: {} };
      let configExists = false;

      // Read existing config if it exists
      try {
        const configContent = await fs.readFile(claudeConfigPath, 'utf8');
        config = JSON.parse(configContent);
        configExists = true;
        if (!config.mcpServers) {
          config.mcpServers = {};
        }
      } catch (readError) {
        return res.status(400).json({
          success: false,
          error: 'Could not read Claude Desktop configuration'
        });
      }

      if (!configExists) {
        return res.status(404).json({
          success: false,
          error: 'Claude Desktop configuration not found'
        });
      }

      // Create server name (same logic as configure endpoint)
      const serverName = agent.name ? agent.name.toLowerCase().replace(/\s+/g, '-') : agentId;

      // Check if server exists
      if (!config.mcpServers[serverName]) {
        return res.status(404).json({
          success: false,
          error: `Agent "${agent.name || agentId}" is not configured in Claude Desktop`
        });
      }

      // Remove the server
      delete config.mcpServers[serverName];

      // Write the updated config
      try {
        const configDir = path.dirname(claudeConfigPath);
        await fs.mkdir(configDir, { recursive: true });
        await fs.writeFile(claudeConfigPath, JSON.stringify(config, null, 2));
      } catch (writeError) {
        return res.status(500).json({
          success: false,
          error: 'Failed to update Claude Desktop configuration'
        });
      }

      let message = `Agent "${agent.name || agentId}" removed from Claude Desktop.`;
      let restartResult: any = { success: false };

      // Restart Claude Desktop if requested
      if (autoRestart) {
        try {
          const { ClaudeDesktopAgentManager } = await import('../services/agent/claude-desktop-agent-manager');
          const claudeDesktopManager = new ClaudeDesktopAgentManager(agentManagementService);
          restartResult = await claudeDesktopManager.restartClaudeDesktop();
          if (restartResult.success) {
            message += ` Claude Desktop restarted successfully.`;
          } else {
            message += ` Failed to restart Claude Desktop automatically. Please restart manually.`;
          }
        } catch (restartError) {
          message += ` Failed to restart Claude Desktop automatically. Please restart manually.`;
          restartResult = { success: false, error: String(restartError) };
        }
      } else {
        message += ` Please restart Claude Desktop to see the changes.`;
      }

      res.json({
        success: true,
        message,
        serverName,
        restartAttempted: autoRestart,
        restartSucceeded: restartResult?.success || false,
        restartMethod: restartResult?.method,
        restartError: restartResult?.error
      });

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to remove agent from Claude Desktop';
      res.status(500).json({
        success: false,
        error: errorMessage
      });
    }
  };

  // Check Claude Desktop configuration status for this agent
  const claudeStatusHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;

      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({
          success: false,
          configured: false,
          available: false,
          error: `Agent not found: ${agentId}`
        });
      }

      const claudeConfigPath = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');

      // Try to read Claude Desktop config
      let config: any = {};
      try {
        const configContent = await fs.readFile(claudeConfigPath, 'utf8');
        config = JSON.parse(configContent);
      } catch (readError) {
        // File doesn't exist or is invalid
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'Claude Desktop configuration file not found'
        });
      }

      // Config was successfully read above
      if (!config.mcpServers) {
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'Could not read Claude Desktop configuration'
        });
      }

      // Check if MCP servers section exists
      if (!config.mcpServers) {
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'No MCP servers configured in Claude Desktop'
        });
      }

      // Create server name (same logic as configure endpoint)
      const serverName = agent.name ? agent.name.toLowerCase().replace(/\s+/g, '-') : agentId;

      // Check if this agent's server exists
      const isConfigured = !!config.mcpServers[serverName];

      // Count total servers and get other server names
      const allServers = Object.keys(config.mcpServers);
      const otherServers = allServers.filter(name => name !== serverName);

      res.json({
        success: true,
        configured: isConfigured,
        available: true,
        serverName: isConfigured ? serverName : undefined,
        totalServers: allServers.length,
        otherServers: otherServers.length > 0 ? otherServers : undefined,
        reason: isConfigured ? 'Agent configured in Claude Desktop' : 'Agent not configured in Claude Desktop'
      });

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to check Claude Desktop status';
      res.status(500).json({
        success: false,
        configured: false,
        available: false,
        error: errorMessage
      });
    }
  };

  // Configure ChatGPT/OpenAI with custom action/instruction for this agent
  const configureChatGPTHandler = async (req: any, res: any) => {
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
      const agentDescription = agent.systemPrompt || 'A specialized AI agent';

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
${Object.entries(agent.toolIdToAgentSpecificToolContext || {}).map(([tool, context]) =>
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
  };

  // // Cancel stream for a specific chat
  // router.post('/:agentId/cancel-stream', (req, res) => {
  //   try {
  //     const { chatId } = req.body;
  //     if (!chatId) {
  //       return res.status(400).json({ error: 'chatId is required' });
  //     }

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

  //     let unloadResult = null;
  //     if (forceUnload) {
  //       // Force unload model if requested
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
  //     res.json({
  //       success: true,
  //       message: 'Emergency model unload completed'
  //     });
  //   } catch (error) {
  //     console.error('Emergency unload error:', error);
  //     res.status(500).json({ error: 'Failed to unload model' });
  //   }
  // });

  // Access Control endpoints
  const getAccessControlHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;

      // Get agent to verify it exists
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      // For now, return default access control configuration
      // In a real implementation, this would load from storage
      const accessControlConfig = {
        allowedEmails: [],
        allowedDomains: [],
        ...agent.accessControl // Use existing config if available
      };

      res.json(accessControlConfig);
    } catch (error) {
      console.error('Get access control error:', error);
      res.status(500).json({ error: 'Failed to get access control configuration' });
    }
  };

  const updateAccessControlHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const accessControlConfig = req.body;

      // Get agent to verify it exists
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Update agent with access control configuration
      const updatedAgent = await agentManagementService.updateAgent(agentId, {
        accessControl: accessControlConfig
      });

      if (!updatedAgent) {
        return res.status(404).json({ error: 'Failed to update agent' });
      }

      res.json({
        success: true,
        message: 'Access control configuration updated successfully',
        accessControl: accessControlConfig
      });
    } catch (error) {
      console.error('Update access control error:', error);
      res.status(500).json({ error: 'Failed to update access control configuration' });
    }
  };


  // API Keys management endpoints
  const getApiKeysHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      console.log(`🔑 [API Keys] Getting API keys for agent: ${agentId}`);
      console.log(`🔑 [API Keys] Request method: ${req.method}, path: ${req.path}`);

      // Get agent to verify it exists
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        console.log(`❌ [API Keys] Agent not found: ${agentId}`);
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Get API keys from the dedicated service
      const apiKeys = await apiKeyService.getApiKeys(agentId);
      console.log(`🔑 [API Keys] Found ${apiKeys.length} API keys for agent ${agentId}:`, apiKeys);

      // Return truncated keys for security - keys should only be shown in full once when created
      const safeApiKeys = apiKeys.map((key: ApiKey) => ({
        id: key.id,
        name: key.name,
        createdAt: key.createdAt,
        lastUsed: key.lastUsed,
        key: apiKeyService.truncateApiKey(key.key) // Return truncated version for security
      }));

      const response = { keys: safeApiKeys };
      console.log(`✅ [API Keys] Returning response:`, JSON.stringify(response, null, 2));
      res.json(response);
    } catch (error) {
      console.error('❌ [API Keys] Get API keys error:', error);
      res.status(500).json({ error: 'Failed to get API keys' });
    }
  };

  const createApiKeyHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const { name } = req.body;
      console.log(`🔑 [API Keys] Creating API key for agent: ${agentId}, name: ${name}`);

      if (!name || typeof name !== 'string' || !name.trim()) {
        console.log(`❌ [API Keys] Invalid API key name: ${name}`);
        return res.status(400).json({ error: 'API key name is required' });
      }

      // Get agent to verify it exists
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        console.log(`❌ [API Keys] Agent not found: ${agentId}`);
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Create API key using the dedicated service (no agent versioning!)
      const newApiKey = await apiKeyService.createApiKey(agentId, name.trim());

      console.log(`✅ [API Keys] Created API key ${newApiKey.id} for agent ${agentId}`);
      // Return the full key (this is the only time it will be returned)
      res.status(201).json(newApiKey);
    } catch (error) {
      console.error('❌ [API Keys] Create API key error:', error);
      res.status(500).json({ error: 'Failed to create API key' });
    }
  };

  const deleteApiKeyHandler = async (req: any, res: any) => {
    try {
      const { agentId, keyId } = req.params;

      // Get agent to verify it exists
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Delete API key using the dedicated service (no agent versioning!)
      const deleted = await apiKeyService.deleteApiKey(agentId, keyId);

      if (!deleted) {
        return res.status(404).json({ error: 'API key not found' });
      }

      res.json({
        success: true,
        message: 'API key deleted successfully'
      });
    } catch (error) {
      console.error('Delete API key error:', error);
      res.status(500).json({ error: 'Failed to delete API key' });
    }
  };

  // Agent initialization is now handled via DEFAULT_AGENTS configuration
  // Version management endpoints

  // Get agent version history
  const getVersionHistoryHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const versionHistory = agentManagementService.getAgentVersionHistory(agentId);

      if (!versionHistory) {
        return res.json({ versions: [] });
      }

      res.json(versionHistory);
    } catch (error) {
      console.error('Get agent version history error:', error);
      res.status(500).json({ error: 'Failed to get agent version history' });
    }
  };

  // Get specific agent version
  const getVersionHandler = async (req: any, res: any) => {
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
  };

  // Compare two agent versions
  const compareVersionsHandler = async (req: any, res: any) => {
    try {
      const { agentId, fromVersion, toVersion } = req.params;
      const delta = agentManagementService.compareAgentVersions(agentId, parseInt(fromVersion, 10), parseInt(toVersion, 10));

      if (!delta) {
        return res.json({ agentId, delta: null });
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
  };

  // Agent status handlers
  const getAgentStatusHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;

      // Get remote access status from RemoteAccessService
      const remoteAccessMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      const agentStatus = await remoteAccessService.ensureAgentStatus(agentId);

      // Determine if agent is published based on mapping state
      // Published means: enabled=true AND (has domain OR has tunnelUrl for free users)
      const isPublished = remoteAccessMapping?.enabled === true && (
        (remoteAccessMapping.domain && remoteAccessMapping.domain.length > 0) || // Paid users with domain
        (remoteAccessMapping.tunnelUrl && remoteAccessMapping.tunnelUrl.length > 0) // Free users with tunnel URL
      );

      const status = {
        isOnline: agentStatus?.isOnline ?? false,
        lastHeartbeat: agentStatus?.lastHeartbeat ? agentStatus.lastHeartbeat.toISOString() : null,
        remoteAccessEnabled: isPublished,
        remoteAccessDomain: remoteAccessMapping?.domain || null,
        tunnelStatus: remoteAccessMapping?.tunnelStatus || null,
        isActive: remoteAccessMapping?.isActive || false,
        // Add try.cloudflare.com URL for non-premium users
        tunnelUrl: remoteAccessMapping?.tunnelUrl || null
      };

      res.json(status);
    } catch (error) {
      console.error('Failed to get agent status:', error);
      res.status(500).json({ error: 'Failed to get agent status' });
    }
  };


  // Agent evaluation handlers
  const getAgentEvaluationsHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const includeAddressed = req.query.includeAddressed === 'true';
      const version = req.query.version as string | undefined;

      // Get agent evaluations (optionally filtered by version)
      const evaluations = await evaluationStorageService.getEvaluations(agentId, includeAddressed, version);
      const summary = await evaluationStorageService.getEvaluationSummary(agentId);

      res.json({
        success: true,
        evaluations,
        summary
      });
    } catch (error) {
      console.error('Failed to get agent evaluations:', error);
      res.status(500).json({ error: 'Failed to get agent evaluations' });
    }
  };

  const ansiRegex = /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

  const stripAnsi = (value: string): string => value.replace(ansiRegex, '');

  const STATUS_LINE_REGEX = /^\s*\[[^\]]*\]\s*(tokens used:|thinking)/i;

  const removeStatusLines = (value: string): string =>
    value
      .split(/\r?\n/)
      .filter(line => !STATUS_LINE_REGEX.test(line.trim()))
      .join('\n');

  const extractFinalCodexMessage = (rawOutput: string): string => {
    if (!rawOutput) {
      return '';
    }

    const normalized = rawOutput.replace(/\r/g, '');
    const lines = normalized.split('\n');
    let lastPromptIndex = -1;

    for (let index = 0; index < lines.length; index += 1) {
      const sanitized = stripAnsi(lines[index]).trim();
      if (sanitized.endsWith('codex')) {
        lastPromptIndex = index;
      }
    }

    if (lastPromptIndex === -1) {
      return stripAnsi(normalized).trim();
    }

    const collected: string[] = [];
    let collecting = false;

    for (let cursor = lastPromptIndex + 1; cursor < lines.length; cursor += 1) {
      const originalLine = lines[cursor];
      const sanitized = stripAnsi(originalLine);
      const trimmed = sanitized.trim();

      if (!collecting) {
        if (!trimmed) {
          continue;
        }

        if (/^\[/.test(trimmed)) {
          break;
        }

        if (/^-+$/.test(trimmed)) {
          continue;
        }

        collected.push(sanitized.trimEnd());
        collecting = true;
        continue;
      }

      if (/^\[/.test(trimmed)) {
        break;
      }

      collected.push(sanitized.trimEnd());
    }

    if (collected.length === 0) {
      return stripAnsi(normalized).trim();
    }

    const result = collected.join('\n');
    return result.replace(/[\s\u00A0]+$/, '');
  };

  // Execute one-shot command handler with streaming
  const executeOneShotHandler = async (req: Request, res: Response) => {
    console.log('🎯 [AgentRouter] executeOneShotHandler (streaming) called');
    console.log('🎯 [AgentRouter] Request params:', req.params);
    console.log('🎯 [AgentRouter] Request body:', req.body);

    try {
      const { agentId } = req.params;
      const { provider, query, sessionId, model, streamId, suppressUserMessageLog } = req.body;

      if (!provider || !query) {
        console.log('❌ [AgentRouter] Missing provider or query');
        // Send error as SSE event
        res.write(`data: ${JSON.stringify({ type: 'error', error: 'Provider and query are required' })}\n\n`);
        res.end();
        return;
      }

      // Log streamId if provided (used for process tracking and cancellation)
      if (streamId) {
        console.log('📡 [AgentRouter] Stream ID for process tracking:', streamId);
      }

      if (suppressUserMessageLog) {
        console.log('🔇 [AgentRouter] Suppressing user message logging to conversation.jsonl');
      }

      if (!['claude', 'codex'].includes(provider)) {
        console.log('❌ [AgentRouter] Invalid provider specified:', provider);
        res.write(`data: ${JSON.stringify({ type: 'error', error: 'Provider must be "claude" or "codex"' })}\n\n`);
        res.end();
        return;
      }

      // Use provided sessionId or generate one
      const actualSessionId = sessionId || crypto.randomUUID();

      console.log('🚀 [AgentRouter] Executing one-shot for agent:', agentId);
      console.log('🚀 [AgentRouter] Provider (requested):', provider);
      if (model) {
        console.log('🚀 [AgentRouter] Model (requested):', model);
      }
      console.log('🚀 [AgentRouter] Session ID:', actualSessionId);
      console.log('🚀 [AgentRouter] Query:', query);

      const originalQuery: string = query;

      let agentConfig: AgentConfig | undefined;
      try {
        const fetched = await agentManagementService.getAgent(agentId);
        agentConfig = fetched ?? undefined;
      } catch (agentLookupError) {
        console.warn('⚠️ [AgentRouter] Unable to fetch agent config for system prompt:', agentLookupError);
      }
      const systemPromptForSession = agentConfig?.systemPrompt?.trim();

      // Execute CLI with streaming output
      await new Promise<void>(async (resolve) => {
        const { spawn } = require('child_process');
        const nodeExecutable = PathManager.getNodeExecutablePath();
        const fs = require('fs');

        // Use StorageManager to get the correct session path
        const sessionPath = storageManager.getFullFilePath(['agents', agentId, 'sessions', actualSessionId]);
        const sessionDirectoryAlreadyExisted = fs.existsSync(sessionPath);

        if (!sessionDirectoryAlreadyExisted) {
          fs.mkdirSync(sessionPath, { recursive: true });
        }

        let pendingSystemMessage: string | null = null;

        const sessionConfigPath = path.join(sessionPath, 'session-config.json');
        type SessionConfig = {
          provider: 'claude' | 'codex';
          model?: string | null;
          createdAt: string;
          updatedAt: string;
        };

        const normalizeModel = (value: unknown): string | undefined => {
          if (typeof value !== 'string') {
            return undefined;
          }
          const trimmed = value.trim();
          return trimmed.length > 0 ? trimmed : undefined;
        };

        const requestedModel = normalizeModel(model);

        let effectiveProvider = provider as 'claude' | 'codex';
        let effectiveModel = requestedModel;

        const persistSessionConfig = (config: SessionConfig) => {
          const payload: SessionConfig = {
            ...config,
            updatedAt: new Date().toISOString()
          };
          fs.writeFileSync(sessionConfigPath, JSON.stringify(payload, null, 2), 'utf-8');
          return payload;
        };

        let sessionConfig: SessionConfig | null = null;

        if (fs.existsSync(sessionConfigPath)) {
          try {
            const rawConfig = fs.readFileSync(sessionConfigPath, 'utf-8');
            const parsed = JSON.parse(rawConfig) as Partial<SessionConfig>;

            if (parsed.provider && ['claude', 'codex'].includes(parsed.provider)) {
              if (parsed.provider !== effectiveProvider) {
                console.log(
                  `ℹ️ [AgentRouter] Enforcing existing session provider ${parsed.provider} (requested ${effectiveProvider})`
                );
              }
              effectiveProvider = parsed.provider as 'claude' | 'codex';
            }

            if (typeof parsed.model === 'string' && parsed.model.trim().length > 0) {
              effectiveModel = parsed.model.trim();
            } else if (effectiveModel) {
              parsed.model = effectiveModel;
            }

            const createdAt = typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString();

            sessionConfig = persistSessionConfig({
              provider: effectiveProvider,
              model: parsed.model ?? null,
              createdAt,
              updatedAt: createdAt
            });
          } catch (configError) {
            console.warn('⚠️ [AgentRouter] Failed to read session-config.json, regenerating:', configError);
            const createdAt = new Date().toISOString();
            sessionConfig = persistSessionConfig({
              provider: effectiveProvider,
              model: effectiveModel ?? null,
              createdAt,
              updatedAt: createdAt
            });
          }
        } else {
          const createdAt = new Date().toISOString();
          sessionConfig = persistSessionConfig({
            provider: effectiveProvider,
            model: effectiveModel ?? null,
            createdAt,
            updatedAt: createdAt
          });
        }

        if (effectiveModel && effectiveModel !== requestedModel) {
          console.log(
            `ℹ️ [AgentRouter] Enforcing existing session model ${effectiveModel}${requestedModel ? ` (requested ${requestedModel})` : ''}`
          );
        }

        console.log('🚀 [AgentRouter] Provider (effective):', effectiveProvider);
        if (effectiveModel) {
          console.log('🚀 [AgentRouter] Model (effective):', effectiveModel);
        }

        const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
        let hasConversationHistory = false;

        if (sessionDirectoryAlreadyExisted) {
          try {
            if (fs.existsSync(conversationLogPath)) {
              const conversationStat = fs.statSync(conversationLogPath);
              hasConversationHistory = conversationStat.size > 0;
            }
          } catch (conversationStatError) {
            console.warn('⚠️ [AgentRouter] Failed to inspect existing conversation log:', conversationStatError);
          }
        }

        // Build conversation history prefill for both Claude and Codex
        const buildConversationPrefill = (providerName: string): string | null => {
          try {
            const fsSync = require('fs');

            if (!fsSync.existsSync(conversationLogPath)) {
              return null;
            }

            const raw = fsSync.readFileSync(conversationLogPath, 'utf-8').trim();
            if (!raw) {
              return null;
            }

            const lines = raw.split(/\r?\n/);
            const transcriptParts: string[] = [];

            for (const line of lines) {
              if (!line.trim()) {
                continue;
              }

              try {
                const entry = JSON.parse(line);
                if (!entry || typeof entry !== 'object') {
                  continue;
                }

                const role = typeof entry.role === 'string' ? entry.role.toLowerCase() : '';
                const roleLabel = role === 'assistant' ? 'Assistant' : role === 'user' ? 'User' : 'System';

                let content = '';
                if (typeof entry.content === 'string') {
                  content = entry.content;
                } else if (Array.isArray(entry.content)) {
                  content = entry.content
                    .map((chunk: any) => (typeof chunk?.text === 'string' ? chunk.text : ''))
                    .filter(Boolean)
                    .join('\n');
                }

                if (!content.trim()) {
                  continue;
                }

                transcriptParts.push(`${roleLabel}: ${content}`);
              } catch (parseError) {
                // Skip invalid lines
              }
            }

            if (transcriptParts.length === 0) {
              return null;
            }

            const transcript = transcriptParts.join('\n');
            return [
              `You are resuming an ongoing Aglit ${providerName} session.`,
              'Use the following conversation transcript to continue seamlessly:',
              '',
              transcript,
              '',
              'Continue the conversation naturally from this context.'
            ].join('\n');
          } catch (error) {
            console.warn(`⚠️ [AgentRouter] Failed to build ${providerName} conversation prefill:`, error);
            return null;
          }
        };

        const conversationPrefill = hasConversationHistory
          ? buildConversationPrefill(effectiveProvider === 'claude' ? 'Claude' : 'Codex')
          : null;

        if (conversationPrefill) {
          console.log(`📜 [AgentRouter] Conversation prefill built (${conversationPrefill.length} chars)`);
        }

        if (!['claude', 'codex'].includes(effectiveProvider)) {
          throw new Error(`Unknown provider: ${effectiveProvider}`);
        }

        // Build the effective query with conversation history and/or system prompt
        let effectiveQuery = query;
        if (conversationPrefill) {
          effectiveQuery = `${conversationPrefill}\n\nNew request: ${query}`;
        } else if (!hasConversationHistory && systemPromptForSession) {
          effectiveQuery = `System: ${systemPromptForSession}\n\n${query}`;
        }

        const appPath = PathManager.getAppInstallationPath();

        let codexPromptForLogging: string | null = null;

        if (effectiveProvider === 'codex') {
          const combinedPrompt = effectiveQuery;

          console.log(`📝 [AgentRouter] Codex final prompt (${combinedPrompt.length} chars):`);
          console.log(`   - Has conversation prefill: ${!!conversationPrefill}`);
          console.log(`   - Effective query: ${effectiveQuery.substring(0, 100)}...`);
          console.log(`   - Combined prompt preview: ${combinedPrompt.substring(0, 300)}...`);

          codexPromptForLogging = combinedPrompt;
        }

        // Log system prompt (only once per conversation) and then the user's message
        if (!hasConversationHistory && systemPromptForSession) {
          const systemEntry = {
            role: 'system' as const,
            content: systemPromptForSession,
            timestamp: new Date().toISOString(),
            metadata: {
              provider: effectiveProvider,
              mode: 'one-shot',
              ...(effectiveModel ? { model: effectiveModel } : {}),
              agentId,
              messageType: 'system_prompt'
            }
          };
          fs.appendFileSync(conversationLogPath, JSON.stringify(systemEntry) + '\n', 'utf-8');
          pendingSystemMessage = systemPromptForSession;
        }

        // Log the user's message to conversation.jsonl (unless suppressed)
        if (!suppressUserMessageLog) {
          const userLogEntry = {
            role: 'user',
            content: query,
            timestamp: new Date().toISOString(),
            metadata: {
              provider: effectiveProvider,
              mode: 'one-shot',
              ...(effectiveModel ? { model: effectiveModel } : {})
            }
          };
          fs.appendFileSync(conversationLogPath, JSON.stringify(userLogEntry) + '\n', 'utf-8');
          console.log('📝 [AgentRouter] Logged user message to conversation.jsonl');
        } else {
          console.log('🔇 [AgentRouter] Skipped logging user message to conversation.jsonl (suppressUserMessageLog=true)');
        }

        // Configure .claude.json for this session (if using Claude)
        if (effectiveProvider === 'claude') {
          const claudeConfigPath = path.join(os.homedir(), '.claude.json');
          let config: any = { projects: {} };

          if (fs.existsSync(claudeConfigPath)) {
            try {
              const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
              config = JSON.parse(configContent);
              if (!config.projects) {
                config.projects = {};
              }
            } catch (error) {
              console.warn('⚠️  Failed to parse existing .claude.json, creating new config');
              config = { projects: {} };
            }
          }

          // Add/update project config for this session
          const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
          const nodeExecutablePath = PathManager.getNodeExecutablePath();
          const mcpServerPath = PathManager.getMCPStandalonePath();

          config.projects[sessionPath] = {
            ...config.projects[sessionPath],
            mcpServers: {
              ...(config.projects[sessionPath]?.mcpServers || {}),
              [serverName]: {
                type: 'stdio',
                command: nodeExecutablePath,
                args: [
                  mcpServerPath,
                  '--agent-id',
                  agentId
                ],
                env: {
                  AGLIT_AI_PATH: appPath,
                  AGLIT_SESSION_PATH: sessionPath
                }
              }
            },
            allowedTools: config.projects[sessionPath]?.allowedTools || [],
            hasTrustDialogAccepted: config.projects[sessionPath]?.hasTrustDialogAccepted || false,
            bypassPermissionsModeAccepted: true  // Enable bypass for one-shot mode
          };

          // Write back to file
          fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');
        }

        const invocationSpec = await providerInvocationService.createInvocationSpec({
          provider: effectiveProvider,
          agentId,
          sessionId: actualSessionId,
          sessionPath,
          prompt: effectiveQuery,
          agentConfig,
          workingDirectory: sessionPath
        });

        let invocationCleanup: (() => Promise<void>) | undefined = invocationSpec.cleanup;
        const invocationTerminate = invocationSpec.terminate;
        let invocationTerminateCalled = false;

        const startTime = Date.now();
        let finished = false;
        let assistantOutput = ''; // Accumulate assistant response for logging
        let clientDisconnected = false;
        let terminationTimeout: NodeJS.Timeout | null = null;

        const safeWrite = (event: Record<string, unknown>) => {
          if (clientDisconnected || res.writableEnded) {
            return;
          }

          try {
            // Only log non-verbose events (skip thinking_full_replace spam)
            const eventType = typeof event?.type === 'string' ? event.type : 'unknown';
            const shouldLog = !['thinking_full_replace', 'thinking'].includes(eventType);

            if (shouldLog) {
              console.log('[One-shot][SSE]', eventType, JSON.stringify(event).slice(0, 200));
            }

            res.write(`data: ${JSON.stringify(event)}\n\n`);
          } catch (writeError) {
            console.warn('⚠️ [AgentRouter] Failed to send SSE event:', writeError);
          }
        };

        if (pendingSystemMessage) {
          safeWrite({ type: 'system_message', data: pendingSystemMessage, provider: effectiveProvider });
          pendingSystemMessage = null;
        }

        if (effectiveProvider === 'codex') {
          const previewSource = codexPromptForLogging ?? (typeof originalQuery === 'string' ? originalQuery : '');
          const previewPrompt = previewSource.replace(/\s+/g, ' ').slice(0, 200);
          console.log('🔧 [AgentRouter] Executing Codex command', {
            command: invocationSpec.displayCommand,
            aglitSessionId: actualSessionId,
            promptPreview: previewPrompt
          });
        } else {
          console.log('🔧 [AgentRouter] Executing:', invocationSpec.displayCommand);
        }
        console.log('\n========== ONE-SHOT TERMINAL OUTPUT START ==========');

        // Send start event
        safeWrite({ type: 'start' });

        const env: NodeJS.ProcessEnv = invocationSpec.env;

        if (effectiveProvider === 'codex') {
          try {
            const codexServerName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
            const spawnSync = require('child_process').spawnSync;
            const codexCliExecutable = PathManager.getCodexCliPath();
            const mcpServerPath = PathManager.getMCPStandalonePath();

            const removeCodexServers = () => {
              const serversToRemove = new Set<string>();

              const collectServersFromJson = () => {
                try {
                  const listResult = spawnSync(
                    nodeExecutable,
                    [
                      codexCliExecutable,
                      'mcp',
                      'list',
                      '--json'
                    ],
                    {
                      env: process.env,
                      stdio: ['ignore', 'pipe', 'pipe'],
                      encoding: 'utf8'
                    }
                  );

                  if (!listResult.error && typeof listResult.stdout === 'string' && listResult.stdout.trim()) {
                    try {
                      const parsed = JSON.parse(listResult.stdout.trim());
                      const extract = (value: any): string[] => {
                        if (Array.isArray(value)) {
                          return value
                            .map(entry => typeof entry?.name === 'string' ? entry.name.trim() : null)
                            .filter((name): name is string => Boolean(name));
                        }
                        return [];
                      };

                      const fromRoot = extract(parsed);
                      const fromServersArray = extract((parsed as any)?.servers);

                      [...fromRoot, ...fromServersArray].forEach(name => {
                        if (name) {
                          serversToRemove.add(name);
                        }
                      });
                    } catch (parseError) {
                      console.warn('⚠️ [AgentRouter] Failed to parse Codex MCP list JSON:', parseError);
                    }
                  }
                } catch (jsonError) {
                  console.warn('⚠️ [AgentRouter] Failed to list Codex MCP servers with --json:', jsonError);
                }
              };

              const collectServersFromText = () => {
                try {
                  const listResult = spawnSync(
                    nodeExecutable,
                    [
                      codexCliExecutable,
                      'mcp',
                      'list'
                    ],
                    {
                      env: process.env,
                      stdio: ['ignore', 'pipe', 'pipe'],
                      encoding: 'utf8'
                    }
                  );

                  const stdout = typeof listResult.stdout === 'string' ? listResult.stdout : '';
                  stdout
                    .split(/\r?\n/)
                    .map((line: string) => line.trim())
                    .forEach((line: string) => {
                      const match = line.match(/^([A-Za-z0-9._-]+):/);
                      if (match && match[1]) {
                        serversToRemove.add(match[1]);
                      }
                    });
                } catch (textError) {
                  console.warn('⚠️ [AgentRouter] Failed to list Codex MCP servers (text mode):', textError);
                }
              };

              collectServersFromJson();
              if (serversToRemove.size === 0) {
                collectServersFromText();
              }

              // Ensure the target server is removed even if listing returned nothing
              serversToRemove.add(codexServerName);

              for (const serverName of serversToRemove) {
                try {
                  spawnSync(
                    nodeExecutable,
                    [
                      codexCliExecutable,
                      'mcp',
                      'remove',
                      serverName
                    ],
                    {
                      env: process.env,
                      stdio: 'ignore'
                    }
                  );
                } catch (removeError) {
                  console.warn(`⚠️ [AgentRouter] Failed to remove Codex MCP server ${serverName}:`, removeError);
                }
              }
            };

            removeCodexServers();

            try {
              const setupResult = spawnSync(
                nodeExecutable,
                [
                  codexCliExecutable,
                  'mcp',
                  'add',
                  codexServerName,
                  nodeExecutable,
                  '--',
                  mcpServerPath,
                  '--agent-id',
                  agentId,
                  '--session-id',
                  actualSessionId  // Pass session identifier for MCP session resolution
                ],
                {
                  env: process.env,
                  stdio: 'ignore'
                }
              );

              if (setupResult.error) {
                console.warn('⚠️ [AgentRouter] Codex MCP add process error:', setupResult.error);
              }
            } catch (setupError) {
              console.warn('⚠️ [AgentRouter] Failed to configure Codex MCP server:', setupError);
            }
          } catch (codexEnvError) {
            console.warn('⚠️ [AgentRouter] Failed to prepare Codex environment directories:', codexEnvError);
          }
        }

        const usePtyForClaude = invocationSpec.usePty;
        const { EventEmitter } = require('events');

        let childProcess: any;
        let childExitCode: number | null = null;
        let childExitSignal: string | null = null;

        if (usePtyForClaude) {
          const pty = require('node-pty');
          const cols = Number(process.stdout?.columns) || Number(process.env.COLUMNS) || 120;
          const rows = Number(process.stdout?.rows) || Number(process.env.LINES) || 30;
          const ptyProcess = pty.spawn(invocationSpec.exec, invocationSpec.args, {
            cwd: invocationSpec.cwd,
            env,
            cols,
            rows,
            name: 'xterm-256color'
          });

          const stdoutEmitter = new EventEmitter();
          (stdoutEmitter as any).setEncoding = () => { /* no-op */ };

          const stderrEmitter = new EventEmitter();
          (stderrEmitter as any).setEncoding = () => { /* no-op */ };

          ptyProcess.onData((chunk: string) => {
            stdoutEmitter.emit('data', chunk);
          });

          ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal: number | string }) => {
            childExitCode = typeof exitCode === 'number' ? exitCode : null;
            childExitSignal = typeof signal === 'string' ? signal : null;
            stdoutEmitter.emit('end');
            stdoutEmitter.emit('close');
            stderrEmitter.emit('close');
          });

          ptyProcess.on('error', (err: Error) => {
            stdoutEmitter.emit('error', err);
            stderrEmitter.emit('error', err);
          });

          childProcess = {
            stdout: stdoutEmitter,
            stderr: stderrEmitter,
            stdin: null,
            kill: (signal: NodeJS.Signals = 'SIGTERM') => {
              try {
                ptyProcess.kill(signal);
              } catch (error) {
                console.warn('⚠️ [AgentRouter] Failed to terminate PTY Claude process:', error);
              }
            },
            on: (event: string, handler: (...args: any[]) => void) => {
              if (event === 'close') {
                ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal: number | string }) => {
                  childExitCode = typeof exitCode === 'number' ? exitCode : null;
                  childExitSignal = typeof signal === 'string' ? signal : null;
                  handler(childExitCode ?? 0);
                });
              } else if (event === 'error') {
                ptyProcess.on('error', handler);
              }
            },
            get exitCode() {
              return childExitCode;
            },
            get signalCode() {
              return childExitSignal;
            }
          };
        } else {
          childProcess = spawn(invocationSpec.exec, invocationSpec.args, {
            cwd: invocationSpec.cwd,
            env,
            stdio: ['pipe', 'pipe', 'pipe']
          });
        }

        const terminateChild = (signal: NodeJS.Signals = 'SIGTERM') => {
          if (childExitCode !== null || childExitSignal !== null) {
            return;
          }

          try {
            childProcess.kill(signal);
            console.log(`🛑 [AgentRouter] Sent ${signal} to one-shot CLI process`);
          } catch (killError) {
            console.warn('⚠️ [AgentRouter] Failed to terminate CLI process:', killError);
          }

          if (!invocationTerminateCalled && invocationTerminate) {
            invocationTerminateCalled = true;
            invocationTerminate(signal).catch((terminateError: unknown) => {
              console.warn('⚠️ [AgentRouter] Failed to terminate provider container:', terminateError);
            });
          }
        };

        // Store process reference for cancellation (if streamId provided)
        if (streamId && childProcess) {
          registerExecuteOneShotProcess(streamId, {
            process: childProcess,
            agentId,
            startTime: Date.now(),
            sessionId: actualSessionId,
            writeEvent: safeWrite,
            terminate: terminateChild
          });
          console.log(`📦 [AgentRouter] Stored CLI process for streamId: ${streamId}`);
        }

        const handleClientDisconnect = () => {
          if (clientDisconnected) {
            return;
          }

          clientDisconnected = true;

          if (finished) {
            return;
          }

          console.log('🛑 [AgentRouter] Client disconnected from one-shot stream; terminating CLI process');
          terminateChild('SIGTERM');

          terminationTimeout = setTimeout(() => {
            if (childExitCode === null && childExitSignal === null) {
              console.log('🛑 [AgentRouter] Force killing CLI process after disconnect');
              terminateChild('SIGKILL');
            }
          }, 5000);
        };

        req.on('aborted', handleClientDisconnect);
        res.on('close', handleClientDisconnect);

        if (!usePtyForClaude) {
          // Set streams to raw mode to avoid buffering
          if (childProcess.stdout) {
            childProcess.stdout.setEncoding('utf8');
          }
          if (childProcess.stderr) {
            childProcess.stderr.setEncoding('utf8');
          }

          // Close stdin so the CLI can't place the parent terminal into raw mode
          childProcess.stdin?.end();
        }

        // Watch for tool-use/*.json files to stream MCP tool execution events in real-time
        // This is needed because Codex CLI doesn't emit MCP tool events in its JSON stream
        const toolUseDir = path.join(sessionPath, 'tool-use');
        const processedToolFiles = new Set<string>();
        let watcher: any = null;

        console.log('🔍 [AgentRouter] About to set up file watcher for:', toolUseDir);

        // Ensure tool-use directory exists
        if (!fs.existsSync(toolUseDir)) {
          fs.mkdirSync(toolUseDir, { recursive: true });
          console.log('📁 [AgentRouter] Created tool-use directory:', toolUseDir);
        } else {
          console.log('📁 [AgentRouter] Tool-use directory already exists:', toolUseDir);
        }

        try {
          watcher = fs.watch(toolUseDir, (eventType: string, filename: string) => {
            console.log(`📂 [AgentRouter] File watcher triggered: eventType=${eventType}, filename=${filename}`);

            if (!filename || !filename.endsWith('.json')) {
              console.log(`⏭️ [AgentRouter] Skipping non-JSON file: ${filename}`);
              return;
            }

            if (processedToolFiles.has(filename)) {
              console.log(`⏭️ [AgentRouter] Skipping already processed file: ${filename}`);
              return;
            }

            const toolFilePath = path.join(toolUseDir, filename);

            try {
              // Check if file exists and is readable
              if (!fs.existsSync(toolFilePath)) return;

              // Read and parse the tool file
              const toolFileContent = fs.readFileSync(toolFilePath, 'utf-8');
              const toolData = JSON.parse(toolFileContent);

              // Mark as processed
              processedToolFiles.add(filename);

              // Skip emitting tool events for Claude provider - Claude already emits these in its JSON stream
              // Only emit for Codex since it doesn't emit MCP tool events
              if (effectiveProvider === 'claude') {
                console.log('⏭️ [AgentRouter] Skipping tool event emission for Claude provider (already in JSON stream)');
                return;
              }

              // Extract timestamp from filename (format: 2025-10-01T16-51-58Z_id.json)
              const timestampMatch = filename.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)/);
              const timestamp = timestampMatch
                ? timestampMatch[1].replace(/-(\d{2})-(\d{2})Z$/, ':$1:$2Z') // Convert back to ISO format
                : new Date().toISOString();

              // Extract tool execution info
              const toolExecution = {
                id: filename.replace('.json', ''),
                toolName: toolData.request?.toolName || toolData.toolName || 'unknown',
                arguments: toolData.request?.arguments || toolData.arguments || {},
                timestamp
              };

              console.log('🔧 [AgentRouter] MCP tool execution detected for Codex:', toolExecution.toolName);

              // Tool-use files are written when complete, so send both start and complete events
              // Send tool_start event
              safeWrite({
                type: 'tool_start',
                data: toolExecution
              });

              // Send tool_complete event with full tool data (request + response)
              const toolComplete = {
                ...toolExecution,
                result: toolData.response || toolData.result,
                isError: toolData.isError || false,
                // Include full tool data for debugging
                fullToolData: toolData
              };

              console.log('✅ [AgentRouter] MCP tool execution completed for Codex:', toolExecution.toolName);

              safeWrite({
                type: 'tool_complete',
                data: toolComplete
              });
            } catch (parseError) {
              console.warn('⚠️ [AgentRouter] Failed to parse tool file:', filename, parseError);
            }
          });

          console.log('👀 [AgentRouter] Watching for MCP tool files in:', toolUseDir);
        } catch (watchError) {
          console.warn('⚠️ [AgentRouter] Failed to setup file watcher:', watchError);
        }

        const isCodexProvider = effectiveProvider === 'codex';
        const isClaudeProvider = effectiveProvider === 'claude';

        // Track tool executions for persistence to conversation.jsonl
        const toolExecutions: any[] = [];

        let codexLineBuffer = '';
        let codexPendingTool: CodexToolExecutionState | null = null;
        let lastClaudeThinkingSnapshot = '';
        let claudeLastFlush = Date.now();
        let pendingClaudeSnapshot: string | null = null;
        let claudeBuffer = '';

        const safeParseJson = (value: string) => {
          try {
            return JSON.parse(value);
          } catch (_) {
            return null;
          }
        };

        // Helper to log assistant messages immediately to conversation.jsonl
        const logAssistantMessage = (content: string) => {
          if (!content.trim()) return;

          try {
            const assistantLogEntry = {
              role: 'assistant',
              content,
              timestamp: new Date().toISOString(),
              metadata: {
                provider: effectiveProvider,
                mode: 'one-shot'
              }
            };
            fs.appendFileSync(conversationLogPath, JSON.stringify(assistantLogEntry) + '\n', 'utf-8');
          } catch (error) {
            console.warn('⚠️ [AgentRouter] Failed to log assistant message:', error);
          }
        };

        const parseCodexTimestamp = (value: string | undefined) => {
          if (!value) {
            return new Date().toISOString();
          }

          const normalized = value.endsWith('Z') ? value : `${value}Z`;
          const parsed = new Date(normalized);
          if (Number.isNaN(parsed.getTime())) {
            return new Date().toISOString();
          }
          return parsed.toISOString();
        };

        const emitCodexToolStart = (toolState: CodexToolExecutionState) => {
          const timestampIso = toolState.startedAtIso || new Date().toISOString();
          const startEvent = {
            type: 'tool_start',
            data: {
              id: toolState.id,
              toolName: toolState.toolName,
              arguments: toolState.arguments,
              timestamp: new Date(timestampIso)
            }
          };

          safeWrite({
            ...startEvent,
            data: {
              ...startEvent.data,
              timestamp: timestampIso
            }
          });
        };

        const normalizeCodexResponse = (rawResult: any, isError: boolean) => {
          if (rawResult && typeof rawResult === 'object') {
            const response = rawResult;
            response.isError = Boolean(isError || response.isError);
            response._meta = {
              ...(response._meta || {}),
              source: 'codex'
            };
            return response;
          }

          const fallbackText = typeof rawResult === 'string'
            ? rawResult
            : JSON.stringify(rawResult, null, 2);

          return {
            content: [
              { type: 'text', text: fallbackText }
            ],
            isError: Boolean(isError),
            _meta: {
              source: 'codex'
            }
          };
        };

        const finalizeCodexTool = (toolState: CodexToolExecutionState | null, rawResult: any) => {
          if (!toolState) return;

          try {
            const timestampIso = toolState.completedAtIso || toolState.startedAtIso || new Date().toISOString();
            const safeTimestamp = timestampIso.replace(/:/g, '-').replace(/\./g, '-');
            const suffix = toolState.id.slice(-8);
            const fileName = `${safeTimestamp}_${suffix}.json`;
            const filePath = path.join(toolUseDir, fileName);
            toolState.fileName = fileName;
            toolState.filePath = filePath;

            processedToolFiles.add(fileName);

            const normalizedResponse = normalizeCodexResponse(rawResult, Boolean(toolState.isError || rawResult?.isError));

            const responseMetadata = normalizedResponse && typeof normalizedResponse === 'object'
              ? (normalizedResponse.metadata || normalizedResponse._meta?.metadata)
              : undefined;

            const associatedSessionId = responseMetadata?.sessionId || toolState.arguments?.sessionId;
            const associatedAgentId = responseMetadata?.agentId || toolState.arguments?.agentId;

            const toolData = {
              request: {
                toolName: toolState.toolName,
                arguments: toolState.arguments
              },
              response: normalizedResponse,
              isError: Boolean(toolState.isError || normalizedResponse.isError),
              metadata: {
                provider: effectiveProvider,
                callId: toolState.id,
                startedAt: toolState.startedAtIso,
                completedAt: toolState.completedAtIso,
                sessionId: associatedSessionId,
                agentId: associatedAgentId
              }
            };

            fs.writeFileSync(filePath, JSON.stringify(toolData, null, 2), 'utf-8');

            try {
              const toolLogEntry = {
                role: 'tool',
                tool_name: toolState.toolName,
                tool_use_id: toolState.id,
                content: normalizedResponse || '',
                arguments: toolState.arguments,
                is_error: Boolean(toolState.isError || normalizedResponse.isError),
                timestamp: timestampIso,
                metadata: {
                  provider: effectiveProvider,
                  mode: 'one-shot',
                  ...(associatedSessionId ? { sessionId: associatedSessionId } : {}),
                  ...(associatedAgentId ? { agentId: associatedAgentId } : {})
                }
              };
              fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
            } catch (logError) {
              console.warn('⚠️ [AgentRouter] Failed to log Codex tool execution:', logError);
            }

            const completeEvent = {
              type: 'tool_complete',
              data: {
                id: toolState.id,
                toolName: toolState.toolName,
                arguments: toolState.arguments,
                timestamp: timestampIso,
                result: normalizedResponse,
                isError: Boolean(toolState.isError || normalizedResponse.isError),
                filePath,
                metadata: toolData.metadata,
                fullToolData: toolData
              }
            };

            safeWrite(completeEvent);
          } catch (error) {
            console.warn('⚠️ [One-shot] Failed to record Codex tool execution:', error);
          }
        };

        const processCodexOutputLine = (rawLine: string) => {
          if (!isCodexProvider) return;

          const trimmedLine = rawLine.trim();
          const sanitizedLine = stripAnsi(trimmedLine);
          if (!trimmedLine) {
            return;
          }

          const toolStartMatch = sanitizedLine.match(/^\[(.+?)\]\s+tool\s+([A-Za-z0-9_.-]+)\((.*)\)$/);
          if (toolStartMatch) {
            if (codexPendingTool && codexPendingTool.collectingResult && codexPendingTool.resultLines.length > 0) {
              const pendingResult = safeParseJson(codexPendingTool.resultLines.join('\n'));
              finalizeCodexTool(codexPendingTool, pendingResult ?? codexPendingTool.resultLines.join('\n'));
            }

            let parsedArguments: Record<string, any> = {};
            if (toolStartMatch[3]) {
              try {
                parsedArguments = JSON.parse(toolStartMatch[3]);
              } catch (parseError) {
                console.warn('⚠️ [One-shot] Failed to parse Codex tool arguments:', parseError);
              }
            }

            const startedAtIso = parseCodexTimestamp(toolStartMatch[1]);

            codexPendingTool = {
              id: crypto.randomUUID(),
              toolName: toolStartMatch[2],
              arguments: parsedArguments,
              startedAtIso,
              completedAtIso: undefined,
              waitingForResult: false,
              collectingResult: false,
              resultLines: [],
              isError: false
            };
            emitCodexToolStart(codexPendingTool);
            return;
          }

          if (codexPendingTool && !codexPendingTool.collectingResult) {
            const toolResultHeaderMatch = sanitizedLine.match(/^\[(.+?)\]\s+([A-Za-z0-9_.-]+)\((.*)\)\s+(success|error)[^:]*:/i);
            if (toolResultHeaderMatch && toolResultHeaderMatch[2] === codexPendingTool.toolName) {
              codexPendingTool.completedAtIso = parseCodexTimestamp(toolResultHeaderMatch[1]);
              codexPendingTool.isError = toolResultHeaderMatch[4].toLowerCase() !== 'success';
              codexPendingTool.waitingForResult = true;
              codexPendingTool.resultLines = [];
              return;
            }
          }

          if (codexPendingTool && codexPendingTool.waitingForResult) {
            codexPendingTool.waitingForResult = false;
            codexPendingTool.collectingResult = true;
            codexPendingTool.resultLines = sanitizedLine ? [sanitizedLine] : [];

            if (sanitizedLine.startsWith('{') || sanitizedLine.startsWith('[')) {
              const immediateParse = safeParseJson(sanitizedLine);
              if (immediateParse !== null) {
                finalizeCodexTool(codexPendingTool, immediateParse);
                codexPendingTool = null;
              }
            } else if (!trimmedLine) {
              finalizeCodexTool(codexPendingTool, {
                content: [{ type: 'text', text: '' }],
                isError: codexPendingTool.isError
              });
              codexPendingTool = null;
            }
            return;
          }

          if (codexPendingTool && codexPendingTool.collectingResult) {
            if (sanitizedLine === '') {
              const textResult = codexPendingTool.resultLines.join('\n').trim();
              finalizeCodexTool(codexPendingTool, textResult || {
                content: [{ type: 'text', text: '' }],
                isError: codexPendingTool.isError
              });
              codexPendingTool = null;
              return;
            }

            codexPendingTool.resultLines.push(sanitizedLine);
            const joined = codexPendingTool.resultLines.join('\n');
            const parsed = safeParseJson(joined);
            if (parsed !== null) {
              finalizeCodexTool(codexPendingTool, parsed);
              codexPendingTool = null;
            }
          }
        };

        const processCodexChunk = (chunk: string) => {
          if (!isCodexProvider) return;

          codexLineBuffer += chunk;
          let newlineIndex = codexLineBuffer.indexOf('\n');

          while (newlineIndex !== -1) {
            const line = codexLineBuffer.slice(0, newlineIndex);
            codexLineBuffer = codexLineBuffer.slice(newlineIndex + 1);
            processCodexOutputLine(line);
            newlineIndex = codexLineBuffer.indexOf('\n');
          }
        };

        // Stream stdout chunks in real-time
        // JSON line buffer for parsing NDJSON events
        let jsonLineBuffer = '';

        // Stream stdout chunks in real-time (now parsing JSON events)
        const CODEx_LEADING_TIMESTAMP = /^\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]\s*(.*)$/;
        const CODEx_TRAILING_TOOL = /^\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]\s+tool\s+/i;

        const parseCodexMessageLine = (value: string): { text: string; timestamp: Date } | null => {
          const trimmed = value.trim();
          if (!trimmed) {
            return null;
          }

          if (STATUS_LINE_REGEX.test(trimmed)) {
            return null;
          }

          if (trimmed.startsWith('OpenAI Codex')) {
            return null;
          }

          if (trimmed.includes('[FileStorageManager]') || trimmed.includes('[AgentManagement]')) {
            return null;
          }

          if (/\btool\s+[A-Za-z0-9_.-]+\(/i.test(trimmed)) {
            return null;
          }

          if (/\b(success|error)\b/i.test(trimmed) && trimmed.includes(')')) {
            return null;
          }

          let candidate = trimmed;
          const trailingIndex = candidate.indexOf('[20');
          if (trailingIndex > 0) {
            const trailingChunk = candidate.slice(trailingIndex);
            if (CODEx_TRAILING_TOOL.test(trailingChunk)) {
              candidate = candidate.slice(0, trailingIndex).trimEnd();
            }
          }

          let timestamp = new Date();
          let text = candidate;
          const leadingMatch = candidate.match(CODEx_LEADING_TIMESTAMP);
          if (leadingMatch) {
            const iso = parseCodexTimestamp(leadingMatch[1]);
            const parsedDate = new Date(iso);
            if (!Number.isNaN(parsedDate.getTime())) {
              timestamp = parsedDate;
            }
            text = leadingMatch[2]?.trim() ?? '';
          }

          if (!text) {
            return null;
          }

          return { text, timestamp };
        };

        const handleStdoutChunk = (rawChunk: string) => {
          const strippedChunk = stripAnsi(rawChunk);
          if (isCodexProvider) {
            processCodexChunk(strippedChunk);
          }

          if (!strippedChunk.trim()) {
            return;
          }

          // Add to line buffer
          jsonLineBuffer += strippedChunk;

          // Process complete JSON lines
          let newlineIndex = jsonLineBuffer.indexOf('\n');
          while (newlineIndex !== -1) {
            const rawLine = jsonLineBuffer.slice(0, newlineIndex);
            jsonLineBuffer = jsonLineBuffer.slice(newlineIndex + 1);

            const line = rawLine.trim();

            // Skip non-JSON lines (stderr debug messages, etc)
            if (!line.startsWith('{')) {
              console.log('📤 [Non-JSON output]', line);

              if (isCodexProvider) {
                const normalizedLine = line.replace(/\u001b\[[0-9;]*m/g, '');
                const parsedLine = parseCodexMessageLine(normalizedLine);
                if (parsedLine) {
                  assistantOutput = assistantOutput
                    ? `${assistantOutput}${assistantOutput.endsWith('\n') ? '' : '\n'}${parsedLine.text}`
                    : parsedLine.text;

                  safeWrite({
                    type: 'message_added',
                    message: {
                      role: 'assistant',
                      content: parsedLine.text,
                      timestamp: parsedLine.timestamp
                    }
                  });
                }
              }

              newlineIndex = jsonLineBuffer.indexOf('\n');
              continue;
            }

            // Parse JSON event
            try {
              const event = JSON.parse(line);

              if (isClaudeProvider) {
                // Handle Claude JSON events
                if (event.type === 'system' && event.subtype === 'init') {
                  // Session initialization (debug only, don't send to frontend)
                  console.log('✅ [Claude] Session init:', event.session_id);
                } else if (event.type === 'assistant' && event.message?.content) {
                  // Process message content array
                  for (const content of event.message.content) {
                    if (content.type === 'tool_use') {
                      // Tool execution start
                      const toolStartData = {
                        id: content.id,
                        toolName: content.name,
                        arguments: content.input,
                        timestamp: new Date()
                      };

                      // Track for persistence (will be merged with result later)
                      toolExecutions.push(toolStartData);

                      safeWrite({
                        type: 'tool_start',
                        data: toolStartData
                      });
                    } else if (content.type === 'text' && content.text) {
                      // Assistant text output - log immediately as separate message
                      logAssistantMessage(content.text);
                      assistantOutput += content.text;

                      // Send as message_added event (like Codex) to avoid concatenation
                      safeWrite({
                        type: 'message_added',
                        message: {
                          role: 'assistant',
                          content: content.text,
                          timestamp: new Date()
                        }
                      });
                    }
                  }
                } else if (event.type === 'user' && event.message?.content) {
                  // Handle user messages (which contain tool_result)
                  for (const content of event.message.content) {
                    if (content.type === 'tool_result') {
                      // Tool execution complete - merge with existing tool_use entry
                      const existingTool = toolExecutions.find(t => t.id === content.tool_use_id);
                      if (existingTool) {
                        // Merge result into existing entry
                        existingTool.result = content.content;
                        existingTool.isError = content.is_error || false;
                        existingTool.completedAt = new Date();

                        // Log tool to conversation.jsonl immediately with result
                        try {
                          const toolLogEntry = {
                            role: 'tool',
                            tool_name: existingTool.toolName,
                            tool_use_id: existingTool.id,
                            content: existingTool.result || '',
                            arguments: existingTool.arguments,
                            is_error: existingTool.isError || false,
                            timestamp: existingTool.timestamp.toISOString(),
                            metadata: {
                              provider: effectiveProvider,
                              mode: 'one-shot'
                            }
                          };
                          fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
                          console.log(`📝 [Claude] Logged tool result for ${existingTool.toolName}`);
                        } catch (error) {
                          console.warn('⚠️  [AgentRouter] Failed to log tool execution:', error);
                        }

                        safeWrite({
                          type: 'tool_complete',
                          data: {
                            id: existingTool.id,
                            toolName: existingTool.toolName,
                            arguments: existingTool.arguments,
                            result: existingTool.result,
                            isError: existingTool.isError,
                            timestamp: existingTool.timestamp
                          }
                        });
                      } else {
                        console.warn('⚠️  [Claude] Received tool_result without matching tool_use:', content.tool_use_id);
                      }
                    }
                  }
                } else if (event.type === 'result') {
                  // Final result with usage/cost
                  console.log('💰 [Claude] Cost:', event.total_cost_usd, 'Usage:', event.usage);
                }
              } else if (isCodexProvider) {
                // Handle Codex JSON events
                if (event.type === 'session.created') {
                  console.log('✅ [Codex] Session created:', event.session_id);
                } else if (event.type === 'item.completed' && event.item) {
                  const item = event.item;
                  console.log(`🔍 [Codex] item.completed - item_type: ${item.item_type}, keys: ${Object.keys(item).join(', ')}`);

                  if (item.item_type === 'reasoning' && item.text) {
                    // Reasoning/thinking output - log as assistant message
                    console.log('💭 [Codex] Reasoning:', item.text);
                    logAssistantMessage(item.text);
                    assistantOutput += item.text + '\n\n';

                    // Send SSE event for this reasoning message as a separate message
                    safeWrite({
                      type: 'message_added',
                      message: {
                        role: 'assistant',
                        content: item.text,
                        timestamp: new Date()
                      }
                    });
                  } else if (item.item_type === 'command_execution') {
                    // Shell command execution
                    const toolData = {
                      id: item.id,
                      toolName: 'Bash',
                      arguments: { command: item.command },
                      result: item.aggregated_output,
                      isError: item.exit_code !== 0,
                      timestamp: new Date()
                    };

                    // Track for persistence
                    toolExecutions.push(toolData);

                    // Log tool to conversation.jsonl immediately
                    try {
                      const toolLogEntry = {
                        role: 'tool',
                        tool_name: toolData.toolName,
                        tool_use_id: toolData.id,
                        content: toolData.result || '',
                        arguments: toolData.arguments,
                        is_error: toolData.isError || false,
                        timestamp: toolData.timestamp.toISOString(),
                        metadata: {
                          provider: effectiveProvider,
                          mode: 'one-shot'
                        }
                      };
                      fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
                    } catch (error) {
                      console.warn('⚠️  [AgentRouter] Failed to log tool execution:', error);
                    }

                    safeWrite({
                      type: 'tool_complete',
                      data: toolData
                    });
                  } else if (item.item_type === 'mcp_tool_execution') {
                    // MCP tool execution
                    const toolData = {
                      id: item.id,
                      toolName: item.tool_name || 'Unknown',
                      arguments: item.arguments || {},
                      result: item.result,
                      isError: item.is_error || false,
                      timestamp: new Date()
                    };

                    // Track for persistence
                    toolExecutions.push(toolData);

                    // Log tool to conversation.jsonl immediately
                    try {
                      const toolLogEntry = {
                        role: 'tool',
                        tool_name: toolData.toolName,
                        tool_use_id: toolData.id,
                        content: toolData.result || '',
                        arguments: toolData.arguments,
                        is_error: toolData.isError || false,
                        timestamp: toolData.timestamp.toISOString(),
                        metadata: {
                          provider: effectiveProvider,
                          mode: 'one-shot'
                        }
                      };
                      fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
                    } catch (error) {
                      console.warn('⚠️  [AgentRouter] Failed to log tool execution:', error);
                    }

                    safeWrite({
                      type: 'tool_complete',
                      data: toolData
                    });
                  } else if (item.item_type === 'assistant_message' && item.text) {
                    // Assistant message - log immediately as separate message
                    logAssistantMessage(item.text);
                    assistantOutput += item.text;

                    // Send SSE event for final assistant message
                    safeWrite({
                      type: 'message_added',
                      message: {
                        role: 'assistant',
                        content: item.text,
                        timestamp: new Date()
                      }
                    });
                  }
                } else if (event.type === 'item.started' && event.item) {
                  // Tool execution started
                  const item = event.item;
                  if (item.item_type === 'command_execution' || item.item_type === 'mcp_tool_execution') {
                    safeWrite({
                      type: 'tool_start',
                      data: {
                        id: item.id,
                        toolName: item.item_type === 'command_execution' ? 'Bash' : (item.tool_name || 'Unknown'),
                        arguments: item.item_type === 'command_execution' ? { command: item.command } : (item.arguments || {}),
                        timestamp: new Date()
                      }
                    });
                  }
                }
              }
            } catch (parseError) {
              if (parseError instanceof SyntaxError) {
                // Likely incomplete JSON chunk; restore to buffer and wait for more data
                jsonLineBuffer = rawLine + '\n' + jsonLineBuffer;
                break;
              }

              console.warn('⚠️ [JSON Parse Error]', line, parseError);
            }

            newlineIndex = jsonLineBuffer.indexOf('\n');
          }
        };

        let childErrorOutput = '';

        if (usePtyForClaude) {
          childProcess.stdout.on('data', (data: string) => handleStdoutChunk(data));
        } else if (childProcess.stdout) {
          childProcess.stdout.on('data', (data: Buffer) => handleStdoutChunk(data.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n')));
        }

        // Stream stderr chunks in real-time
        if (!usePtyForClaude && childProcess.stderr) {
          childProcess.stderr.on('data', (data: Buffer) => {
            const rawErrorChunk = data.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const chunk = stripAnsi(rawErrorChunk);

            // JSON mode: stderr is only for debug logs, don't send to frontend
            // All important events (tool executions, output) come through stdout as JSON
            console.log('⚠️ [stderr]', chunk.replace(/\n/g, '\\n'));
            if (chunk.trim()) {
              childErrorOutput += `${chunk}\n`;
            }
          });
        }

        // Clean up function for bypassPermissionsModeAccepted flag
        const cleanupBypassFlag = () => {
          if (effectiveProvider === 'claude') {
            try {
              const claudeConfigPath = path.join(os.homedir(), '.claude.json');
              if (fs.existsSync(claudeConfigPath)) {
                const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
                const config = JSON.parse(configContent);

                if (config.projects?.[sessionPath]?.bypassPermissionsModeAccepted) {
                  delete config.projects[sessionPath].bypassPermissionsModeAccepted;
                  fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');
                  console.log('📄 Removed bypassPermissionsModeAccepted flag from ~/.claude.json');
                }
              }
            } catch (error) {
              console.warn('⚠️  Failed to clean up bypassPermissionsModeAccepted flag:', error);
            }
          }
        };

        let resourcesCleaned = false;
        const cleanupResources = () => {
          if (resourcesCleaned) {
            return;
          }
          resourcesCleaned = true;

          if (terminationTimeout) {
            clearTimeout(terminationTimeout);
            terminationTimeout = null;
          }

          if (watcher) {
            try {
              watcher.close();
              console.log('👀 [AgentRouter] File watcher closed');
            } catch (error) {
              console.warn('⚠️ [AgentRouter] Failed to close file watcher:', error);
            } finally {
              watcher = null;
            }
          }

          if (invocationCleanup) {
            invocationCleanup().catch((cleanupError: unknown) => {
              console.warn('⚠️ [AgentRouter] Failed to cleanup provider container:', cleanupError);
            });
            invocationCleanup = undefined;
          }

          cleanupBypassFlag();
        };

        // Handle completion
        childProcess.on('close', (code: number) => {
          if (streamId) {
            unregisterExecuteOneShotProcess(streamId);
            console.log(`🧹 [AgentRouter] Cleaned up CLI process for streamId: ${streamId}`);
          }

          if (typeof code === 'number') {
            childExitCode = code;
          }
          if (!usePtyForClaude && typeof childProcess.signalCode === 'string') {
            childExitSignal = childProcess.signalCode;
          }

          const duration = Date.now() - startTime;

          if (isCodexProvider) {
            if (codexLineBuffer.trim()) {
              processCodexOutputLine(codexLineBuffer);
              codexLineBuffer = '';
            }

            if (codexPendingTool && codexPendingTool.resultLines.length > 0) {
              const parsed = safeParseJson(codexPendingTool.resultLines.join('\n'));
              finalizeCodexTool(codexPendingTool, parsed ?? codexPendingTool.resultLines.join('\n'));
              codexPendingTool = null;
            }
          }

          if (isClaudeProvider) {
            const snapshot = (pendingClaudeSnapshot || removeStatusLines(claudeBuffer).trim()) ?? '';
            if (snapshot && snapshot !== lastClaudeThinkingSnapshot) {
              lastClaudeThinkingSnapshot = snapshot;
              safeWrite({ type: 'thinking_full_replace', data: snapshot, provider: effectiveProvider });
            }
            pendingClaudeSnapshot = null;
            claudeBuffer = '';
          }

          cleanupResources();

          if (finished) {
            return;
          }

          finished = true;

          if (clientDisconnected) {
            console.log(`🛑 [AgentRouter] One-shot execution cancelled by client (exit code ${code})`);
            resolve();
            return;
          }

          const effectiveExitCode = childExitCode ?? code ?? 0;

          console.log('\n========== ONE-SHOT TERMINAL OUTPUT END ==========');
          console.log(`✅ [AgentRouter] Completed in ${duration}ms with exit code ${effectiveExitCode}`);

          if (effectiveExitCode !== 0 && !clientDisconnected) {
            const errorMessage = childErrorOutput.trim().split('\n').slice(-5).join('\n') ||
              `Provider process exited with code ${effectiveExitCode}`;
            safeWrite({ type: 'error', error: errorMessage });
          }

          let assistantResponse = assistantOutput;

          if (isCodexProvider) {
            const finalMessage = extractFinalCodexMessage(assistantOutput);
            if (finalMessage) {
              assistantResponse = finalMessage;
              const finalForEvent = removeStatusLines(finalMessage).replace(/[\s\u00A0]+$/, '');
              if (finalForEvent.trim()) {
                safeWrite({ type: 'output', data: `${finalForEvent}\n` });
              }
            }
          }

          if (isClaudeProvider && lastClaudeThinkingSnapshot) {
            assistantResponse = lastClaudeThinkingSnapshot;
            safeWrite({ type: 'thinking_full_replace', data: lastClaudeThinkingSnapshot, provider: effectiveProvider });
          }

          // Assistant messages are now logged immediately as they arrive (see logAssistantMessage)
          // Tool executions are now logged immediately when tool_result arrives (see tool_result handler)
          // No need for batch logging here

          safeWrite({
            type: 'complete',
            success: effectiveExitCode === 0,
            exitCode: effectiveExitCode,
            duration,
            sessionId: actualSessionId,
            agentId
          });

          if (!res.writableEnded) {
            res.end();
          }

          resolve();
        });

        // Handle process errors
        childProcess.on('error', (error: Error) => {
          if (finished) {
            return;
          }

          finished = true;
          cleanupResources();

          console.error('❌ [AgentRouter] Process error:', error);

          if (!clientDisconnected) {
            safeWrite({
              type: 'error',
              error: error.message
            });

            if (!res.writableEnded) {
              res.end();
            }
          }

          resolve();
        });
      });

    } catch (error) {
      console.error('❌ [AgentRouter] Handler error:', error);

      // Send error as SSE event
      if (!res.headersSent && !res.writableEnded) {
        try {
          res.write(`data: ${JSON.stringify({
            type: 'error',
            error: error instanceof Error ? error.message : 'Unknown error'
          })}\n\n`);
        } catch (writeError) {
          console.warn('⚠️ [AgentRouter] Failed to send SSE error during exception handling:', writeError);
        }
      }

      if (!res.writableEnded) {
        res.end();
      }
    }
  };

  const initializeSessionHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const { provider, model } = (req.body ?? {}) as { provider?: string; model?: string };

      const sessionId = crypto.randomUUID();
      const normalizedProvider = provider === 'codex' ? 'codex' : 'claude';
      const normalizedModel = typeof model === 'string' && model.trim() ? model.trim() : null;

      const sessionPath = storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId]);
      await fs.mkdir(sessionPath, { recursive: true });

      const sessionConfigPath = path.join(sessionPath, 'session-config.json');
      const now = new Date().toISOString();
      const sessionConfig = {
        provider: normalizedProvider,
        model: normalizedModel,
        createdAt: now,
        updatedAt: now
      };

      await fs.writeFile(sessionConfigPath, JSON.stringify(sessionConfig, null, 2), 'utf-8');

      res.json({
        success: true,
        sessionId,
        provider: normalizedProvider,
        model: normalizedModel
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to initialize session:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initialize session'
      });
    }
  };

  // No dynamic agent management needed

  // Register all routes
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: getAllAgentsHandler
    },
    {
      path: '/',
      method: 'POST',
      handler: createAgentHandler
    },
    {
      path: '/:agentId',
      method: 'GET',
      handler: getAgentHandler
    },
    {
      path: '/:agentId',
      method: 'DELETE',
      handler: deleteAgentHandler
    },
    {
      path: '/:agentId',
      method: 'PUT',
      handler: updateAgentHandler
    },
    {
      path: '/:agentId/tools/execute',
      method: 'POST',
      handler: executeToolHandler
    },
    {
      path: '/:agentId/tools/approval/:toolExecutionId/approve',
      method: 'POST',
      handler: approvePendingToolHandler
    },
    {
      path: '/:agentId/tools/approval/:toolExecutionId/reject',
      method: 'POST',
      handler: rejectPendingToolHandler
    },
    {
      path: '/:agentId/v:version/tools/execute',
      method: 'POST',
      handler: executeVersionedToolHandler
    },
    {
      path: '/:agentId/latest/tools/execute',
      method: 'POST',
      handler: executeLatestToolHandler
    },
    {
      path: '/:agentId/execute-one-shot',
      method: 'POST',
      handler: executeOneShotHandler,
      streaming: true  // Enable SSE streaming for real-time output
    },
    {
      path: '/:agentId/sessions/init',
      method: 'POST',
      handler: initializeSessionHandler
    },
    {
      path: '/:agentId/configure-claude',
      method: 'POST',
      handler: configureClaudeHandler
    },
    {
      path: '/:agentId/configure-claude',
      method: 'DELETE',
      handler: disableClaudeHandler
    },
    {
      path: '/:agentId/claude-status',
      method: 'GET',
      handler: claudeStatusHandler
    },
    {
      path: '/:agentId/configure-chatgpt',
      method: 'POST',
      handler: configureChatGPTHandler
    },
    {
      path: '/:agentId/access-control',
      method: 'GET',
      handler: getAccessControlHandler
    },
    {
      path: '/:agentId/access-control',
      method: 'PUT',
      handler: updateAccessControlHandler
    },
    {
      path: '/:agentId/api-keys',
      method: 'GET',
      handler: getApiKeysHandler
    },
    {
      path: '/:agentId/api-keys',
      method: 'POST',
      handler: createApiKeyHandler
    },
    {
      path: '/:agentId/api-keys/:keyId',
      method: 'DELETE',
      handler: deleteApiKeyHandler
    },
    {
      path: '/:agentId/versions',
      method: 'GET',
      handler: getVersionHistoryHandler
    },
    {
      path: '/:agentId/versions/:versionId',
      method: 'GET',
      handler: getVersionHandler
    },
    {
      path: '/:agentId/compare/:fromVersion/:toVersion',
      method: 'GET',
      handler: compareVersionsHandler
    },
    {
      path: '/:agentId/status',
      method: 'GET',
      handler: getAgentStatusHandler
    },
    {
      path: '/:agentId/evaluations',
      method: 'GET',
      handler: getAgentEvaluationsHandler
    }
  ]);

  return baseRouter.getRouter();
}
