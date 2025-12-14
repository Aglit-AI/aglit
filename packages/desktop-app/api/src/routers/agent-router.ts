import * as crypto from 'crypto';
import { Request, Response } from 'express';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';

import {
  AgentExamplePhrase,
  AgentToolContext,
  ApiKey,
  CompareVersionsResponse,
  FINALIZE_TOOL_ID,
  Provider,
} from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { buildSystemPromptWithAssets } from '../services/agent/agent-system-prompt-service';
import {
  MEMORY_BYTE_LIMIT,
  AgentMemoriesData,
  clearAgentMemories,
  readAgentMemories,
  readAgentMemoriesWithMetadata,
  writeAgentMemories,
} from '../services/agent/agent-memory-storage';
import { EvaluationStorageService } from '../services/agent/evaluation-storage-service';
import { ApiKeyService } from '../services/auth/api-key-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { WarmSessionManager } from '../services/core/warm-session-manager';
import { AgentSyncService } from '../services/default/agent-sync-service';
import type { RemoteAccessMapping } from '../services/remote/remote-access-service';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';
import { PathManager } from '../utils/path-manager';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

interface CreateAgentRequest {
  name: string;
  description?: string;
  systemPrompt?: string;
  shortDescription?: string;
  picture?: string;
  toolIds?: string[];
  capabilities?: string[];
  categories?: string[];
  agentFramework?: string;
  code?: string;
  codeFilePath?: string;
  securityConfig?: any;
  examplePhrases?: any[];
  assets?: any[];
  remoteMcpEnabled?: boolean;
  remotePublicChatEnabled?: boolean;
  enablePublicChatByDefault?: boolean;
  toolTimeoutSeconds?: number | null;
  provider?: Provider;
}

interface UpdateAgentRequest {
  name?: string;
  description?: string;
  systemPrompt?: string;
  shortDescription?: string;
  picture?: string;
  toolIds?: string[];
  capabilities?: string[];
  categories?: string[];
  agentFramework?: string;
  code?: string;
  codeFilePath?: string;
  securityConfig?: any;
  examplePhrases?: any[];
  assets?: any[];
  remoteMcpEnabled?: boolean;
  remotePublicChatEnabled?: boolean;
  enablePublicChatByDefault?: boolean;
  toolTimeoutSeconds?: number | null;
  provider?: Provider;
}

interface McpServerConfig {
  name: string;
  url: string;
  auth: {
    type: 'bearer';
    token: string;
  };
  description?: string;
  agentId?: string;
  provider?: Provider;
}

interface ClaudeDesktopAgentManagerDeps {
  agentManagementService: AgentManagementService;
}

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
  const agentManagementService =
    deps.agentManagementService || container.resolve(AgentManagementService);
  const remoteAccessService =
    deps.remoteAccessService || container.resolve<RemoteAccessService>('RemoteAccessService');
  const apiKeyService = deps.apiKeyService || container.resolve<ApiKeyService>('ApiKeyService');
  const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
  const warmSessionManager = container.resolve(WarmSessionManager);
  const evaluationStorageService = container.resolve(EvaluationStorageService);
  const agentSyncService = container.resolve(AgentSyncService);
  const systemSettingsService = container.resolve(SystemSettingsService);

  const normalizeProvider = (provider: string | undefined): Provider | undefined => {
    if (!provider) return undefined;
    const normalized = provider.toLowerCase();
    if (normalized === 'anthropic') return 'claude';
    if (normalized === 'openai') return 'codex';
    if (normalized === 'google') return 'gemini';
    if (normalized === 'claude' || normalized === 'codex' || normalized === 'gemini')
      return normalized as Provider;
    return undefined;
  };

  const formatMemoriesResponse = (
    data: AgentMemoriesData | null,
    memoryEnabled: boolean
  ): Record<string, any> => ({
    text: data?.text ?? null,
    updatedAt: data?.updatedAt ?? null,
    sizeBytes: data?.sizeBytes ?? 0,
    byteLimit: MEMORY_BYTE_LIMIT,
    memoryEnabled,
  });

  // Get all agent statuses in batch (lightweight endpoint for performance)
  const getAllAgentStatusesHandler = createTypedHandler<'/agents/statuses', 'get'>(async (_req, res) => {
    try {
      const agents = await agentManagementService.getAllAgents(true); // Include hidden agents like root-agent

      // Get all remote access mappings in one call (instead of per-agent)
      let remoteMappings: RemoteAccessMapping[] = [];
      try {
        remoteMappings = await remoteAccessService.getAllRemoteAccessMappings();
      } catch (error) {
        console.warn('⚠️ [AgentRouter] Failed to load remote access mappings:', error);
      }

      const mappingByAgentId = new Map(remoteMappings.map(mapping => [mapping.agentId, mapping]));

      const statusSeedPromises: Promise<unknown>[] = [];
      agents.forEach(agent => {
        const mapping = mappingByAgentId.get(agent.id);
        if (mapping?.enabled && !remoteAccessService.getAgentStatus(agent.id)) {
          statusSeedPromises.push(
            remoteAccessService.ensureAgentStatus(agent.id, {
              mapping,
              skipVerification: true,
            })
          );
        }
      });

      if (statusSeedPromises.length > 0) {
        await Promise.allSettled(statusSeedPromises);
      }

      // Build status object for each agent (matching individual endpoint format)
      const statuses: Record<string, any> = {};
      agents.forEach(agent => {
        const remoteMapping = mappingByAgentId.get(agent.id);
        const agentStatus = remoteAccessService.getAgentStatus(agent.id);

        const hasRemoteAccess =
          remoteMapping?.enabled === true &&
          ((remoteMapping.domain && remoteMapping.domain.length > 0) ||
            (remoteMapping.tunnelUrl && remoteMapping.tunnelUrl.length > 0));

        if (hasRemoteAccess) {
          remoteAccessService.requestAgentStatusRefresh(agent.id);
        }

        statuses[agent.id] = {
          // Lightweight version for HomePage
          remoteAccessEnabled: remoteMapping?.enabled ?? false,
          // Full version for agentStatusStore
          isOnline: agentStatus?.isOnline ?? false,
          lastHeartbeat: agentStatus?.lastHeartbeat
            ? agentStatus.lastHeartbeat.toISOString()
            : null,
          remoteMcpEnabled: hasRemoteAccess && (agent?.remoteMcpEnabled ?? false),
          remotePublicChatEnabled: hasRemoteAccess && (agent?.remotePublicChatEnabled ?? false),
          remotePublicChatDomain: remoteMapping?.domain || null,
          remotePublicChatUrl: remoteMapping?.publicChatUrl || agent?.remotePublicChatUrl || null,
          tunnelStatus: remoteMapping?.tunnelStatus || null,
          isActive: remoteMapping?.isActive || false,
          tunnelUrl: remoteMapping?.tunnelUrl || null,
        };
      });

      res.json(statuses);
    } catch (error: any) {
      console.error('❌ [AgentRouter] Failed to get agent statuses:', error);
      res.status(500).json({ error: error.message || 'Internal server error' });
    }
  });

  // Get all agents handler
  const getAllAgentsHandler = createTypedHandler<'/agents', 'get'>(async (_req, res) => {
    try {
      const agents = await agentManagementService.getAllAgents(true); // Include hidden agents like root-agent
      if (process.env.AGLIT_AGENT_DEBUG === '1') {
        console.debug(
          `📋 [AgentRouter] getAllAgents returned ${agents.length} agents:`,
          agents.map(a => ({ id: a.id, name: a.name, hidden: a.hidden }))
        );
      }

      let remoteMappings: RemoteAccessMapping[] = [];
      try {
        remoteMappings = await remoteAccessService.getAllRemoteAccessMappings();
      } catch (error) {
        console.warn('⚠️ [AgentRouter] Failed to load remote access mappings:', error);
      }

      const mappingByAgentId = new Map(remoteMappings.map(mapping => [mapping.agentId, mapping]));

      let appPublicKey: string | undefined;
      if (remoteMappings.some(mapping => mapping.enabled)) {
        try {
          appPublicKey = await remoteAccessService.getAppPublicKey();
        } catch (error) {
          console.warn('⚠️ [AgentRouter] Failed to load remote access public key:', error);
        }
      }

      const enhancedAgents = agents.map(agent => {
        const remoteMapping = mappingByAgentId.get(agent.id);
        const remoteAccessEnabled = remoteMapping?.enabled ?? false;
        return {
          ...agent,
          remoteAccessEnabled,
          remotePublicChatDomain: remoteMapping?.domain || undefined,
          remoteAccessPublicKey: remoteAccessEnabled ? appPublicKey : undefined,
        };
      });

      res.json({ agents: enhancedAgents });
    } catch (error) {
      console.error('Get all agents error:', error);
      res.status(500).json({ error: 'Failed to get agents' });
    }
  });

  // Get agent data with complete tool information
  const getAgentHandler = createTypedHandler<'/agents/{agentId}', 'get'>(async (req, res) => {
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

      // Ensure finalize tool is always available to all agents
      const toolIds = agent.toolIds || [];
      const toolIdsWithFinalize = toolIds.includes(FINALIZE_TOOL_ID as any)
        ? toolIds
        : [...toolIds, FINALIZE_TOOL_ID];

      // Enhance agent with remote access status from RemoteAccessService
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agent.id);

      // Preserve agent's example phrases
      const examplePhrases: AgentExamplePhrase[] = agent.examplePhrases || [];

      // Return agent with embedded tools data, remote access status, and example phrases
      const agentWithTools = {
        ...agent,
        toolIds: toolIdsWithFinalize,
        tools: agentTools,
        toolIdToAgentSpecificToolContext,
        remoteAccessEnabled: remoteMapping?.enabled || false,
        remotePublicChatDomain: remoteMapping?.domain || undefined,
        remoteAccessPublicKey: remoteMapping?.enabled
          ? await remoteAccessService.getAppPublicKey()
          : undefined,
        examplePhrases,
      };

      res.json(agentWithTools);
    } catch (error) {
      console.error('Get agent error:', error);
      res.status(500).json({ error: 'Failed to get agent' });
    }
  });

  const getAgentMemoriesHandler = createTypedHandler<'/agents/{agentId}/memories', 'get'>(async (req, res) => {
    const { agentId } = req.params;
    try {
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }
      const data = await readAgentMemoriesWithMetadata(agentId);
      return res.json(formatMemoriesResponse(data, agent.memoryEnabled !== false));
    } catch (error) {
      console.error(`❌ [AgentRouter] Failed to load memories for ${agentId}:`, error);
      return res.status(500).json({ error: 'Failed to load memories' });
    }
  });

  const updateAgentMemoriesHandler = createTypedHandler<'/agents/{agentId}/memories', 'put'>(async (req, res) => {
    const { agentId } = req.params;
    const { text } = req.body ?? {};
    if (typeof text !== 'string') {
      return res.status(400).json({ error: 'Memories text must be a string' });
    }
    try {
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }
      await writeAgentMemories(agentId, text);
      const data = await readAgentMemoriesWithMetadata(agentId);
      return res.json(formatMemoriesResponse(data, agent.memoryEnabled !== false));
    } catch (error) {
      const isValidationError =
        error instanceof Error &&
        typeof error.message === 'string' &&
        error.message.toLowerCase().includes('memories must');
      if (isValidationError) {
        return res.status(400).json({ error: (error as Error).message });
      }
      console.error(`❌ [AgentRouter] Failed to update memories for ${agentId}:`, error);
      return res.status(500).json({ error: 'Failed to update memories' });
    }
  });

  const deleteAgentMemoriesHandler = createTypedHandler<'/agents/{agentId}/memories', 'delete'>(async (req, res) => {
    const { agentId } = req.params;
    try {
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }
      await clearAgentMemories(agentId);
      return res.json(formatMemoriesResponse(null, agent.memoryEnabled !== false));
    } catch (error) {
      console.error(`❌ [AgentRouter] Failed to clear memories for ${agentId}:`, error);
      return res.status(500).json({ error: 'Failed to clear memories' });
    }
  });

  // Delete an agent (user-created only)
  const deleteAgentHandler = createTypedHandler<'/agents/{agentId}', 'delete'>(async (req, res) => {
    try {
      const { agentId } = req.params;

      // First, clean up remote access mappings if they exist
      try {
        const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
        if (remoteMapping) {
          verboseLog(`🧹 [DELETE-AGENT] Cleaning up remote access for agent: ${agentId}`);

          // Clean up DNS record at Cloudflare Worker level first
          try {
            verboseLog(`🌐 [DELETE-AGENT] Attempting to unregister DNS record for ${agentId}`);
            const unregistrationResult = await remoteAccessService.unregisterAgentDNS(
              agentId,
              remoteMapping.subdomainHash
            );

            if (unregistrationResult.success) {
              verboseLog(
                `✅ [DELETE-AGENT] Successfully unregistered DNS record for agent: ${agentId}`
              );
            } else {
              console.warn(
                `⚠️ [DELETE-AGENT] Failed to unregister DNS record for ${agentId}:`,
                unregistrationResult.error
              );
            }
          } catch (dnsError) {
            console.warn(`⚠️ [DELETE-AGENT] DNS unregistration error for ${agentId}:`, dnsError);
            // Continue with local cleanup even if DNS cleanup fails
          }

          // Clean up local mapping and tunnels
          await remoteAccessService.disableRemoteAccess(agentId, true); // true = remove mapping file completely
          verboseLog(`✅ [DELETE-AGENT] Remote access cleaned up for agent: ${agentId}`);
        }
      } catch (remoteError) {
        console.warn(
          `⚠️ [DELETE-AGENT] Failed to clean up remote access for ${agentId}:`,
          remoteError
        );
        // Don't fail the deletion if remote access cleanup fails, but log the warning
      }

      // Then delete the agent itself
      const success = await agentManagementService.deleteAgent(agentId);
      verboseLog(`✅ [DELETE-AGENT] Agent deleted: ${agentId}`);

      return res.json({ success });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete agent';
      console.error('❌ [DELETE-AGENT] Delete agent error:', message);
      return res.status(400).json({ success: false, error: message });
    }
  });

  // Update agent data
  const updateAgentHandler = createTypedHandler<'/agents/{agentId}', 'put'>(async (req, res) => {
    try {
      const { agentId } = req.params;
      const updateData = req.body;
      verboseLog(
        '🔧 [UPDATE-AGENT] Updating agent:',
        agentId,
        'with data:',
        JSON.stringify(updateData, null, 2)
      );

      const updatedAgent = await agentManagementService.updateAgent(agentId, updateData);

      if (!updatedAgent) {
        verboseLog('❌ [UPDATE-AGENT] Agent not found:', agentId);
        return res.status(404).json({ error: 'Agent not found' });
      }

      verboseLog('✅ [UPDATE-AGENT] Successfully updated agent:', agentId);
      res.json(updatedAgent);
    } catch (error) {
      console.error('❌ [UPDATE-AGENT] Update agent error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      // Check for specific error types
      if (errorMessage.includes('Agent not found')) {
        return res.status(404).json({ error: 'Agent not found', details: errorMessage });
      }

      if (errorMessage.includes('Cannot update default agent')) {
        return res
          .status(403)
          .json({ error: 'Cannot update default agent', details: errorMessage });
      }

      if (errorMessage.includes('validation failed')) {
        return res.status(400).json({ error: 'Agent validation failed', details: errorMessage });
      }

      res.status(500).json({ error: 'Failed to update agent', details: errorMessage });
    }
  });

  // Create a new agent
  const createAgentHandler = createTypedHandler<'/agents', 'post'>(async (req, res) => {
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
  });

  // MCP-compliant tools execution endpoint with optional streaming
  const executeToolHandler = (req: any, res: any) => {
    verboseLog('🔧 [AgentRouter] Direct tool execution via /tools/execute endpoint');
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
    // Fallback tool info from request body (used when approval entry is not found)
    const fallbackToolInfo = req.body?.tool as
      | {
          name?: string;
          resolvedId?: string;
          arguments?: Record<string, any>;
        }
      | undefined;
    const fallbackSessionId = req.body?.sessionId as string | undefined;

    verboseLog(
      `🔵 [AgentRouter] Approval endpoint called: agentId=${agentId}, toolExecutionId=${toolExecutionId}, hasFallback=${!!fallbackToolInfo}`
    );
    try {
      const result = await agentManagementService.approvePendingTool(
        agentId,
        toolExecutionId,
        fallbackToolInfo && fallbackSessionId
          ? {
              toolName: fallbackToolInfo.resolvedId || fallbackToolInfo.name || '',
              arguments: fallbackToolInfo.arguments || {},
              sessionId: fallbackSessionId,
            }
          : undefined
      );
      verboseLog(
        `✅ [AgentRouter] Approval completed successfully for toolExecutionId=${toolExecutionId}`
      );
      res.json({ success: true, result });
    } catch (error: any) {
      console.error('❌ [AgentRouter] Approve pending tool error:', error);
      res.status(404).json({
        success: false,
        error: error instanceof Error ? error.message : 'Pending approval not found',
      });
    }
  };

  const rejectPendingToolHandler = async (req: Request, res: Response) => {
    const { agentId, toolExecutionId } = req.params;
    const { reason, tool, sessionId } = req.body || {};
    // Fallback tool info from request body (used when approval entry is not found)
    const fallbackToolInfo = tool as
      | {
          name?: string;
          arguments?: Record<string, any>;
        }
      | undefined;

    try {
      await agentManagementService.rejectPendingTool(
        agentId,
        toolExecutionId,
        typeof reason === 'string' ? reason : undefined,
        {
          fallbackToolInfo:
            fallbackToolInfo && fallbackToolInfo.name && sessionId
              ? {
                  toolName: fallbackToolInfo.name,
                  arguments: fallbackToolInfo.arguments ?? {},
                  sessionId: sessionId as string,
                }
              : undefined,
        }
      );
      res.json({ success: true });
    } catch (error: any) {
      console.error('Reject pending tool error:', error);
      res.status(404).json({
        success: false,
        error: error instanceof Error ? error.message : 'Pending approval not found',
      });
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
      const claudeConfigPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Claude',
        'claude_desktop_config.json'
      );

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

        if (
          await fs
            .access(claudeConfigPath)
            .then(() => true)
            .catch(() => false)
        ) {
          await fs.mkdir(backupDir, { recursive: true });
          await fs.copyFile(claudeConfigPath, backupPath);
          verboseLog(`📦 [Configure Claude] Backed up existing config to: ${backupPath}`);
        }
      } catch (backupError) {
        console.warn('⚠️  [Configure Claude] Failed to backup existing config:', backupError);
      }

      // Remove all existing Aglit agents and deprecated MCP server references
      const deprecatedScripts = [
        path.join(process.cwd(), 'scripts', 'mcp-server.js'),
        path.join(process.cwd(), 'scripts', 'mcp-proxy.js'),
      ];
      const removedServers: string[] = [];

      for (const [serverName, serverConfig] of Object.entries(config.mcpServers)) {
        const typedServerConfig = serverConfig as any;
        let shouldRemove = false;

        // Remove scripts from prior implementations
        if (typedServerConfig.args) {
          const hasDeprecatedScript = deprecatedScripts.some(script =>
            typedServerConfig.args.includes(script)
          );
          if (hasDeprecatedScript) {
            shouldRemove = true;
          }

          // Remove any existing Aglit agents (check for mcp-stdio-server.js with --agent-id)
          const isAglitAgent = typedServerConfig.args.some(
            (arg: string, index: number) =>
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

      const serverArgs = ['--agent-id', agentId];
      if (version) {
        serverArgs.push('--version', version);
      }

      config.mcpServers[serverName] = {
        command: 'node',
        args: [standaloneMcp, ...serverArgs],
        env: {
          AGLIT_AI_PATH: PathManager.getAppInstallationPath(),
        },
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
        verboseLog(`🔄 [Configure Claude] Auto-restart requested for ${serverName}`);
        try {
          const { ClaudeDesktopAgentManager } = await import(
            '../services/agent/claude-desktop-agent-manager'
          );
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
        message += ` Cleaned up ${removedServers.length} deprecated server(s).`;
      }

      res.json({
        success: true,
        message,
        serverName,
        cleanedUpServers: removedServers,
        restartAttempted: autoRestart,
        restartSucceeded: restartResult?.success || false,
        restartMethod: restartResult?.method,
        restartError: restartResult?.error,
      });
    } catch (error) {
      // Avoid console.error to prevent EPIPE issues
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to configure Claude Desktop';
      res.status(500).json({
        success: false,
        error: errorMessage,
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
      const claudeConfigPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Claude',
        'claude_desktop_config.json'
      );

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
          error: 'Could not read Claude Desktop configuration',
        });
      }

      if (!configExists) {
        return res.status(404).json({
          success: false,
          error: 'Claude Desktop configuration not found',
        });
      }

      // Create server name (same logic as configure endpoint)
      const serverName = agent.name ? agent.name.toLowerCase().replace(/\s+/g, '-') : agentId;

      // Check if server exists
      if (!config.mcpServers[serverName]) {
        return res.status(404).json({
          success: false,
          error: `Agent "${agent.name || agentId}" is not configured in Claude Desktop`,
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
          error: 'Failed to update Claude Desktop configuration',
        });
      }

      let message = `Agent "${agent.name || agentId}" removed from Claude Desktop.`;
      let restartResult: any = { success: false };

      // Restart Claude Desktop if requested
      if (autoRestart) {
        try {
          const { ClaudeDesktopAgentManager } = await import(
            '../services/agent/claude-desktop-agent-manager'
          );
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
        restartError: restartResult?.error,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to remove agent from Claude Desktop';
      res.status(500).json({
        success: false,
        error: errorMessage,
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
          error: `Agent not found: ${agentId}`,
        });
      }

      const claudeConfigPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Claude',
        'claude_desktop_config.json'
      );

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
          reason: 'Claude Desktop configuration file not found',
        });
      }

      // Config was successfully read above
      if (!config.mcpServers) {
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'Could not read Claude Desktop configuration',
        });
      }

      // Check if MCP servers section exists
      if (!config.mcpServers) {
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'No MCP servers configured in Claude Desktop',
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
        reason: isConfigured
          ? 'Agent configured in Claude Desktop'
          : 'Agent not configured in Claude Desktop',
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to check Claude Desktop status';
      res.status(500).json({
        success: false,
        configured: false,
        available: false,
        error: errorMessage,
      });
    }
  };

  const configureGeminiHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const { version } = req.body;

      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ success: false, error: 'Agent not found' });
      }

      const geminiConfigPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Gemini',
        'gemini_desktop_config.json'
      );

      let config: any = { mcpServers: {} };

      try {
        const configContent = await fs.readFile(geminiConfigPath, 'utf8');
        config = JSON.parse(configContent);
        if (!config.mcpServers) {
          config.mcpServers = {};
        }
      } catch (readError) {
        config = { mcpServers: {} };
      }

      const versionSuffix = version ? ` (${version})` : '';
      const serverName = `${agent.name || 'Unnamed Agent'}${versionSuffix}`;
      const standaloneMcp = PathManager.getMCPStandalonePath();

      const serverArgs = ['--agent-id', agentId];
      if (version) {
        serverArgs.push('--version', version);
      }

      config.mcpServers[serverName] = {
        command: 'node',
        args: [standaloneMcp, ...serverArgs],
        env: {
          AGLIT_AI_PATH: PathManager.getAppInstallationPath(),
        },
      };

      const configDir = path.dirname(geminiConfigPath);
      await fs.mkdir(configDir, { recursive: true });
      await fs.writeFile(geminiConfigPath, JSON.stringify(config, null, 2));

      const message = `Gemini Desktop has been configured with MCP server '${serverName}'.`;

      res.json({
        success: true,
        message,
        serverName,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to configure Gemini Desktop';
      res.status(500).json({
        success: false,
        error: errorMessage,
      });
    }
  };

  const disableGeminiHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ success: false, error: 'Agent not found' });
      }

      const geminiConfigPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Gemini',
        'gemini_desktop_config.json'
      );

      let config: any = { mcpServers: {} };
      try {
        const configContent = await fs.readFile(geminiConfigPath, 'utf8');
        config = JSON.parse(configContent);
        if (!config.mcpServers) {
          config.mcpServers = {};
        }
      } catch (readError) {
        return res.status(400).json({
          success: false,
          error: 'Could not read Gemini Desktop configuration',
        });
      }

      const serverName = agent.name ? agent.name.toLowerCase().replace(/\s+/g, '-') : agentId;

      if (!config.mcpServers[serverName]) {
        return res.status(404).json({
          success: false,
          error: `Agent "${agent.name || agentId}" is not configured in Gemini Desktop`,
        });
      }

      delete config.mcpServers[serverName];

      try {
        const configDir = path.dirname(geminiConfigPath);
        await fs.mkdir(configDir, { recursive: true });
        await fs.writeFile(geminiConfigPath, JSON.stringify(config, null, 2));
      } catch (writeError) {
        return res.status(500).json({
          success: false,
          error: 'Failed to update Gemini Desktop configuration',
        });
      }

      const message = `Agent "${agent.name || agentId}" removed from Gemini Desktop.`;

      res.json({
        success: true,
        message,
        serverName,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to remove agent from Gemini Desktop';
      res.status(500).json({
        success: false,
        error: errorMessage,
      });
    }
  };

  const geminiStatusHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;

      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({
          success: false,
          configured: false,
          available: false,
          error: `Agent not found: ${agentId}`,
        });
      }

      const geminiConfigPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Gemini',
        'gemini_desktop_config.json'
      );

      let config: any = {};
      try {
        const configContent = await fs.readFile(geminiConfigPath, 'utf8');
        config = JSON.parse(configContent);
      } catch (readError) {
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'Gemini Desktop configuration file not found',
        });
      }

      if (!config.mcpServers) {
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'Could not read Gemini Desktop configuration',
        });
      }

      const serverName = agent.name ? agent.name.toLowerCase().replace(/\s+/g, '-') : agentId;

      const isConfigured = !!config.mcpServers[serverName];

      const allServers = Object.keys(config.mcpServers);
      const otherServers = allServers.filter(name => name !== serverName);

      res.json({
        success: true,
        configured: isConfigured,
        available: true,
        serverName: isConfigured ? serverName : undefined,
        totalServers: allServers.length,
        otherServers: otherServers.length > 0 ? otherServers : undefined,
        reason: isConfigured
          ? 'Agent configured in Gemini Desktop'
          : 'Agent not configured in Gemini Desktop',
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to check Gemini Desktop status';
      res.status(500).json({
        success: false,
        configured: false,
        available: false,
        error: errorMessage,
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
          error: `Agent with ID ${agentId} not found`,
        });
      }

      // Generate ChatGPT configuration
      const agentName = agent.name || 'Custom Agent';
      let memoryText: string | null = null;
      if (agent.memoryEnabled !== false) {
        try {
          memoryText = await readAgentMemories(agentId);
        } catch (error) {
          console.warn(`⚠️ [AgentRouter] Failed to load memories for ${agentId}:`, error);
        }
      }

      const agentDescription =
        buildSystemPromptWithAssets(agent, memoryText) || 'A specialized AI agent';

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
${Object.entries(agent.toolIdToAgentSpecificToolContext || {})
  .map(([tool, context]) => `- ${tool}: ${(context as any)?.customDescription || 'Standard usage'}`)
  .join('\n')}`;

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
            '5. Save your Custom GPT',
          ],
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
            '2. OpenAI Actions integration will be available in a future update',
          ],
        };
      }

      res.json({
        success: true,
        message: `${agentName} configuration generated for ChatGPT`,
        configuration: configuration,
        type: type,
        agentId: agentId,
        instructions: type === 'instruction' ? instructions : undefined,
      });
    } catch (error) {
      console.warn('Failed to configure ChatGPT:', error);
      const errorMessage = error instanceof Error ? error.message : 'Failed to configure ChatGPT';
      res.status(500).json({
        success: false,
        error: errorMessage,
      });
    }
  };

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
        ...agent.accessControl, // Use existing config if available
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
        accessControl: accessControlConfig,
      });

      if (!updatedAgent) {
        return res.status(404).json({ error: 'Failed to update agent' });
      }

      res.json({
        success: true,
        message: 'Access control configuration updated successfully',
        accessControl: accessControlConfig,
      });
    } catch (error) {
      console.error('Update access control error:', error);
      res.status(500).json({ error: 'Failed to update access control configuration' });
    }
  };

  // API Keys management endpoints
  const getApiKeysHandler = createTypedHandler<'/agents/{agentId}/api-keys', 'get'>(async (req, res) => {
    try {
      const { agentId } = req.params;
      verboseLog(`🔑 [API Keys] Getting API keys for agent: ${agentId}`);
      verboseLog(`🔑 [API Keys] Request method: ${req.method}, path: ${req.path}`);

      // Get agent to verify it exists
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        verboseLog(`❌ [API Keys] Agent not found: ${agentId}`);
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Get API keys from the dedicated service
      const apiKeys = await apiKeyService.getApiKeys(agentId);
      verboseLog(`🔑 [API Keys] Found ${apiKeys.length} API keys for agent ${agentId}:`, apiKeys);

      // Return truncated keys for security - keys should only be shown in full once when created
      const safeApiKeys = apiKeys.map((key: ApiKey) => ({
        id: key.id,
        name: key.name,
        createdAt: key.createdAt,
        lastUsed: key.lastUsed,
        key: apiKeyService.truncateApiKey(key.key), // Return truncated version for security
      }));

      const response = { keys: safeApiKeys };
      verboseLog(`✅ [API Keys] Returning response:`, JSON.stringify(response, null, 2));
      res.json(response);
    } catch (error) {
      console.error('❌ [API Keys] Get API keys error:', error);
      res.status(500).json({ error: 'Failed to get API keys' });
    }
  });

  const createApiKeyHandler = createTypedHandler<'/agents/{agentId}/api-keys', 'post'>(async (req, res) => {
    try {
      const { agentId } = req.params;
      const { name } = req.body;
      verboseLog(`🔑 [API Keys] Creating API key for agent: ${agentId}, name: ${name}`);

      if (!name || typeof name !== 'string' || !name.trim()) {
        verboseLog(`❌ [API Keys] Invalid API key name: ${name}`);
        return res.status(400).json({ error: 'API key name is required' });
      }

      // Get agent to verify it exists
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        verboseLog(`❌ [API Keys] Agent not found: ${agentId}`);
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Create API key using the dedicated service (no agent versioning!)
      const newApiKey = await apiKeyService.createApiKey(agentId, name.trim());

      verboseLog(`✅ [API Keys] Created API key ${newApiKey.id} for agent ${agentId}`);
      // Return the full key (this is the only time it will be returned)
      res.status(201).json(newApiKey);
    } catch (error) {
      console.error('❌ [API Keys] Create API key error:', error);
      res.status(500).json({ error: 'Failed to create API key' });
    }
  });

  const renameApiKeyHandler = createTypedHandler<'/agents/{agentId}/api-keys/{keyId}', 'put'>(async (req, res) => {
    try {
      const { agentId, keyId } = req.params;
      const { name } = req.body;

      if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'API key name is required' });
      }

      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      const updatedKey = await apiKeyService.renameApiKey(agentId, keyId, name.trim());

      res.json({
        id: updatedKey.id,
        name: updatedKey.name,
        createdAt: updatedKey.createdAt,
        lastUsed: updatedKey.lastUsed,
        key: apiKeyService.truncateApiKey(updatedKey.key),
      });
    } catch (error) {
      console.error('❌ [API Keys] Rename API key error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to rename API key',
      });
    }
  });

  const deleteApiKeyHandler = createTypedHandler<'/agents/{agentId}/api-keys/{keyId}', 'delete'>(async (req, res) => {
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
        message: 'API key deleted successfully',
      });
    } catch (error) {
      console.error('Delete API key error:', error);
      res.status(500).json({ error: 'Failed to delete API key' });
    }
  });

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
      const delta = agentManagementService.compareAgentVersions(
        agentId,
        parseInt(fromVersion, 10),
        parseInt(toVersion, 10)
      );

      if (!delta) {
        return res.json({ agentId, delta: null });
      }

      const response: CompareVersionsResponse = {
        agentId,
        delta,
      };

      res.json(response);
    } catch (error) {
      console.error('Compare agent versions error:', error);
      res.status(500).json({ error: 'Failed to compare agent versions' });
    }
  };

  // Agent status handlers
  const getAgentStatusHandler = createTypedHandler<'/agents/{agentId}/status', 'get'>(async (req, res) => {
    try {
      const { agentId } = req.params;

      // Get agent config to check remoteMcpEnabled and remotePublicChatEnabled
      const agent = await agentManagementService.getAgent(agentId);

      // Get remote access status from RemoteAccessService
      const remoteAccessMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      const agentStatus = await remoteAccessService.ensureAgentStatus(agentId, {
        mapping: remoteAccessMapping,
      });

      // Determine if agent has a domain/tunnel (needed for both MCP and chat)
      const hasRemoteAccess =
        remoteAccessMapping?.enabled === true &&
        ((remoteAccessMapping.domain && remoteAccessMapping.domain.length > 0) || // Paid users with domain
          (remoteAccessMapping.tunnelUrl && remoteAccessMapping.tunnelUrl.length > 0)); // Free users with tunnel URL

      const status = {
        isOnline: agentStatus?.isOnline ?? false,
        lastHeartbeat: agentStatus?.lastHeartbeat ? agentStatus.lastHeartbeat.toISOString() : null,
        remoteMcpEnabled: !!(hasRemoteAccess && (agent?.remoteMcpEnabled ?? false)),
        remotePublicChatEnabled: !!(hasRemoteAccess && (agent?.remotePublicChatEnabled ?? false)),
        remotePublicChatDomain: remoteAccessMapping?.domain || null,
        remotePublicChatUrl:
          remoteAccessMapping?.publicChatUrl || agent?.remotePublicChatUrl || null,
        tunnelStatus: remoteAccessMapping?.tunnelStatus || null,
        isActive: remoteAccessMapping?.isActive || false,
        // Add try.cloudflare.com URL for non-premium users
        tunnelUrl: remoteAccessMapping?.tunnelUrl || null,
      };

      res.json(status);
    } catch (error) {
      console.error('Failed to get agent status:', error);
      res.status(500).json({ error: 'Failed to get agent status' });
    }
  });

  // Agent evaluation handlers
  const getAgentEvaluationsHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;
      const includeAddressed = req.query.includeAddressed === 'true';
      const version = req.query.version as string | undefined;

      // Get agent evaluations (optionally filtered by version)
      const evaluations = await evaluationStorageService.getEvaluations(
        agentId,
        includeAddressed,
        version
      );
      const summary = await evaluationStorageService.getEvaluationSummary(agentId);

      res.json({
        success: true,
        evaluations,
        summary,
      });
    } catch (error) {
      console.error('Failed to get agent evaluations:', error);
      res.status(500).json({ error: 'Failed to get agent evaluations' });
    }
  };

  // Execute one-shot command handler with streaming
  const initializeSessionHandler = createTypedHandler<'/agents/{agentId}/sessions/init', 'post'>(async (req, res) => {
    try {
      const { agentId } = req.params;
      const { provider, model, context } = req.body ?? {};

      let sessionContext: string | null = null;
      if (context !== undefined && context !== null) {
        if (typeof context !== 'string') {
          return res.status(400).json({ error: 'context must be a string' });
        }
        const trimmed = context.trim();
        sessionContext = trimmed.length > 0 ? trimmed : null;
      }

      // Load agent config to determine provider and model
      let agentConfig: any = null;
      let agentVersion: number | null = null;
      try {
        agentConfig = await agentManagementService.getAgent(agentId);
        agentVersion = agentConfig?.version ?? null;
      } catch (versionError) {
        console.warn(
          `⚠️ [AgentRouter] Failed to resolve agent version for ${agentId}:`,
          versionError
        );
      }

      // Determine provider: agent config > system settings > error
      let normalizedProvider: Provider;
      if (provider) {
        normalizedProvider = normalizeProvider(provider) as Provider;
      } else if (agentConfig?.providerSettings?.chatProvider) {
        normalizedProvider = normalizeProvider(agentConfig.providerSettings.chatProvider) as Provider;
      } else {
        // Try system settings
        try {
          const systemSettings = await systemSettingsService.getSettings();
          const systemProvider = systemSettings.providerSettings?.chatProvider;
          if (systemProvider) {
            normalizedProvider = normalizeProvider(systemProvider) as Provider;
          } else {
            return res.status(400).json({
              error: 'No provider configured. Please configure a provider in agent settings or system settings.'
            });
          }
        } catch {
          return res.status(400).json({
            error: 'No provider configured. Please configure a provider in agent settings or system settings.'
          });
        }
      }

      // Determine model: agent config > system settings > null
      let normalizedModel: string | null = null;
      if (model && model.trim()) {
        normalizedModel = model.trim();
      } else if (agentConfig?.providerSettings?.chatModel) {
        normalizedModel = agentConfig.providerSettings.chatModel;
      } else {
        // Try system settings
        try {
          const systemSettings = await systemSettingsService.getSettings();
          normalizedModel = systemSettings.providerSettings?.chatModel ?? null;
        } catch {
          normalizedModel = null;
        }
      }

      let warmRecord: any = null;
      try {
        warmRecord = await warmSessionManager.reserveWarmSession(
          agentId,
          normalizedProvider,
          normalizedModel,
          agentVersion,
          sessionContext
        );
      } catch (warmError) {
        console.warn(
          '⚠️ [AgentRouter] Warm session reservation failed, falling back to cold start:',
          warmError
        );
      }

      if (warmRecord) {
        if (warmRecord.agentVersion !== undefined) {
          agentVersion = warmRecord.agentVersion ?? null;
        }
        res.json({
          success: true,
          sessionId: warmRecord.sessionId,
          provider: warmRecord.lastProvider ?? normalizedProvider,
          model: warmRecord.lastModel ?? normalizedModel,
          agentVersion,
        });
        return;
      }

      const sessionId = crypto.randomUUID();
      const sessionPath = storageManager.getFullFilePath([
        'agents',
        agentId,
        'sessions',
        sessionId,
      ]);
      await fs.mkdir(sessionPath, { recursive: true });

      const sessionConfigPath = path.join(sessionPath, 'session-config.json');
      const now = new Date().toISOString();
      const sessionConfig = {
        providerSettings: {
          chatProvider: normalizedProvider,
          chatModel: normalizedModel,
          visionProvider: normalizedProvider,
          visionModel: normalizedModel,
        },
        createdAt: now,
        updatedAt: now,
        context: sessionContext,
      };

      await fs.writeFile(sessionConfigPath, JSON.stringify(sessionConfig, null, 2), 'utf-8');

      res.json({
        success: true,
        sessionId,
        provider: normalizedProvider,
        model: normalizedModel,
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to initialize session:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initialize session',
      });
    }
  });

  const publishLocalAgentHandler = async (req: Request, res: Response) => {
    const { agentId } = req.params;
    try {
      if (!agentId) {
        return res.status(400).json({ success: false, error: 'Agent ID is required.' });
      }
      const result = await agentSyncService.uploadAgent(agentId);
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to publish agent archive:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to publish agent archive. Please try again.';
      res.status(400).json({ success: false, error: message });
    }
  };

  const unpublishLocalAgentHandler = async (req: Request, res: Response) => {
    const { agentId } = req.params;
    const { publicAgentId } = (req.body ?? {}) as { publicAgentId?: string };
    try {
      if (!agentId) {
        return res.status(400).json({ success: false, error: 'Agent ID is required.' });
      }
      if (!publicAgentId) {
        return res.status(400).json({ success: false, error: 'Public agent ID is required.' });
      }
      await agentSyncService.deletePublishedAgent(publicAgentId);
      res.json({ success: true });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to unpublish agent archive:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to unpublish agent archive. Please try again.';
      res.status(400).json({ success: false, error: message });
    }
  };

  const importPublishedAgentHandler = async (req: Request, res: Response) => {
    const { url, ownerId, agentId } = (req.body ?? {}) as {
      url?: string;
      ownerId?: string;
      agentId?: string;
    };
    try {
      const agents = await agentSyncService.downloadAgent({ url, ownerId, agentId });
      res.json({ success: true, agents });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to import agent from public API:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to import agent archive. Please try again.';
      res.status(400).json({ success: false, error: message });
    }
  };

  const previewPublishedAgentHandler = async (req: Request, res: Response) => {
    const { url, ownerId, agentId } = (req.body ?? {}) as {
      url?: string;
      ownerId?: string;
      agentId?: string;
    };
    try {
      const { agents, profiles } = await agentSyncService.previewAgent({ url, ownerId, agentId });
      res.json({ success: true, agents, profiles });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to preview agent from public API:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to preview agent archive. Please try again.';
      res.status(400).json({ success: false, error: message });
    }
  };

  // No dynamic agent management needed

  // Register all routes
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: getAllAgentsHandler,
    },
    {
      path: '/statuses',
      method: 'GET',
      handler: getAllAgentStatusesHandler,
    },
    {
      path: '/import',
      method: 'POST',
      handler: importPublishedAgentHandler,
    },
    {
      path: '/preview',
      method: 'POST',
      handler: previewPublishedAgentHandler,
    },
    {
      path: '/',
      method: 'POST',
      handler: createAgentHandler,
    },
    {
      path: '/:agentId',
      method: 'GET',
      handler: getAgentHandler,
    },
    {
      path: '/:agentId',
      method: 'DELETE',
      handler: deleteAgentHandler,
    },
    {
      path: '/:agentId',
      method: 'PUT',
      handler: updateAgentHandler,
    },
    {
      path: '/:agentId/memories',
      method: 'GET',
      handler: getAgentMemoriesHandler,
    },
    {
      path: '/:agentId/memories',
      method: 'PUT',
      handler: updateAgentMemoriesHandler,
    },
    {
      path: '/:agentId/memories',
      method: 'DELETE',
      handler: deleteAgentMemoriesHandler,
    },
    {
      path: '/:agentId/publish/local',
      method: 'POST',
      handler: publishLocalAgentHandler,
    },
    {
      path: '/:agentId/publish/local',
      method: 'DELETE',
      handler: unpublishLocalAgentHandler,
    },
    {
      path: '/:agentId/tools/execute',
      method: 'POST',
      handler: executeToolHandler,
    },
    {
      path: '/:agentId/tools/approval/:toolExecutionId/approve',
      method: 'POST',
      handler: approvePendingToolHandler,
    },
    {
      path: '/:agentId/tools/approval/:toolExecutionId/reject',
      method: 'POST',
      handler: rejectPendingToolHandler,
    },
    {
      path: '/:agentId/v:version/tools/execute',
      method: 'POST',
      handler: executeVersionedToolHandler,
    },
    {
      path: '/:agentId/latest/tools/execute',
      method: 'POST',
      handler: executeLatestToolHandler,
    },
    {
      path: '/:agentId/sessions/init',
      method: 'POST',
      handler: initializeSessionHandler,
    },
    {
      path: '/:agentId/configure-claude',
      method: 'POST',
      handler: configureClaudeHandler,
    },
    {
      path: '/:agentId/configure-claude',
      method: 'DELETE',
      handler: disableClaudeHandler,
    },
    {
      path: '/:agentId/claude-status',
      method: 'GET',
      handler: claudeStatusHandler,
    },
    {
      path: '/:agentId/configure-gemini',
      method: 'POST',
      handler: configureGeminiHandler,
    },
    {
      path: '/:agentId/configure-gemini',
      method: 'DELETE',
      handler: disableGeminiHandler,
    },
    {
      path: '/:agentId/gemini-status',
      method: 'GET',
      handler: geminiStatusHandler,
    },
    {
      path: '/:agentId/configure-chatgpt',
      method: 'POST',
      handler: configureChatGPTHandler,
    },
    {
      path: '/:agentId/access-control',
      method: 'GET',
      handler: getAccessControlHandler,
    },
    {
      path: '/:agentId/access-control',
      method: 'PUT',
      handler: updateAccessControlHandler,
    },
    {
      path: '/:agentId/api-keys',
      method: 'GET',
      handler: getApiKeysHandler,
    },
    {
      path: '/:agentId/api-keys',
      method: 'POST',
      handler: createApiKeyHandler,
    },
    {
      path: '/:agentId/api-keys/:keyId',
      method: 'PUT',
      handler: renameApiKeyHandler,
    },
    {
      path: '/:agentId/api-keys/:keyId',
      method: 'DELETE',
      handler: deleteApiKeyHandler,
    },
    {
      path: '/:agentId/versions',
      method: 'GET',
      handler: getVersionHistoryHandler,
    },
    {
      path: '/:agentId/versions/:versionId',
      method: 'GET',
      handler: getVersionHandler,
    },
    {
      path: '/:agentId/compare/:fromVersion/:toVersion',
      method: 'GET',
      handler: compareVersionsHandler,
    },
    {
      path: '/:agentId/status',
      method: 'GET',
      handler: getAgentStatusHandler,
    },
    {
      path: '/:agentId/evaluations',
      method: 'GET',
      handler: getAgentEvaluationsHandler,
    },
  ]);

  return baseRouter.getRouter();
}
