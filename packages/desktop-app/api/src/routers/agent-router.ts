import { customerGuestConsoleReceipt } from '../middleware/customer-guest-console-authorization';
import { readCustomerModelCatalog } from '../services/provider/customer-model-catalog';
import { createAgentDeviceSettingsHandlers } from './agent-device-settings-handlers';
import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as fsSync from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';

import type { AgentFact } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { AgentLearningService } from '../services/agent/agent-learning-service';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { initializeAgentSession } from '../services/chat/session-init-service';
import {
  readAgentMemoriesWithMetadata,
  writeAgentMemories,
  clearAgentMemories,
} from '../services/agent/agent-memory-storage';
import {
  readAgentSkillsWithMetadata,
  writeAgentSkills,
  clearAgentSkills,
} from '../services/agent/agent-skills-storage';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { DesktopService } from '../services/core/desktop-automation-service';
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
import { openChatSessionDeepLink, parseSessionFocusFlag } from '../utils/chat-session-focus';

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
  const systemSettingsService = container.resolve(SystemSettingsService);
  const pendingUserMessageService = container.resolve(PendingUserMessageService);
  const agentLearningService = container.resolve(AgentLearningService);
  let desktopService: DesktopService | undefined;
  try {
    desktopService = container.resolve(DesktopService);
  } catch {
    desktopService = undefined;
  }

  const serializeAgentMetadata = (agent: any) => ({
    id: typeof agent?.id === 'string' ? agent.id : '',
    name: typeof agent?.name === 'string' ? agent.name : '',
    shortDescription: typeof agent?.shortDescription === 'string' ? agent.shortDescription : '',
    description: typeof agent?.description === 'string' ? agent.description : '',
    picture: typeof agent?.picture === 'string' ? agent.picture : null,
    examplePhrases: Array.isArray(agent?.examplePhrases)
      ? agent.examplePhrases
          .map((entry: unknown) => {
            if (typeof entry === 'string') {
              return { phrase: entry };
            }
            if (!entry || typeof entry !== 'object') {
              return null;
            }
            const record = entry as Record<string, unknown>;
            if (typeof record.phrase !== 'string' || !record.phrase.trim()) {
              return null;
            }
            return {
              phrase: record.phrase,
              ...(Array.isArray(record.tags)
                ? { tags: record.tags.filter((tag): tag is string => typeof tag === 'string') }
                : {}),
            };
          })
          .filter(Boolean)
      : [],
    ...(agent?.managedSource && typeof agent.managedSource === 'object'
      ? { managedSource: agent.managedSource }
      : {}),
    ...(agent?.importSource && typeof agent.importSource === 'object'
      ? { importSource: agent.importSource }
      : {}),
    ...(typeof agent?.version === 'number' ? { version: agent.version } : {}),
    ...(Array.isArray(agent?.categories)
      ? { categories: agent.categories.filter((value: unknown) => typeof value === 'string') }
      : {}),
    isDefault: agent?.isDefault === true,
    hidden: agent?.hidden === true,
    scenarios: Array.isArray(agent?.scenarios) ? agent.scenarios : [],
  });

  const listAgentMetadataHandler = async (_req: any, res: any) => {
    try {
      const scope = customerGuestConsoleReceipt(_req);
      const agents = scope
        ? [await agentManagementService.getAgent(scope.agentId, { skipProviderHydration: true })].filter(Boolean)
        : await agentManagementService.getAllAgents(true);
      await scope?.assertCurrent();
      return res.json({
        success: true,
        agents: agents.map(serializeAgentMetadata),
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to list agent metadata:', error);
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list agents',
      });
    }
  };

  const getAgentMetadataHandler = async (req: any, res: any) => {
    try {
      const agentId = typeof req.params?.agentId === 'string' ? req.params.agentId.trim() : '';
      if (!agentId) {
        return res.status(400).json({ success: false, error: 'agentId is required' });
      }
      const agent = await agentManagementService.getAgent(agentId, {
        skipProviderHydration: true,
      });
      if (!agent) {
        return res.status(404).json({ success: false, error: 'Agent not found' });
      }
      await customerGuestConsoleReceipt(req)?.assertCurrent();
      return res.json({ success: true, agent: serializeAgentMetadata(agent) });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to get agent metadata:', error);
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get agent',
      });
    }
  };

  // MCP-compliant tools execution endpoint with optional streaming
  const executeToolHandler = async (req: any, res: any) => {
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

  // Get all memories for an agent (app, website, overall, facts)
  const getAgentMemoriesHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;

      // Fetch agent config, overall memories, app memories, and website memories in parallel
      const [agentConfig, overallMemories, appMemories, websiteMemories] = await Promise.all([
        agentManagementService.getAgent(agentId),
        readAgentMemoriesWithMetadata(agentId),
        getAllAppMemories(agentId),
        getAllWebsiteMemories(agentId),
      ]);
      if (!agentConfig) {
        return res.status(404).json({ error: 'Agent not found' });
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

  // Get skills recipe book for an agent
  const getAgentSkillsHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const agentConfig = await agentManagementService.getAgent(agentId);
      if (!agentConfig) {
        return res.status(404).json({ error: 'Agent not found' });
      }
      const skills = await readAgentSkillsWithMetadata(agentId);
      res.json({
        success: true,
        agentId,
        skills,
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to get agent skills:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get agent skills',
      });
    }
  };

  // Update skills recipe book for an agent
  const updateAgentSkillsHandler = async (req: any, res: any) => {
    try {
      const { agentId } = req.params;
      const { text } = req.body;

      if (text === undefined) {
        return res.status(400).json({ error: 'text field is required' });
      }

      if (typeof text !== 'string') {
        return res.status(400).json({ error: 'text must be a string' });
      }

      const agentConfig = await agentManagementService.getAgent(agentId);
      if (!agentConfig) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      if (text.trim().length === 0) {
        await clearAgentSkills(agentId);
      } else {
        await writeAgentSkills(agentId, text);
      }

      const skills = await readAgentSkillsWithMetadata(agentId);
      res.json({
        success: true,
        agentId,
        skills,
      });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to update agent skills:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update agent skills',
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
  // Agent writes remain tool-only. These read routes implement the generated
  // runtime API contract used by the local desktop renderer.
  // Tool approval is now via p1_approvals tool (approve/reject/approve_all actions).
  // Only tool execution and session init routes remain here.
  const toolExecutionRoutes: RouteDefinition[] = [
    // Tool execution endpoints are mounted on REST for the local SDK HTTP transport.
    { path: '/:agentId/tools/execute', method: 'POST', handler: executeToolHandler },
    {
      path: '/:agentId/v:version/tools/execute',
      method: 'POST',
      handler: executeVersionedToolHandler,
    },
    { path: '/:agentId/latest/tools/execute', method: 'POST', handler: executeLatestToolHandler },
  ];

  const deviceSettings = createAgentDeviceSettingsHandlers(() => storageManager);
  const metadataRoutes: RouteDefinition[] = [
    { path: '/:agentId/devices', method: 'GET', handler: deviceSettings.get },
    { path: '/:agentId/devices', method: 'POST', handler: deviceSettings.attach },
    { path: '/:agentId/devices', method: 'PATCH', handler: deviceSettings.setAccess },
    { path: '/', method: 'GET', handler: listAgentMetadataHandler },
    { path: '/:agentId', method: 'GET', handler: getAgentMetadataHandler },
    { path: '/:agentId/model-catalog', method: 'GET', handler: async (req, res) => {
      if (Object.keys(req.query).length || (req.body && Object.keys(req.body).length))
        return res.status(400).json({ error: 'Unknown model catalog input' });
      try {
        await customerGuestConsoleReceipt(req)?.assertCurrent();
        const agent = await agentManagementService.getAgent(req.params.agentId, { skipProviderHydration: true });
        if (!agent) return res.status(404).json({ error: 'Agent unavailable' });
        const catalog = await readCustomerModelCatalog();
        await customerGuestConsoleReceipt(req)?.assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json({ success: true, catalog, settings: { provider: agent.providerSettings?.chatProvider ?? null, model: agent.providerSettings?.chatModel ?? null } });
      } catch { return res.status(503).json({ error: 'Connected account model catalog unavailable' }); }
    } },
    { path: '/:agentId/model-catalog', method: 'PUT', handler: async (req, res) => {
      if (Object.keys(req.query).length || !req.body || Array.isArray(req.body) ||
          Object.keys(req.body).sort().join(',') !== 'model,provider' || req.body.provider !== 'codex' ||
          typeof req.body.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(req.body.model))
        return res.status(400).json({ error: 'Invalid model selection' });
      const scope = customerGuestConsoleReceipt(req);
      if (!scope || scope.agentId !== req.params.agentId) return res.status(403).json({ error: 'Configured native agent required' });
      try {
        await scope.assertCurrent();
        const catalog = await readCustomerModelCatalog();
        if (!catalog?.models.some(model => model.id === req.body.model))
          return res.status(400).json({ error: 'Selected account model unavailable' });
        const agent = await agentManagementService.getAgent(scope.agentId, { skipProviderHydration: true });
        await scope.assertCurrent();
        if (!agent) return res.status(403).json({ error: 'Configured native agent required' });
        await agentManagementService.updateAgent(scope.agentId, {
          providerSettings: { ...agent.providerSettings, chatProvider: 'codex', chatModel: req.body.model },
        });
        await scope.assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json({ success: true });
      } catch { return res.status(503).json({ error: 'Connected account model selection unavailable' }); }
    } },
  ];

  // Memory endpoints - available via both IPC and REST
  const memoryRoutes: RouteDefinition[] = [
    { path: '/:agentId/memories', method: 'GET', handler: getAgentMemoriesHandler },
    { path: '/:agentId/facts', method: 'PUT', handler: updateAgentFactsHandler },
    { path: '/:agentId/skills', method: 'GET', handler: getAgentSkillsHandler },
    { path: '/:agentId/skills', method: 'PUT', handler: updateAgentSkillsHandler },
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

  ipcRouter.registerRoutes(toolExecutionRoutes);
  ipcRouter.registerRoutes(metadataRoutes);
  ipcRouter.registerRoutes(memoryRoutes);
  restRouter.registerRoutes(toolExecutionRoutes);
  restRouter.registerRoutes(metadataRoutes);
  restRouter.registerRoutes(memoryRoutes);

  return restRouter.getRouter();
}
