import { agentSettings } from '../services/provider/agent-settings';
import { readAgentModelCatalog, saveAgentModelSelection } from '../services/provider/agent-model-settings';
import { readAgentCodexMemories } from '../services/provider/codex-memory-view';
import type { Request } from 'express';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { validateModelOperation } from './model-connections-router';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { createAgentPasswordSettingsHandlers } from './agent-password-settings-handlers';
import { createAgentDeviceSettingsHandlers } from './agent-device-settings-handlers';
import { createAgentFolderSyncHandlers } from './agent-folder-sync-handlers';
import { container } from 'tsyringe';

import { EmployeeManagementService } from '../services/agent/employee-management-service';
import {
  readAgentMemoriesWithMetadata,
  writeAgentMemories,
  clearAgentMemories,
} from '../services/agent/agent-memory-storage';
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
  employeeManagementService?: EmployeeManagementService; // Optional - will create new if not provided
}

export function createAgentRouter(deps: AgentRouterDependencies, config: BaseRouterConfig) {
  const ipcRouter = new BaseRouter({ ...config, mode: 'ipc' });
  const restRouter = new BaseRouter({ ...config, mode: 'rest' });

  // Initialize services - use provided services or resolve from container
  const employeeManagementService =
    deps.employeeManagementService || container.resolve(EmployeeManagementService);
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
        ? [await employeeManagementService.getAgent(scope.employeeId, { skipProviderHydration: true })].filter(Boolean)
        : await employeeManagementService.getAllAgents(true);
      await scope?.assertCurrent();
      return res.json({
        success: true,
        // A CLI can update before its runtime. Advertise employee routing on
        // the directory response it already reads before choosing a transport.
        ...(!scope ? { supportsOwnerChatRead: true } : {}),
        installedEmployeeId: scope?.employeeId ?? (await employeeManagementService.getInstalledEmployee()).id,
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
      const employeeId = typeof req.params?.employeeId === 'string' ? req.params.employeeId.trim() : '';
      if (!employeeId) {
        return res.status(400).json({ success: false, error: 'employeeId is required' });
      }
      const agent = await employeeManagementService.getAgent(employeeId, {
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
      '🔧 [AgentRouter] Direct tool execution via /agents/:employeeId/tools/execute endpoint'
    );
    return employeeManagementService.executeAgentTool(req, res);
  };

  // Read the settings memory overview.
  const getAgentMemoriesHandler = async (req: any, res: any) => {
    try {
      const { employeeId } = req.params;

      // Fetch agent config, overall memories, app memories, and website memories in parallel
      const [agentConfig, overallMemories, appMemories, websiteMemories] = await Promise.all([
        employeeManagementService.getAgent(employeeId),
        readAgentMemoriesWithMetadata(employeeId),
        getAllAppMemories(employeeId),
        getAllWebsiteMemories(employeeId),
      ]);
      if (!agentConfig) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      res.json({
        success: true,
        employeeId,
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
      const { employeeId } = req.params;
      const { text } = req.body;

      if (text === undefined) {
        return res.status(400).json({ error: 'text field is required' });
      }

      if (typeof text !== 'string') {
        return res.status(400).json({ error: 'text must be a string' });
      }

      if (text.trim().length === 0) {
        // If empty, clear the memories
        await clearAgentMemories(employeeId);
      } else {
        await writeAgentMemories(employeeId, text.trim());
      }

      const updatedMemories = await readAgentMemoriesWithMetadata(employeeId);
      res.json({
        success: true,
        employeeId,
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
      const { employeeId } = req.params;
      await clearAgentMemories(employeeId);
      res.json({ success: true, employeeId });
    } catch (error) {
      console.error('❌ [AgentRouter] Failed to delete overall memories:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete overall memories',
      });
    }
  };

  // Get skills recipe book for an agent
  const getAgentSkillsHandler = async (req:any,res:any) => {
    try { return res.json(await callAgentSettings(req,'skills',false,async()=>{await settingsWriteScope(req)?.();})); }
    catch { return res.status(503).json({error:'Agent skills unavailable'}); }
  };

  // Update skills recipe book for an agent
  const updateAgentSkillsHandler = async (req: any, res: any) => {
    if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid skills input' });
    try { validateModelOperation('updateAgentSkills', req.body); }
    catch { return res.status(400).json({ error: 'Invalid skills input' }); }
    const assertCurrent = settingsWriteScope(req);
    if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
    try {
      return res.json(await callAgentSettings(req,'skills',true,assertCurrent));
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
      const { employeeId, appId, memoryId } = req.params;
      const { content } = req.body;

      if (!content || typeof content !== 'string') {
        return res.status(400).json({ error: 'content must be a non-empty string' });
      }

      const updated = await updateAppMemory(
        employeeId,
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
      const { employeeId, appId, memoryId } = req.params;
      const deleted = await deleteAppMemory(employeeId, decodeURIComponent(appId), memoryId);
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
      const { employeeId, memoryId } = req.params;
      const { urlKey, content } = req.body;

      if (!urlKey || typeof urlKey !== 'string') {
        return res.status(400).json({ error: 'urlKey must be a non-empty string' });
      }
      if (!content || typeof content !== 'string') {
        return res.status(400).json({ error: 'content must be a non-empty string' });
      }

      const updated = await updateWebsiteMemory(employeeId, urlKey, memoryId, content.trim());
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
      const { employeeId, memoryId } = req.params;
      const { urlKey } = req.body;

      if (!urlKey || typeof urlKey !== 'string') {
        return res.status(400).json({ error: 'urlKey must be a non-empty string' });
      }

      const deleted = await deleteWebsiteMemory(employeeId, urlKey, memoryId);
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
    { path: '/:employeeId/tools/execute', method: 'POST', handler: executeToolHandler },

  ];

  // Consolidated remote authentication validates these routing selectors. They
  // locate the authorized device; they never supply settings or grant access.
  const hasUnknownSettingsQuery = (req: Request, extra: string[] = []) =>
    Object.keys(req.query).some(key => !['deviceId', 'employeeId',...extra].includes(key));

  const settingsWriteScope = (req: Request) => {
    const scope = customerGuestConsoleReceipt(req) ?? (req as RemoteAccessRequest).authorizedAgentSettingsScope ??
      (req as RemoteAccessRequest).authorizedDeviceSettingsScope;
    const sourceOperator = () => isAuthenticatedLocalSdkRequest(req) &&
      isSourceDevelopmentSdkOperator(req, storageManager.userDataPath);
    if (scope ? scope.employeeId !== req.params.employeeId : !sourceOperator()) return null;
    return async () => {
      if (scope) await scope.assertCurrent();
      else if (!sourceOperator()) throw new Error('Original development operator required');
    };
  };

  const callAgentSettings = (req: Request,section:string,write:boolean,assertCurrent:()=>Promise<unknown>) => {
    const body=req.body ?? {};
    const values=section==='name'?{name:body.name,...(body.voiceGender===undefined?{}:{voice_gender:body.voiceGender})}:section==='prompt'?{system_prompt:body.systemPrompt}:
      section==='approvals'?{enable_autopilot_by_default:body.enableAutopilotByDefault,risk_instructions:body.riskInstructions}:
      section==='skills'?{text:body.text}:section==='memories'?{name:body.name,text:body.text,expected_text:body.expectedText}:
      {skill_id:req.params.skillId,name:body.name,description:body.description,content:body.content,actions:body.actions};
    return agentSettings(storageManager,{action:write?'update_agent_settings':'get_agent_settings',employee_id:req.params.employeeId,section,...(write?values:{})},assertCurrent);
  };

  const deviceSettings = createAgentDeviceSettingsHandlers(() => storageManager);
  const syncedFolders = createAgentFolderSyncHandlers(storageManager, settingsWriteScope);
  const passwords = createAgentPasswordSettingsHandlers(storageManager);
  const metadataRoutes: RouteDefinition[] = [
    { path: '/:employeeId/passwords', method: 'GET', handler: passwords.list },
    { path: '/:employeeId/passwords', method: 'POST', handler: passwords.action },
    { path: '/:employeeId/folder-sync', method: 'GET', handler: syncedFolders.get },
    { path: '/:employeeId/folder-sync', method: 'PUT', handler: syncedFolders.configure },
    { path: '/:employeeId/folder-sync/run', method: 'POST', handler: syncedFolders.run },
    { path: '/:employeeId/folder-sync/exchange', method: 'POST', handler: syncedFolders.exchange },
    { path: '/:employeeId/devices', method: 'GET', handler: deviceSettings.get },
    { path: '/:employeeId/devices', method: 'POST', handler: deviceSettings.attach },
    { path: '/', method: 'GET', handler: listAgentMetadataHandler },
    { path: '/:employeeId', method: 'GET', handler: getAgentMetadataHandler },
    { path: '/:employeeId/codex-memories', method: 'GET', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req) || req.body && Object.keys(req.body).length) return res.status(400).json({ error: 'Unknown memory input' });
      try {
        await customerGuestConsoleReceipt(req)?.assertCurrent();
        const agent = await employeeManagementService.getAgent(req.params.employeeId, { skipProviderHydration: true });
        if (!agent) return res.status(404).json({ error: 'Agent unavailable' });
        const settings = agent.providerSettings;
        if (settings?.chatProvider && settings.chatProvider !== 'codex') return res.json({ status: 'unsupported', documents: [] });
        const view = await readAgentCodexMemories(storageManager, req.params.employeeId);
        await customerGuestConsoleReceipt(req)?.assertCurrent();
        res.setHeader('cache-control', 'no-store');
        return res.json(view);
      } catch { return res.status(503).json({ error: 'Codex memories unavailable' }); }
    } },
    { path: '/:employeeId/name', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid agent name' });
      try { validateModelOperation('updateAgentName', req.body); }
      catch { return res.status(400).json({ error: 'Invalid agent name' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        const result = await callAgentSettings(req,'name',true,assertCurrent);
        res.setHeader('cache-control','no-store');
        return res.json(result);
      } catch { return res.status(503).json({ error: 'Couldn’t save agent name' }); }
    } },
    { path: '/:employeeId/codex-memories', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid memory input' });
      try { validateModelOperation('updateAgentCodexMemory', req.body); }
      catch { return res.status(400).json({ error: 'Invalid memory input' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        const result = await callAgentSettings(req,'memories',true,assertCurrent);
        res.setHeader('cache-control','no-store');
        return res.json(result);
      } catch { return res.status(409).json({ error: 'Memory could not be saved. Refresh before retrying.' }); }
    } },
    { path: '/:employeeId/skills/:skillId', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid skill input' });
      try { validateModelOperation('updateAgentSkill', req.body); }
      catch { return res.status(400).json({ error: 'Invalid skill input' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        const result = await callAgentSettings(req,'skill',true,assertCurrent);
        res.setHeader('cache-control','no-store');
        return res.json(result);
      } catch { return res.status(503).json({ error: 'Couldn’t save skill' }); }
    } },
    { path: '/:employeeId/system-prompt', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid system prompt' });
      try { validateModelOperation('updateAgentSystemPrompt', req.body); }
      catch { return res.status(400).json({ error: 'Invalid system prompt' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        const result = await callAgentSettings(req,'prompt',true,assertCurrent);
        res.setHeader('cache-control','no-store');
        return res.json(result);
      } catch { return res.status(503).json({ error: 'Couldn’t save system prompt' }); }
    } },
    { path: '/:employeeId/approval-settings', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid approval settings' });
      try { validateModelOperation('updateAgentApprovalSettings', req.body); }
      catch { return res.status(400).json({ error: 'Invalid approval settings' }); }
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        const result = await callAgentSettings(req,'approvals',true,assertCurrent);
        res.setHeader('cache-control','no-store');
        return res.json(result);
      } catch { return res.status(503).json({ error: 'Approval settings unavailable' }); }
    } },
    { path: '/:employeeId/model-catalog', method: 'GET', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req,['useModelProxy','connectionId']) || (req.body && Object.keys(req.body).length) ||
          (req.query.useModelProxy !== undefined && !['true','false'].includes(String(req.query.useModelProxy))) ||
          req.query.connectionId !== undefined && (typeof req.query.connectionId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(req.query.connectionId)))
        return res.status(400).json({error:'Unknown model catalog input'});
      try {
        await settingsWriteScope(req)?.();
        const result = await readAgentModelCatalog(storageManager,req.params.employeeId,{
          useModelProxy:req.query.useModelProxy === undefined ? undefined : req.query.useModelProxy === 'true',
          connectionId:typeof req.query.connectionId === 'string' ? req.query.connectionId : undefined,
        },async()=>{await settingsWriteScope(req)?.();});
        res.setHeader('cache-control','no-store');
        return res.json(result);
      } catch {return res.status(503).json({error:'Connected account model catalog unavailable'});}
    } },
    { path: '/:employeeId/model-catalog', method: 'PUT', handler: async (req, res) => {
      if (hasUnknownSettingsQuery(req)) return res.status(400).json({ error: 'Invalid model selection' });
      try { validateModelOperation('updateAgentModelSelection', req.body); }
      catch { return res.status(400).json({ error: 'Invalid model selection' }); }
      const nativeScope = customerGuestConsoleReceipt(req);
      const assertCurrent = settingsWriteScope(req);
      if (!assertCurrent) return res.status(403).json({ error: 'Original agent owner required' });
      try {
        await assertCurrent();
        const result = await saveAgentModelSelection(storageManager,req.params.employeeId,req.body,assertCurrent,Boolean(nativeScope));
        res.setHeader('cache-control','no-store');
        return res.json(result);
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
    { path: '/:employeeId/memories', method: 'GET', handler: getAgentMemoriesHandler },
    { path: '/:employeeId/skills', method: 'GET', handler: getAgentSkillsHandler },
    { path: '/:employeeId/skills', method: 'PUT', handler: updateAgentSkillsHandler },
    // Overall memory endpoints
    { path: '/:employeeId/memories/overall', method: 'PUT', handler: settingsInput('updateAgentOverallMemory', updateOverallMemoriesHandler) },
    { path: '/:employeeId/memories/overall', method: 'DELETE', handler: deleteOverallMemoriesHandler },
    // App memory endpoints
    {
      path: '/:employeeId/memories/apps/:appId/:memoryId',
      method: 'PUT',
      handler: settingsInput('updateAgentAppMemory', updateAppMemoryHandler),
    },
    {
      path: '/:employeeId/memories/apps/:appId/:memoryId',
      method: 'DELETE',
      handler: deleteAppMemoryHandler,
    },
    // Website memory endpoints
    {
      path: '/:employeeId/memories/websites/:memoryId',
      method: 'PUT',
      handler: settingsInput('updateAgentWebsiteMemory', updateWebsiteMemoryHandler),
    },
    {
      path: '/:employeeId/memories/websites/:memoryId',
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
