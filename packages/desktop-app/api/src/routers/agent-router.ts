import type { RuntimeApi } from '@aglit-ai/types';
import { readAgentCodexMemories, updateAgentCodexMemory } from '../services/provider/codex-memory-view';
import { prepareSelectedUserModelConnection, hasUserModelConnectionBroker, resolveUserModelConnectionId } from '../services/provider/model-connection-broker';
import { userModelConnections } from '../services/provider/user-model-connections';
import type { Request } from 'express';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { listGlobalSkillsForAgent, updateGlobalSkill } from '../services/skills/global-skills-service';
import { getAgentSkillsOverview } from '../services/skills/skills-service';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { validateModelOperation } from './model-connections-router';
import { customerGuestConsoleReceipt } from '../middleware/customer-guest-console-authorization';
import { readCustomerModelCatalog } from '../services/provider/customer-model-catalog';
import { createAgentDeviceSettingsHandlers } from './agent-device-settings-handlers';
import { createAgentFolderSyncHandlers } from './agent-folder-sync-handlers';
import { container } from 'tsyringe';

import { AgentManagementService } from '../services/agent/agent-management-service';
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
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import type { RouteDefinition } from '../utils/route-registry';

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
      return res.json({ success: true, agent: {
        ...serializeAgentMetadata(agent),
        systemPrompt: agent.systemPrompt ?? '',
        riskInstructions: agent.riskInstructions ?? '',
        memoryEnabled: agent.memoryEnabled ?? true,
        providerSettings: agent.providerSettings,
        toolIds: agent.toolIds ?? [],
        toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext ?? {},
        maxToolResponseSize: agent.maxToolResponseSize,
        enableAutopilotByDefault: agent.enableAutopilotByDefault ?? false,
      } });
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

  // Read the settings memory overview.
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
      const overview = await getAgentSkillsOverview({ agentId });
      res.json({
        success: true,
        agentId,
        skills: { ...overview.stored, text: overview.stored?.text ?? '', globalSkills: overview.globalSkills },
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
    if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid skills input' });
    try { validateModelOperation('updateAgentSkills', req.body); }
    catch { return res.status(400).json({ error: 'Invalid skills input' }); }
    const assertCurrent = settingsWriteScope(req);
    if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
    try {
      await assertCurrent();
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

      await assertCurrent();
      if (text.trim().length === 0) {
        await clearAgentSkills(agentId);
      } else {
        await writeAgentSkills(agentId, text);
      }

      await assertCurrent();
      const skills = await readAgentSkillsWithMetadata(agentId);
      res.json({
        success: true,
        agentId,
        skills: skills ?? { text: '' },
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
  // Model tools retain their execution boundary; settings use runtime HTTP routes.
  const toolExecutionRoutes: RouteDefinition[] = [
    // Tool execution endpoints are mounted on REST for the local SDK HTTP transport.
    { path: '/:agentId/tools/execute', method: 'POST', handler: executeToolHandler },

  ];

  // Consolidated remote authentication validates these routing selectors. They
  // locate the authorized device; they never supply settings or grant access.
  const hasUnknownSettingsQuery = (req: Request, extra: string[] = []) =>
    Object.keys(req.query).some(key => !['deviceId', 'workspaceId', 'agentId',...extra].includes(key));

  const settingsWriteScope = (req: Request) => {
    const scope = customerGuestConsoleReceipt(req) ?? (req as RemoteAccessRequest).authorizedAgentSettingsScope ??
      (req as RemoteAccessRequest).authorizedDeviceSettingsScope;
    const sourceOperator = () => isAuthenticatedLocalSdkRequest(req) &&
      isSourceDevelopmentSdkOperator(req, storageManager.userDataPath);
    if (scope ? scope.agentId !== req.params.agentId : !sourceOperator()) return null;
    return async () => {
      if (scope) await scope.assertCurrent();
      else if (!sourceOperator()) throw new Error('Original development operator required');
    };
  };

  const deviceSettings = createAgentDeviceSettingsHandlers(() => storageManager);
  const syncedFolders = createAgentFolderSyncHandlers(storageManager, settingsWriteScope);
  const metadataRoutes: RouteDefinition[] = [
    { path: '/:agentId/folder-sync', method: 'GET', handler: syncedFolders.get },
    { path: '/:agentId/folder-sync', method: 'PUT', handler: syncedFolders.configure },
    { path: '/:agentId/folder-sync/run', method: 'POST', handler: syncedFolders.run },
    { path: '/:agentId/folder-sync/manifest', method: 'POST', handler: syncedFolders.manifest },
    { path: '/:agentId/folder-sync/blocks', method: 'POST', handler: syncedFolders.blocks },
    { path: '/:agentId/devices', method: 'GET', handler: deviceSettings.get },
    { path: '/:agentId/devices', method: 'POST', handler: deviceSettings.attach },
    { path: '/', method: 'GET', handler: listAgentMetadataHandler },
    { path: '/:agentId', method: 'GET', handler: getAgentMetadataHandler },
    { path: '/:agentId/codex-memories', method: 'GET', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req) || req.body && Object.keys(req.body).length) return res.status(400).json({ error: 'Unknown memory input' });
      try {
        await customerGuestConsoleReceipt(req)?.assertCurrent();
        const agent = await agentManagementService.getAgent(req.params.agentId, { skipProviderHydration: true });
        if (!agent) return res.status(404).json({ error: 'Agent unavailable' });
        const settings = agent.providerSettings;
        if (settings?.chatProvider && settings.chatProvider !== 'codex') return res.json({ status: 'unsupported', documents: [] });
        const view = await readAgentCodexMemories(storageManager, req.params.agentId);
        await customerGuestConsoleReceipt(req)?.assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json(view);
      } catch { return res.status(503).json({ error: 'Codex memories unavailable' }); }
    } },
    { path: '/:agentId/name', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid agent name' });
      try { validateModelOperation('updateAgentName', req.body); }
      catch { return res.status(400).json({ error: 'Invalid agent name' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        await assertCurrent();
        const agent = await agentManagementService.getAgent(req.params.agentId, { skipProviderHydration: true });
        if (!agent) return res.status(404).json({ error: 'Agent unavailable' });
        await assertCurrent();
        const updated = await agentManagementService.updateAgent(req.params.agentId, { name: req.body.name.trim() });
        await assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json({ success: true, name: updated.name });
      } catch { return res.status(503).json({ error: 'Couldn’t save agent name' }); }
    } },
    { path: '/:agentId/codex-memories', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid memory input' });
      try { validateModelOperation('updateAgentCodexMemory', req.body); }
      catch { return res.status(400).json({ error: 'Invalid memory input' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        await assertCurrent();
        await updateAgentCodexMemory(storageManager, req.params.agentId, req.body);
        await assertCurrent();
        return res.json({ success: true });
      } catch { return res.status(409).json({ error: 'Memory could not be saved. Refresh before retrying.' }); }
    } },
    { path: '/:agentId/skills/:skillId', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid skill input' });
      try { validateModelOperation('updateAgentSkill', req.body); }
      catch { return res.status(400).json({ error: 'Invalid skill input' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        await assertCurrent();
        const skills = await listGlobalSkillsForAgent(req.params.agentId);
        if (!skills.some(skill => skill.id === req.params.skillId)) return res.status(404).json({ error: 'Assigned skill unavailable' });
        await assertCurrent();
        const skill = await updateGlobalSkill(req.params.skillId, req.body);
        await assertCurrent();
        if (!skill) return res.status(404).json({ error: 'Skill unavailable' });
        return res.json({ success: true, skill });
      } catch { return res.status(503).json({ error: 'Couldn’t save skill' }); }
    } },
    { path: '/:agentId/system-prompt', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid system prompt' });
      try { validateModelOperation('updateAgentSystemPrompt', req.body); }
      catch { return res.status(400).json({ error: 'Invalid system prompt' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        await assertCurrent();
        const agent = await agentManagementService.getAgent(req.params.agentId, { skipProviderHydration: true });
        if (!agent) return res.status(404).json({ error: 'Agent unavailable' });
        await assertCurrent();
        const updated = await agentManagementService.updateAgent(req.params.agentId, { systemPrompt: req.body.systemPrompt });
        await assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json({ success: true, systemPrompt: updated.systemPrompt ?? '' });
      } catch { return res.status(503).json({ error: 'Couldn’t save system prompt' }); }
    } },
    { path: '/:agentId/approval-settings', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid approval settings' });
      try { validateModelOperation('updateAgentApprovalSettings', req.body); }
      catch { return res.status(400).json({ error: 'Invalid approval settings' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        await assertCurrent();
        const agent = await agentManagementService.getAgent(req.params.agentId, { skipProviderHydration: true });
        if (!agent) return res.status(404).json({ error: 'Agent unavailable' });
        await assertCurrent();
        const updated = await agentManagementService.updateAgent(req.params.agentId, {
          enableAutopilotByDefault: req.body.enableAutopilotByDefault,
          riskInstructions: req.body.riskInstructions,
        });
        await assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json({ success: true, settings: {
          enableAutopilotByDefault: updated.enableAutopilotByDefault === true,
          riskInstructions: updated.riskInstructions ?? '',
        } });
      } catch { return res.status(503).json({ error: 'Approval settings unavailable' }); }
    } },
    { path: '/:agentId/model-catalog', method: 'GET', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req,['useModelProxy','connectionId']) || (req.body && Object.keys(req.body).length) ||
          (req.query.useModelProxy !== undefined && !['true','false'].includes(String(req.query.useModelProxy))) ||
          req.query.connectionId !== undefined && (typeof req.query.connectionId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(req.query.connectionId)))
        return res.status(400).json({error:'Unknown model catalog input'});
      try {
        await settingsWriteScope(req)?.();
        const agent = await agentManagementService.getAgent(req.params.agentId,{skipProviderHydration:true});
        if (!agent) return res.status(404).json({error:'Agent unavailable'});
        const settings = agent.providerSettings;
        const useModelProxy = req.query.useModelProxy===undefined ? settings?.useModelProxy===true : req.query.useModelProxy==='true';
        await prepareSelectedUserModelConnection(storageManager);
        let proxyingEnabled = false;
        let accounts: RuntimeApi.ModelConnectionSnapshot['connections'] | undefined;
        let selectedConnectionId: string | null = typeof req.query.connectionId === 'string'
          ? req.query.connectionId : settings?.chatEndpointId || null;
        let catalog = hasUserModelConnectionBroker() ? null : await readCustomerModelCatalog();
        if (hasUserModelConnectionBroker()) {
          const snapshot = await (await userModelConnections(storageManager)).snapshot();
          proxyingEnabled = snapshot.proxying_enabled;
          accounts = snapshot.connections;
          const eligible = accounts.filter(account => account.available && (useModelProxy
            ? proxyingEnabled : account.kind === 'local' && !account.id.startsWith('local:pool:')));
          const requested = selectedConnectionId || (useModelProxy ? snapshot.selection.connection_id : null);
          const selected = eligible.find(account => account.id === requested || account.id === 'local:custom:' + requested);
          selectedConnectionId = selected?.id ?? requested;
          const models = [...new Map((selected ? [selected] : eligible).flatMap(account => account.models)
            .map(model => [model.provider + ':' + model.id, { id: model.id, name: model.name, provider: model.provider }])).values()];
          catalog = { models, defaultModel: models.find(model => model.id === settings?.chatModel)?.id ?? models[0]?.id ?? null };
        }
        const provider=settings?.chatProvider??null;
        await settingsWriteScope(req)?.();res.setHeader('cache-control','no-store');
        return res.json({success:true,catalog,proxyingEnabled,...(accounts ? {accounts} : {}),settings:{provider,model:settings?.chatModel??null,useModelProxy,connectionId:selectedConnectionId}});
      } catch {return res.status(503).json({error:'Connected account model catalog unavailable'});}
    } },
    { path: '/:agentId/model-catalog', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid model selection' });
      try { validateModelOperation('updateAgentModelSelection', req.body); }
      catch { return res.status(400).json({ error: 'Invalid model selection' }); }
      const nativeScope = customerGuestConsoleReceipt(req);
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        await assertCurrent();
        const agent = await agentManagementService.getAgent(req.params.agentId, { skipProviderHydration: true });
        if (!agent) return res.status(404).json({ error: 'Agent unavailable' });
        const saved = agent.providerSettings;
        const requestedConnection = req.body.connectionId === null ? undefined : req.body.connectionId ?? (saved?.chatProvider === req.body.provider ? saved?.chatEndpointId : undefined);
        await prepareSelectedUserModelConnection(storageManager);
        const connectionId=hasUserModelConnectionBroker()?await resolveUserModelConnectionId(storageManager,req.body.provider,req.body.useModelProxy===true,requestedConnection):undefined;
        const catalog = await readCustomerModelCatalog(connectionId);
        if (catalog && !catalog.models.some(model => model.id === req.body.model && model.provider === req.body.provider))
          return res.status(400).json({ error: 'Selected account model unavailable' });
        if (!catalog && nativeScope) return res.status(400).json({ error: 'Connected account model required' });
        await assertCurrent();
        const selection = { chatProvider: req.body.provider, chatModel: req.body.model, useModelProxy: req.body.useModelProxy===true, chatEndpointId: connectionId ?? requestedConnection ?? '' };
        await agentManagementService.updateAgent(req.params.agentId, {
          providerSettings: { ...agent.providerSettings, ...selection },
        });
        await assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json({ success: true });
      } catch { return res.status(503).json({ error: 'Connected account model selection unavailable' }); }
    } },
  ];

  const settingsInput = (operation: Parameters<typeof validateModelOperation>[0], handler: RouteDefinition['handler']): RouteDefinition['handler'] =>
    async (req, res) => {
      try { validateModelOperation(operation, req.body); }
      catch { return res.status(400).json({ error: 'Invalid agent settings input' }); }
      return handler(req, res);
    };

  // Memory settings use authenticated runtime HTTP operations.
  const memoryRoutes: RouteDefinition[] = [
    { path: '/:agentId/memories', method: 'GET', handler: getAgentMemoriesHandler },
    { path: '/:agentId/skills', method: 'GET', handler: getAgentSkillsHandler },
    { path: '/:agentId/skills', method: 'PUT', handler: updateAgentSkillsHandler },
    // Overall memory endpoints
    { path: '/:agentId/memories/overall', method: 'PUT', handler: settingsInput('updateAgentOverallMemory', updateOverallMemoriesHandler) },
    { path: '/:agentId/memories/overall', method: 'DELETE', handler: deleteOverallMemoriesHandler },
    // App memory endpoints
    {
      path: '/:agentId/memories/apps/:appId/:memoryId',
      method: 'PUT',
      handler: settingsInput('updateAgentAppMemory', updateAppMemoryHandler),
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
      handler: settingsInput('updateAgentWebsiteMemory', updateWebsiteMemoryHandler),
    },
    {
      path: '/:agentId/memories/websites/:memoryId',
      method: 'DELETE',
      handler: settingsInput('deleteAgentWebsiteMemory', deleteWebsiteMemoryHandler),
    },
  ];

  ipcRouter.registerRoutes(toolExecutionRoutes);
  ipcRouter.registerRoutes(metadataRoutes);
  restRouter.registerRoutes(toolExecutionRoutes);
  restRouter.registerRoutes(metadataRoutes);
  restRouter.registerRoutes(memoryRoutes);

  return restRouter.getRouter();
}
