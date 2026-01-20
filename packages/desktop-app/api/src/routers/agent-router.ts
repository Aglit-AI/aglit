import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';

import type { AgentFact, AgentShortcut, Provider, SampleUtteranceConfig } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import {
  readAgentMemoriesWithMetadata,
  writeAgentMemories,
  clearAgentMemories,
} from '../services/agent/agent-memory-storage';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { WarmSessionManager } from '../services/core/warm-session-manager';
import {
  getAllAppMemories,
  updateAppMemory,
  deleteAppMemory,
} from '../services/memory/app-memory-service';
import {
  getAllWebsiteMemories,
  updateWebsiteMemory,
  deleteWebsiteMemory,
} from '../services/memory/website-memory-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import type { RouteDefinition } from '../utils/route-registry';
import { createTypedHandler } from '../utils/typed-handler';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

export interface AgentRouterDependencies {
  agentManagementService?: AgentManagementService; // Optional - will create new if not provided
}

export function createAgentRouter(deps: AgentRouterDependencies, config: BaseRouterConfig) {
  const ipcRouter = new BaseRouter({ ...config, mode: 'ipc' });
  const restRouter = new BaseRouter({ ...config, mode: 'rest' });

  // Initialize services - use provided services or resolve from container
  const agentManagementService =
    deps.agentManagementService || container.resolve(AgentManagementService);
  const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
  const warmSessionManager = container.resolve(WarmSessionManager);
  const systemSettingsService = container.resolve(SystemSettingsService);
  const toolsProviderService = container.resolve(ToolsProviderService);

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

  // MCP-compliant tools execution endpoint with optional streaming
  const executeToolHandler = (req: any, res: any) => {
    verboseLog(
      '🔧 [AgentRouter] Direct tool execution via /agents/:agentId/tools/execute endpoint'
    );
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

  // Execute one-shot command handler with streaming
  const initializeSessionHandler = createTypedHandler<'/agents/{agentId}/sessions/init', 'post'>(
    async (req, res) => {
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

        // Load agent config and system settings in parallel to reduce latency
        const [agentConfig, systemSettings] = await Promise.all([
          agentManagementService.getAgent(agentId).catch((err: any) => {
            console.warn(`⚠️ [AgentRouter] Failed to resolve agent for ${agentId}:`, err);
            return null;
          }),
          systemSettingsService.getSettings().catch(() => null),
        ]);
        let agentVersion: number | null = agentConfig?.version ?? null;

        // Determine provider: request > agent config > system settings > error
        let normalizedProvider: Provider;
        let providerSource: 'session' | 'agent' | 'system';
        if (provider) {
          normalizedProvider = normalizeProvider(provider) as Provider;
          providerSource = 'session';
        } else if (agentConfig?.providerSettings?.chatProvider) {
          normalizedProvider = normalizeProvider(
            agentConfig.providerSettings.chatProvider
          ) as Provider;
          providerSource = 'agent';
        } else if (systemSettings?.providerSettings?.chatProvider) {
          normalizedProvider = normalizeProvider(
            systemSettings.providerSettings.chatProvider
          ) as Provider;
          providerSource = 'system';
        } else {
          return res.status(400).json({
            error:
              'No provider configured. Please configure a provider in agent settings or system settings.',
          });
        }

        // Determine model: request > agent config > system settings > null
        let normalizedModel: string | null = null;
        if (model && model.trim()) {
          normalizedModel = model.trim();
        } else if (agentConfig?.providerSettings?.chatModel) {
          normalizedModel = agentConfig.providerSettings.chatModel;
        } else {
          normalizedModel = systemSettings?.providerSettings?.chatModel ?? null;
        }

        let warmRecord: any = null;
        try {
          warmRecord = await warmSessionManager.reserveWarmSession(
            agentId,
            normalizedProvider,
            normalizedModel,
            providerSource,
            agentVersion,
            sessionContext
          );
        } catch {
          // Warm session reservation failed, will fall back to cold start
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

        // Create empty conversation.jsonl so the session is recognized as valid
        const conversationPath = path.join(sessionPath, 'conversation.jsonl');
        await fs.writeFile(conversationPath, '', 'utf-8');

        const sessionConfigPath = path.join(sessionPath, 'session-config.json');
        const now = new Date().toISOString();
        const sessionConfig = {
          providerSettings: {
            chatProvider: normalizedProvider,
            chatModel: normalizedModel,
            visionProvider: normalizedProvider,
            visionModel: normalizedModel,
          },
          providerSource,
          visionProviderSource: providerSource,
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
    }
  );

  // Get all memories for an agent (app, website, overall, facts)
  const getAgentMemoriesHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;

      // Fetch agent config, overall memories, app memories, and website memories in parallel
      const [agentConfig, overallMemories, appMemories, websiteMemories, allTools] =
        await Promise.all([
          agentManagementService.getAgent(agentId),
          readAgentMemoriesWithMetadata(agentId),
          getAllAppMemories(agentId),
          getAllWebsiteMemories(agentId),
          toolsProviderService.getAllProviderTools(),
        ]);

      if (!agentConfig) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      // Build a map of tool IDs to display names for quick lookup
      const toolDisplayNameMap = new Map<string, string>();
      for (const tool of allTools) {
        const toolId = tool.id || tool.name || '';
        if (toolId) {
          toolDisplayNameMap.set(toolId, tool.displayName || tool.name || toolId);
        }
      }

      // Extract tool shortcuts from toolIdToAgentSpecificToolContext
      // These are sample utterances configured per-tool in the agent's tool context
      interface ToolShortcut {
        toolId: string;
        toolName: string;
        utterance: string;
        fixedInputs?: Record<string, unknown>;
        spokenOverview?: string;
      }
      const toolShortcuts: ToolShortcut[] = [];
      const toolContexts = agentConfig.toolIdToAgentSpecificToolContext || {};

      for (const [toolId, context] of Object.entries(toolContexts)) {
        if (!context) continue;

        const sampleUtterances = context.sampleUtterances as SampleUtteranceConfig[] | undefined;
        if (!sampleUtterances || !Array.isArray(sampleUtterances)) continue;

        const toolName = toolDisplayNameMap.get(toolId) || toolId;

        for (const utterance of sampleUtterances) {
          // Handle both string and object formats
          const utteranceText =
            typeof utterance === 'string' ? utterance : utterance.utterance || '';
          if (!utteranceText) continue;

          const shortcut: ToolShortcut = {
            toolId,
            toolName,
            utterance: utteranceText,
          };

          // Include fixedInputs and spokenOverview if available
          if (typeof utterance === 'object') {
            if (utterance.fixedInputs) {
              shortcut.fixedInputs = utterance.fixedInputs;
            }
            if (utterance.spokenOverview) {
              shortcut.spokenOverview = utterance.spokenOverview;
            }
          }

          toolShortcuts.push(shortcut);
        }
      }

      res.json({
        success: true,
        agentId,
        memories: {
          // Overall cross-session memory text
          overall: overallMemories,
          // App-specific memories by bundle ID
          apps: appMemories,
          // Website-specific memories by URL key
          websites: websiteMemories,
        },
        // User-defined facts from agent config
        facts: agentConfig.facts || [],
        // Voice shortcuts mapping phrases to tools (user-defined)
        shortcuts: agentConfig.shortcuts || [],
        // Tool shortcuts from sample utterances in tool contexts (tool-defined)
        toolShortcuts,
        memoryEnabled: agentConfig.memoryEnabled ?? true,
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to get agent memories:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get agent memories',
      });
    }
  };

  // Update facts for an agent
  const updateAgentFactsHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const { facts } = req.body;

      if (!Array.isArray(facts)) {
        return res.status(400).json({ error: 'facts must be an array' });
      }

      // Validate each fact
      const now = new Date().toISOString();
      const validatedFacts: AgentFact[] = facts.map((fact: any, index: number) => {
        if (!fact.content || typeof fact.content !== 'string') {
          throw new Error(`Fact at index ${index} must have a content string`);
        }
        return {
          id: fact.id || crypto.randomUUID(),
          content: fact.content.trim(),
          category: fact.category?.trim() || undefined,
          createdAt: fact.createdAt || now,
          updatedAt: now,
        };
      });

      // Update agent with new facts
      const updatedAgent = await agentManagementService.updateAgent(agentId, {
        facts: validatedFacts,
      });

      res.json({
        success: true,
        agentId,
        facts: updatedAgent.facts || [],
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to update agent facts:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update agent facts',
      });
    }
  };

  // Update shortcuts for an agent
  const updateAgentShortcutsHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const { shortcuts } = req.body;

      if (!Array.isArray(shortcuts)) {
        return res.status(400).json({ error: 'shortcuts must be an array' });
      }

      // Validate each shortcut
      const now = new Date().toISOString();
      const validatedShortcuts: AgentShortcut[] = shortcuts.map((shortcut: any, index: number) => {
        if (!shortcut.phrase || typeof shortcut.phrase !== 'string') {
          throw new Error(`Shortcut at index ${index} must have a phrase string`);
        }
        if (!shortcut.toolId || typeof shortcut.toolId !== 'string') {
          throw new Error(`Shortcut at index ${index} must have a toolId string`);
        }
        return {
          id: shortcut.id || crypto.randomUUID(),
          phrase: shortcut.phrase.trim(),
          toolId: shortcut.toolId,
          toolName: shortcut.toolName?.trim() || undefined,
          params: shortcut.params || undefined,
          description: shortcut.description?.trim() || undefined,
          createdAt: shortcut.createdAt || now,
          updatedAt: now,
        };
      });

      // Update agent with new shortcuts
      const updatedAgent = await agentManagementService.updateAgent(agentId, {
        shortcuts: validatedShortcuts,
      });

      res.json({
        success: true,
        agentId,
        shortcuts: updatedAgent.shortcuts || [],
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to update agent shortcuts:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update agent shortcuts',
      });
    }
  };

  // Update overall memories for an agent
  const updateOverallMemoriesHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const { text } = req.body;

      if (text === undefined) {
        return res.status(400).json({ error: 'text field is required' });
      }

      if (typeof text !== 'string') {
        return res.status(400).json({ error: 'text must be a string' });
      }

      if (text.trim().length === 0) {
        // If empty, clear the memories
        await clearAgentMemories(agentId);
      } else {
        await writeAgentMemories(agentId, text.trim());
      }

      const updatedMemories = await readAgentMemoriesWithMetadata(agentId);
      res.json({
        success: true,
        agentId,
        overall: updatedMemories,
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to update overall memories:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update overall memories',
      });
    }
  };

  // Delete overall memories for an agent
  const deleteOverallMemoriesHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      await clearAgentMemories(agentId);
      res.json({ success: true, agentId });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to delete overall memories:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete overall memories',
      });
    }
  };

  // Update an app memory
  const updateAppMemoryHandler = async (req: any, res: any) => {
    try {
      const { agentId, appId, memoryId } = req.params;
      const { content } = req.body;

      if (!content || typeof content !== 'string') {
        return res.status(400).json({ error: 'content must be a non-empty string' });
      }

      const updated = await updateAppMemory(
        agentId,
        decodeURIComponent(appId),
        memoryId,
        content.trim()
      );
      if (!updated) {
        return res.status(404).json({ error: 'Memory not found' });
      }

      res.json({ success: true, memory: updated });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to update app memory:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update app memory',
      });
    }
  };

  // Delete an app memory
  const deleteAppMemoryHandler = async (req: any, res: any) => {
    try {
      const { agentId, appId, memoryId } = req.params;
      const deleted = await deleteAppMemory(agentId, decodeURIComponent(appId), memoryId);
      if (!deleted) {
        return res.status(404).json({ error: 'Memory not found' });
      }
      res.json({ success: true });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to delete app memory:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete app memory',
      });
    }
  };

  // Update a website memory
  const updateWebsiteMemoryHandler = async (req: any, res: any) => {
    try {
      const { agentId, memoryId } = req.params;
      const { urlKey, content } = req.body;

      if (!urlKey || typeof urlKey !== 'string') {
        return res.status(400).json({ error: 'urlKey must be a non-empty string' });
      }
      if (!content || typeof content !== 'string') {
        return res.status(400).json({ error: 'content must be a non-empty string' });
      }

      const updated = await updateWebsiteMemory(agentId, urlKey, memoryId, content.trim());
      if (!updated) {
        return res.status(404).json({ error: 'Memory not found' });
      }

      res.json({ success: true, memory: updated });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to update website memory:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update website memory',
      });
    }
  };

  // Delete a website memory
  const deleteWebsiteMemoryHandler = async (req: any, res: any) => {
    try {
      const { agentId, memoryId } = req.params;
      const { urlKey } = req.body;

      if (!urlKey || typeof urlKey !== 'string') {
        return res.status(400).json({ error: 'urlKey must be a non-empty string' });
      }

      const deleted = await deleteWebsiteMemory(agentId, urlKey, memoryId);
      if (!deleted) {
        return res.status(404).json({ error: 'Memory not found' });
      }
      res.json({ success: true });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to delete website memory:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete website memory',
      });
    }
  };

  // Register routes
  // NOTE: All agent management is now via p1_system_agent tool.
  // Tool approval is now via p1_system tool (approve/reject actions).
  // Only tool execution and session init routes remain here.
  const routes: RouteDefinition[] = [
    // Tool execution endpoints
    { path: '/:agentId/tools/execute', method: 'POST', handler: executeToolHandler },
    {
      path: '/:agentId/v:version/tools/execute',
      method: 'POST',
      handler: executeVersionedToolHandler,
    },
    { path: '/:agentId/latest/tools/execute', method: 'POST', handler: executeLatestToolHandler },
    // Session initialization
    { path: '/:agentId/sessions/init', method: 'POST', handler: initializeSessionHandler },
  ];

  // Memory endpoints - available via both IPC and REST
  const memoryRoutes: RouteDefinition[] = [
    { path: '/:agentId/memories', method: 'GET', handler: getAgentMemoriesHandler },
    { path: '/:agentId/facts', method: 'PUT', handler: updateAgentFactsHandler },
    { path: '/:agentId/shortcuts', method: 'PUT', handler: updateAgentShortcutsHandler },
    // Overall memory endpoints
    { path: '/:agentId/memories/overall', method: 'PUT', handler: updateOverallMemoriesHandler },
    { path: '/:agentId/memories/overall', method: 'DELETE', handler: deleteOverallMemoriesHandler },
    // App memory endpoints
    {
      path: '/:agentId/memories/apps/:appId/:memoryId',
      method: 'PUT',
      handler: updateAppMemoryHandler,
    },
    {
      path: '/:agentId/memories/apps/:appId/:memoryId',
      method: 'DELETE',
      handler: deleteAppMemoryHandler,
    },
    // Website memory endpoints
    {
      path: '/:agentId/memories/websites/:memoryId',
      method: 'PUT',
      handler: updateWebsiteMemoryHandler,
    },
    {
      path: '/:agentId/memories/websites/:memoryId',
      method: 'DELETE',
      handler: deleteWebsiteMemoryHandler,
    },
  ];

  ipcRouter.registerRoutes(routes);
  ipcRouter.registerRoutes(memoryRoutes);
  restRouter.registerRoutes(memoryRoutes);

  // NOTE: Tool execution and session initialization are IPC-only.
  // If you see "404 not found" errors for these endpoints, update the code to use IPC via
  // window.electronAPI.invoke('api', { method: 'POST', path, body })

  return restRouter.getRouter();
}
