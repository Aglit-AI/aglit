import { omitRetiredWorkspaceSelectors } from './workspace-scope';
/**
 * Unified Agent Tool - Consolidated agent management operations
 * Combines: create_or_update_agent, get_agent, list_agents, test_agent
 *
 * Actions:
 * - create: Create a new agent
 * - update: Update an existing agent
 * - delete: Delete an agent
 * - clone: Clone an agent
 * - import: Import from an explicit archive URL
 * - get: Get a single agent by ID
 * - list: List all agents
 * - test: Test an agent configuration
 */

import {
  AgentConfig,
  CallToolResult,
  P1AgentInput,
  Provider,
  TOOL_IDS,
  examplePhrasesToStrings,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { container } from 'tsyringe';
import { buildSystemPromptWithAssets } from '../../../../agent/agent-system-prompt-service';
import {
  AgentMemoriesData,
  MEMORY_BYTE_LIMIT,
  clearAgentMemories,
  readAgentMemories,
  readAgentMemoriesWithMetadata,
  writeAgentMemories,
} from '../../../../agent/agent-memory-storage';
import {
  AgentSkillsData,
  SKILLS_BYTE_LIMIT,
  clearAgentSkills,
  readAgentSkillsWithMetadata,
  writeAgentSkills,
} from '../../../../agent/agent-skills-storage';
import {
  SuggestedPhrasesData,
  readSuggestedPhrases,
  clearSuggestedPhrases,
} from '../../../../agent/agent-suggested-phrases-storage';
import { AgentSyncService } from '../../../../default/agent-sync-service';
import { RemoteAccessMapping, RemoteAccessService } from '../../../../remote/remote-access-service';
import { ApiKeyService } from '../../../../auth/api-key-service';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { fetchTeamEnergySummary } from '../../../../provider/team-energy-service';
import { getAgentSkillsOverview } from '../../../../skills/skills-service';
import { getManagedResourcesSnapshot } from '../../../../workspace/workspace-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import { getAgentWorkspaceId, resolveWorkspaceScope } from './workspace-scope';

type AgentAction = Exclude<
  P1AgentInput['action'],
  'update_scenario' | 'delete_scenario' | 'preview'
>;

type FlattenGeneratedInput<T> = {
  [K in T extends unknown ? keyof T : never]?: T extends { [P in K]?: infer V } ? V : never;
};

type AgentToolRuntimeArgs = {
  // Server-derived scope; never accepted as a tool input.
  workspaceId?: string;
  _defaultWorkspaceId?: string;
  agentConfig?: AgentConfig;
  updates?: Partial<AgentConfig>;
  skillsText?: string;
  includeTeamEnergy?: boolean;
  // Backward-compatible aliases accepted by runtime.
  name?: string;
  expiresIn?: string;
  scopes?: string[];
  prompts?: string[] | Array<{ text: string }>;
};

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

type AgentToolInput = FlattenGeneratedInput<Extract<P1AgentInput, { action: AgentAction }>> &
  AgentToolRuntimeArgs;

type AgentConfigFields = Partial<AgentConfig> & Record<string, unknown>;

interface ParsedEvent {
  type: string;
  prompt?: string;
  success?: boolean;
  data?: Record<string, unknown> | null;
}

const HIDDEN_TEST_AGENT_ID = 'system-test-agent';

/**
 * Deep merge utility that:
 * - Merges objects recursively
 * - Uses null to explicitly remove/unset fields
 * - Overrides only the deepest level (leaf values)
 * - Arrays are replaced, not merged
 */
function deepMergeWithNull<T extends Record<string, unknown>>(
  base: T,
  updates: Record<string, unknown>
): T {
  const result = { ...base };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      delete (result as any)[key];
    } else if (
      value !== undefined &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value !== null &&
      typeof (result as any)[key] === 'object' &&
      !Array.isArray((result as any)[key]) &&
      (result as any)[key] !== null
    ) {
      (result as any)[key] = deepMergeWithNull(
        (result as any)[key] as Record<string, unknown>,
        value as Record<string, unknown>
      );
    } else if (value !== undefined) {
      (result as any)[key] = value;
    }
  }

  return result;
}

const parseOptionalNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const getScopedWorkspaceId = (args: AgentToolInput): string | undefined =>
  parseOptionalNonEmptyString(args.workspaceId);

const getDefaultWorkspaceId = (args: AgentToolInput): string | undefined =>
  parseOptionalNonEmptyString(args._defaultWorkspaceId);

export class AgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_agent';
  }

  get name(): string {
    return 'p1_agent';
  }

  get displayName(): string {
    return 'Agent';
  }

  get description(): string {
    return 'Unified agent management tool. Actions: create, update, delete, clone, import, get, list, test, list_versions, get_version, compare_versions, create_api_key, get_memories, view_other_agent_memories.';
  }

  get shortDescription(): string {
    return 'Manage agents (CRUD, import, test, versions, API keys)';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  async execute(
    rawArgs: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    rawArgs = omitRetiredWorkspaceSelectors(rawArgs);
    const initialArgs = rawArgs as AgentToolInput;
    const storageManager = container.resolve(FileStorageManager);
    const workspaceScope = await resolveWorkspaceScope(storageManager, rawArgs, context);
    const args = {
      ...initialArgs,
      ...(workspaceScope.workspaceId ? { workspaceId: workspaceScope.workspaceId } : {}),
      ...(workspaceScope.defaultWorkspaceId
        ? { _defaultWorkspaceId: workspaceScope.defaultWorkspaceId }
        : {}),
    } as AgentToolInput;
    const { action } = args;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: create, update, delete, clone, import, get, list, test, list_versions, get_version, compare_versions, create_api_key, get_memories, view_other_agent_memories, update_memories, clear_memories, get_skills, update_skills, clear_skills'
      );
    }

    // Role-scoped learning grants self-maintenance, not control of another agent's recipes.
    if (action === 'update_skills' && context?.agentId && args.agentId !== context.agentId) {
      return this.createErrorResult('Agents may update only their own saved skills.');
    }

    try {
      this.ensureAgentManagementService();

      // Exhaustive switch ensures all actions are handled
      switch (action) {
        case 'create':
          return await this.createAgent(args);
        case 'update':
          return await this.updateAgent(args);
        case 'delete':
          return await this.deleteAgent(args);
        case 'clone':
          return await this.cloneAgent(args);
        case 'import':
          return await this.importAgent(args);
        case 'get':
          return await this.getAgent(args, storageManager);
        case 'list':
          return await this.listAgents(args);
        case 'test':
          return await this.testAgent(args, context);
        case 'publish':
        case 'unpublish':
          return this.createErrorResult(
            'Agent archive store publishing has been sunset. Use public chat publishing for remote chat access.'
          );
        // Version actions (consolidated from p1_system_agent_version)
        case 'list_versions':
          return await this.listVersions(args);
        case 'get_version':
          return await this.getVersion(args);
        case 'compare_versions':
          return await this.compareVersions(args);
        // API key action (consolidated from p1_system_create_api_key)
        case 'create_api_key':
          return await this.createApiKey(args, context);
        case 'list_api_keys':
          return await this.listApiKeys(args);
        case 'delete_api_key':
          return await this.deleteApiKey(args);
        case 'get_memories':
          return await this.getMemories(args, 'get_memories');
        case 'view_other_agent_memories':
          return await this.getMemories(args, 'view_other_agent_memories');
        case 'update_memories':
          return await this.updateMemories(args);
        case 'clear_memories':
          return await this.clearMemories(args);
        case 'get_skills':
          return await this.getSkills(args);
        case 'update_skills':
          return await this.updateSkills(args);
        case 'clear_skills':
          return await this.clearSkills(args);
        case 'get_suggested_phrases':
          return await this.getSuggestedPhrases(args);
        case 'clear_suggested_phrases':
          return await this.clearSuggestedPhrases(args);
        case 'status':
          return await this.getAgentStatus(args);
        case 'statuses':
          return await this.getAgentStatuses();
        case 'configure_chatgpt':
          return await this.configureChatGPT(args);
        // Prompt set & evaluation run actions
        default:
          // TypeScript will error here if any AgentAction is not handled
          return assertNever(action);
      }
    } catch (error) {
      return this.createErrorResult(
        `Failed to execute agent ${action}: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  private resolveAgentWorkspaceId(agent: AgentConfig, args: AgentToolInput): string | undefined {
    return getAgentWorkspaceId(agent, getDefaultWorkspaceId(args));
  }

  private isAgentAccessibleForWorkspace(agent: AgentConfig, args: AgentToolInput): boolean {
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    if (!scopedWorkspaceId) {
      return true;
    }
    return this.resolveAgentWorkspaceId(agent, args) === scopedWorkspaceId;
  }

  private async resolveAgentForRead(args: AgentToolInput): Promise<AgentConfig | null> {
    const agentId = parseOptionalNonEmptyString(args.agentId);
    if (!agentId) {
      return null;
    }

    const persistedAgent = await this.agentManagementService!.getAgent(agentId);
    if (persistedAgent && this.isAgentAccessibleForWorkspace(persistedAgent, args)) {
      return persistedAgent;
    }

    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const snapshot = await getManagedResourcesSnapshot(storageManager);
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const managedAgent = snapshot.agents.find(entry => {
      if (scopedWorkspaceId && entry.source.workspaceId !== scopedWorkspaceId) {
        return false;
      }
      const importSource = (entry.agent as unknown as Record<string, unknown>).importSource as
        | Record<string, unknown>
        | undefined;
      const managedSource = (entry.agent as unknown as Record<string, unknown>).managedSource as
        | Record<string, unknown>
        | undefined;
      return [
        entry.id,
        entry.agent.id,
        typeof importSource?.agentId === 'string' ? importSource.agentId : undefined,
        typeof importSource?.externalAgentId === 'string'
          ? importSource.externalAgentId
          : undefined,
        typeof managedSource?.resourceId === 'string' ? managedSource.resourceId : undefined,
      ].some(candidate => candidate === agentId);
    });

    return managedAgent?.agent ?? (await this.resolveBundledAgentForRead(args));
  }

  private async resolveBundledAgentForRead(args: AgentToolInput): Promise<AgentConfig | null> {
    const agentId = parseOptionalNonEmptyString(args.agentId);
    if (!agentId) {
      return null;
    }
    const bundledRoot = (process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT ?? '').trim();
    if (!bundledRoot) {
      return null;
    }

    const scopedWorkspaceId = getScopedWorkspaceId(args);
    try {
      const entries = await fs.readdir(bundledRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        const workspaceRoot = path.join(bundledRoot, entry.name);
        const metadataPath = path.join(workspaceRoot, 'metadata.json');
        const agentsPath = path.join(workspaceRoot, 'agents', 'user-agents.json');
        const [metadataRaw, agentsRaw] = await Promise.all([
          fs.readFile(metadataPath, 'utf8').catch(() => null),
          fs.readFile(agentsPath, 'utf8').catch(() => null),
        ]);
        if (!agentsRaw) {
          continue;
        }
        const metadata = metadataRaw ? (JSON.parse(metadataRaw) as Record<string, unknown>) : {};
        const workspaceId =
          typeof metadata.workspaceId === 'string' && metadata.workspaceId.trim().length > 0
            ? metadata.workspaceId.trim()
            : entry.name;
        const primaryAssistantAgentId =
          typeof metadata.primaryAssistantAgentId === 'string'
            ? metadata.primaryAssistantAgentId.trim()
            : '';
        if (
          scopedWorkspaceId &&
          workspaceId !== scopedWorkspaceId &&
          primaryAssistantAgentId !== agentId
        ) {
          continue;
        }
        const agents = JSON.parse(agentsRaw) as unknown;
        if (!Array.isArray(agents)) {
          continue;
        }
        const agent = agents.find(
          candidate =>
            candidate &&
            typeof candidate === 'object' &&
            (candidate as { id?: unknown }).id === agentId
        ) as AgentConfig | undefined;
        if (agent) {
          return agent;
        }
      }
    } catch (error) {
      console.warn('[AgentTool] Failed to resolve bundled managed agent:', {
        agentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return null;
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  private async createAgent(args: AgentToolInput): Promise<CallToolResult> {
    const configFields = this.extractConfigFields(args);
    const { name, systemPrompt, toolIds } = configFields;
    const scopedWorkspaceId = getScopedWorkspaceId(args);

    if (!name || !systemPrompt || !Array.isArray(toolIds)) {
      return this.createErrorResult(
        'For creating a new agent, name, systemPrompt, and toolIds are required. toolIds must be an array.'
      );
    }

    const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const agentConfig = {
      ...configFields,
      id: agentId,
      shortDescription: configFields.shortDescription || systemPrompt.substring(0, 100),
      ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
    };

    this.logExecution('Creating new agent', { agentId, name, toolCount: toolIds.length });
    const savedAgent = await this.agentManagementService!.createAgent(agentConfig);
    this.logExecution('Agent created successfully', { agentId: savedAgent.id });

    return this.createSuccessResult(
      { success: true, action: 'create', agentId: savedAgent.id, config: savedAgent },
      'system',
      `Agent created successfully:\n\nID: ${savedAgent.id}\nName: ${savedAgent.name}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────────────────────────

  private async updateAgent(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for update action');
    }

    const existingAgent = await this.agentManagementService!.getAgent(agentId);
    if (!existingAgent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }
    if (!this.isAgentAccessibleForWorkspace(existingAgent, args)) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    const updates = this.extractConfigFields(args);
    this.logExecution('Updating agent', { agentId, updateFields: Object.keys(updates) });

    // Validate tool IDs if provided
    if (updates.toolIds && Array.isArray(updates.toolIds)) {
      const invalidTools: string[] = [];
      for (const toolId of updates.toolIds) {
        const tool = await this.toolRegistry?.getTool(toolId as any);
        if (!tool) {
          invalidTools.push(toolId);
        }
      }
      if (invalidTools.length > 0) {
        return this.createErrorResult(`Invalid tool IDs: ${invalidTools.join(', ')}`);
      }
    }

    const changes: Array<{
      field: string;
      action: 'removed' | 'updated';
      from: unknown;
      to?: unknown;
    }> = [];
    for (const [key, newValue] of Object.entries(updates)) {
      const oldValue = (existingAgent as any)[key];
      if (newValue === null) {
        changes.push({ field: key, action: 'removed', from: oldValue });
      } else if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
        changes.push({ field: key, action: 'updated', from: oldValue, to: newValue });
      }
    }

    // Pass only the actual updates, not the merged config
    // The service handles merging and applies its own validation
    const updatedAgent = await this.agentManagementService!.updateAgent(agentId, updates);

    this.logExecution('Agent updated successfully', { agentId, changeCount: changes.length });

    return this.createSuccessResult(
      {
        success: true,
        action: 'update',
        agentId: updatedAgent.id,
        config: updatedAgent,
        changes,
      },
      'system',
      `Agent updated successfully:\n\nID: ${updatedAgent.id}\nChanges: ${changes.length} field(s) modified`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // DELETE
  // ─────────────────────────────────────────────────────────────

  private async deleteAgent(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for delete action');
    }

    this.logExecution('Deleting agent', { agentId });
    let cleanedUpRemoteAccess = false;

    const existingAgent = await this.agentManagementService!.getAgent(agentId);
    if (!existingAgent || !this.isAgentAccessibleForWorkspace(existingAgent, args)) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteMapping = await remoteAccessService.getRemoteAccessMapping(agentId);

      if (remoteMapping) {
        try {
          const unregistrationResult = await remoteAccessService.unregisterAgentDNS(
            agentId,
            remoteMapping.subdomainHash
          );
          if (!unregistrationResult.success) {
            console.warn(
              `⚠️ [AgentTool] Failed to unregister DNS record for ${agentId}:`,
              unregistrationResult.error
            );
          }
        } catch (dnsError) {
          console.warn(`⚠️ [AgentTool] DNS unregistration error for ${agentId}:`, dnsError);
        }

        await remoteAccessService.disableRemoteAccess(agentId, true);
        cleanedUpRemoteAccess = true;
      }
    } catch (remoteError) {
      console.warn(`⚠️ [AgentTool] Failed to clean up remote access for ${agentId}:`, remoteError);
    }

    const success = await this.agentManagementService!.deleteAgent(agentId);

    if (!success) {
      return this.createErrorResult(`Failed to delete agent: ${agentId}`);
    }

    this.logExecution('Agent deleted successfully', { agentId, cleanedUpRemoteAccess });

    return this.createSuccessResult(
      { success: true, action: 'delete', agentId, cleanedUpRemoteAccess },
      'system',
      `Agent deleted successfully: ${agentId}${cleanedUpRemoteAccess ? ' (remote access cleaned up)' : ''}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CLONE
  // ─────────────────────────────────────────────────────────────

  private async cloneAgent(args: AgentToolInput): Promise<CallToolResult> {
    const { cloneFrom } = args;
    if (!cloneFrom) {
      return this.createErrorResult('cloneFrom is required for clone action');
    }

    const sourceAgent = await this.agentManagementService!.getAgent(cloneFrom);
    if (!sourceAgent) {
      return this.createErrorResult(`Source agent not found: ${cloneFrom}`);
    }
    if (!this.isAgentAccessibleForWorkspace(sourceAgent, args)) {
      return this.createErrorResult(`Source agent not found: ${cloneFrom}`);
    }

    const overrides = this.extractConfigFields(args);
    this.logExecution('Cloning agent', {
      sourceAgentId: cloneFrom,
      sourceName: sourceAgent.name,
      hasOverrides: Object.keys(overrides).length > 0,
    });

    const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const clonedConfig = deepMergeWithNull(
      { ...sourceAgent },
      {
        ...overrides,
        ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
        id: agentId,
        name: overrides.name ?? `${sourceAgent.name} (Copy)`,
      }
    );

    if (Array.isArray(clonedConfig.categories)) {
      clonedConfig.categories = clonedConfig.categories.filter(
        (cat: string) => cat.toLowerCase() !== 'system'
      );
    }

    const savedAgent = await this.agentManagementService!.createAgent(clonedConfig);

    this.logExecution('Agent cloned successfully', {
      sourceAgentId: cloneFrom,
      newAgentId: savedAgent.id,
      newName: savedAgent.name,
    });

    return this.createSuccessResult(
      {
        success: true,
        action: 'clone',
        agentId: savedAgent.id,
        config: savedAgent,
        clonedFrom: cloneFrom,
      },
      'system',
      `Agent cloned successfully:\n\nNew ID: ${savedAgent.id}\nName: ${savedAgent.name}\nCloned from: ${sourceAgent.name} (${cloneFrom})`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // IMPORT
  // ─────────────────────────────────────────────────────────────

  private async importAgent(args: AgentToolInput): Promise<CallToolResult> {
    const { importUrl, importOwnerId, importAgentId } = args;

    if (!importUrl && (!importOwnerId || !importAgentId)) {
      return this.createErrorResult(
        'Either importUrl or both importOwnerId and importAgentId are required for import action'
      );
    }

    this.logExecution('Importing agent', {
      url: importUrl,
      ownerId: importOwnerId,
      agentId: importAgentId,
    });

    try {
      const agentSyncService = container.resolve<AgentSyncService>(AgentSyncService);
      const agents = await agentSyncService.downloadAgent({
        url: importUrl,
        ownerId: importOwnerId,
        agentId: importAgentId,
      });

      const agentSummaries = agents.map(agent => ({
        id: agent.id,
        name: agent.name,
        description: agent.description,
      }));

      const agentNames = agents.map(a => a.name || a.id).join(', ');
      this.logExecution('Agent(s) imported successfully', { count: agents.length, agentNames });

      return this.createSuccessResult(
        { success: true, action: 'import', agents: agentSummaries },
        'system',
        `Successfully imported ${agents.length} agent(s): ${agentNames}`
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to import agent. Please try again.';
      return this.createErrorResult(`Import failed: ${message}`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // GET
  // ─────────────────────────────────────────────────────────────

  private async getAgent(
    args: AgentToolInput,
    storageManager: FileStorageManager
  ): Promise<CallToolResult> {
    const { agentId } = args;

    if (!agentId) {
      return this.createErrorResult('agentId is required for get action');
    }

    // Don't log simple get operations - they're too frequent
    const agent = await this.resolveAgentForRead(args);

    const teamEnergy = args.includeTeamEnergy
      ? await fetchTeamEnergySummary(storageManager)
      : undefined;
    const result = {
      agent,
      found: !!agent,
      ...(args.includeTeamEnergy ? { teamEnergy: teamEnergy ?? null } : {}),
    };

    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`, {
        windowId: 'system',
        toolName: 'agent',
        result,
      });
    }
    return this.createSuccessResult(
      { ...result, success: true, action: 'get' },
      'system',
      `Agent details:\n\n${JSON.stringify(result, null, 2)}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // LIST
  // ─────────────────────────────────────────────────────────────

  private async listAgents(args: AgentToolInput): Promise<CallToolResult> {
    const { includeUserCreated = true } = args;

    // Don't log list operations - they're too frequent
    const agents = (await this.agentManagementService!.getAllAgents()) as AgentConfig[];
    const filteredAgents = agents.filter(agent => this.isAgentAccessibleForWorkspace(agent, args));
    const filteredResult = { agents: filteredAgents, total: filteredAgents.length };

    return this.createSuccessResult(
      filteredResult,
      'system',
      `Found ${filteredAgents.length} agents:\n\n${JSON.stringify(filteredResult, null, 2)}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // TEST
  // ─────────────────────────────────────────────────────────────

  private hiddenAgentCleanup?: () => void;

  private async testAgent(
    args: AgentToolInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.ensureToolsProviderService();

      const agentResolution = await this.resolveAgentPayload(args);
      if (agentResolution.isError) {
        return this.createErrorResult(agentResolution.error!);
      }

      const toolVerification = await this.verifyToolsAvailable(
        agentResolution.config.toolIds || []
      );
      if (toolVerification.missingTools.length > 0) {
        const missingList = toolVerification.missingTools.join(', ');
        return this.createErrorResult(
          `Cannot run agent test: ${toolVerification.missingTools.length} tool(s) not found: ${missingList}. ` +
            `Ensure all custom tools are properly created before testing the agent.`
        );
      }

      const { agent: hiddenAgent } = await this.ensureHiddenAgent(agentResolution.config);
      const promptsToRun = agentResolution.prompts.slice(0, agentResolution.maxPrompts);
      if (!promptsToRun.length) {
        return this.createErrorResult(
          'No prompts available to test. Provide prompts explicitly or add example phrases to the agent.'
        );
      }

      const events: ParsedEvent[] = [];
      const providedSessionId =
        typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
          ? args.sessionId.trim()
          : undefined;

      const sendMessageArgs: Record<string, unknown> = {
        action: 'send_message',
        message: promptsToRun[0],
        agentId: hiddenAgent.id,
      };

      if (agentResolution.provider) {
        sendMessageArgs.provider = agentResolution.provider;
      }

      if (providedSessionId) {
        sendMessageArgs.sessionId = providedSessionId;
      }

      const createChatResult = await this.toolsProviderService!.executeTool(
        TOOL_IDS.CHAT,
        sendMessageArgs,
        { id: 'test-agent:create', agentId: hiddenAgent.id }
      );

      const sessionId =
        (createChatResult as any)?._meta?.sessionId ||
        (createChatResult as any)?._meta?.result?.sessionId ||
        providedSessionId ||
        null;

      if (!sessionId) {
        return this.createErrorResult(
          `${TOOL_IDS.CHAT} did not return a session ID for the test run.`,
          createChatResult._meta as any
        );
      }

      events.push({
        type: 'send_message',
        prompt: promptsToRun[0],
        success: createChatResult.isError !== true,
        data: (createChatResult as any)?._meta || null,
      });

      if (createChatResult.isError) {
        return this.createErrorResult(
          `Failed to start test chat via ${TOOL_IDS.CHAT}.`,
          createChatResult._meta as any
        );
      }

      for (const prompt of promptsToRun.slice(1)) {
        const followUpResult = await this.toolsProviderService!.executeTool(
          TOOL_IDS.CHAT,
          {
            action: 'send_message',
            message: prompt,
            agentId: hiddenAgent.id,
            sessionId: sessionId || undefined,
            provider: agentResolution.provider || undefined,
          },
          {
            id: `test-agent:follow-up:${prompt.slice(0, 12)}`,
            agentId: hiddenAgent.id,
            sessionId: sessionId || undefined,
          }
        );

        events.push({
          type: 'send_message',
          prompt,
          success: followUpResult.isError !== true,
          data: (followUpResult as any)?._meta || null,
        });
      }

      const { provider, waitSeconds, config: sourceAgent, sourceAgentId } = agentResolution;
      const waitHint = Math.max(waitSeconds ?? 45, 10);
      const providerForResult: Provider =
        provider || (hiddenAgent.providerSettings?.chatProvider as Provider | undefined) || 'codex';

      const messageLines = [
        `Started agent test for "${sourceAgent.name || sourceAgent.id}" using hidden agent ${hiddenAgent.id}${hiddenAgent.version ? ` (v${hiddenAgent.version})` : ''}.`,
        `Session ID: ${sessionId}`,
        sourceAgentId ? `Source agent: ${sourceAgentId}` : undefined,
        `Prompts queued: ${promptsToRun.join('; ')}`,
        `Sleep for ~${waitHint} seconds, then call ${TOOL_IDS.CHAT} with action: "view" and this session ID to inspect the transcript and tool logs.`,
      ];

      const success = events.every(event => event.success !== false);
      const resultPayload = {
        success,
        agentId: hiddenAgent.id,
        agentVersion: hiddenAgent.version ?? null,
        sessionId,
        provider: providerForResult,
        promptsTested: promptsToRun,
        exitCode: success ? 0 : 1,
        duration: null,
        outputPreview: '',
        events,
      };

      this.emitStreamUpdate(context, 'agent_test:completed', resultPayload);

      return this.createSuccessResult(resultPayload, messageLines.filter(Boolean).join('\n'));
    } catch (error) {
      this.emitStreamUpdate(context, 'agent_test:error', {
        message: error instanceof Error ? error.message : String(error),
      });
      return this.createErrorResult(
        `Failed to test agent: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      await this.cleanupHiddenAgent().catch(err =>
        console.warn('[AgentTool] Failed to clean up hidden test agent:', err)
      );
    }
  }

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────

  private extractConfigFields(args: AgentToolInput): AgentConfigFields {
    const {
      action,
      agentId,
      cloneFrom,
      importUrl,
      importOwnerId,
      importAgentId,
      includeUserCreated,
      agentConfig,
      updates,
      prompts,
      sessionId,
      maxPrompts,
      waitSeconds,
      ...configFields
    } = args;

    const executionOnlyFields = new Set([
      'browserProfileId',
      'desktopAppProfileId',
    ]);

    // Filter out internal fields
    const filtered: AgentConfigFields = {};
    for (const [key, value] of Object.entries(configFields)) {
      if (!key.startsWith('x_aglit_ai_') && !executionOnlyFields.has(key)) {
        filtered[key] = value;
      }
    }
    return filtered;
  }

  private async resolveAgentPayload(args: AgentToolInput) {
    const {
      agentId,
      agentConfig,
      updates,
      prompts = [],
      maxPrompts = 1,
      waitSeconds,
      provider: explicitProvider,
    } = args;

    let resolvedConfig: AgentConfig | null = null;

    if (agentConfig) {
      resolvedConfig = { ...agentConfig };
      if (!resolvedConfig.id) {
        resolvedConfig.id = `test-${randomUUID()}`;
      }
    } else if (agentId) {
      const baseAgent = await this.agentManagementService!.getAgent(agentId);
      if (!baseAgent) {
        return { isError: true as const, error: `Agent not found: ${agentId}` };
      }
      if (!this.isAgentAccessibleForWorkspace(baseAgent, args)) {
        return { isError: true as const, error: `Agent not found: ${agentId}` };
      }

      resolvedConfig =
        updates && Object.keys(updates).length > 0
          ? this.applyAgentUpdates(baseAgent, updates)
          : baseAgent;
    }

    if (!resolvedConfig) {
      return {
        isError: true as const,
        error: 'Unable to resolve agent configuration for testing.',
      };
    }

    let memoryText: string | null = null;
    if (resolvedConfig.memoryEnabled !== false) {
      try {
        memoryText = await readAgentMemories(resolvedConfig.id);
      } catch (error) {
        console.warn(`⚠️ [AgentTool] Failed to load memories for ${resolvedConfig.id}:`, error);
      }
    }

    resolvedConfig = this.normalizeAgentConfig(resolvedConfig, memoryText);

    // Normalize prompts to string[] format for test action
    const promptInputs = Array.isArray(prompts) ? (prompts as unknown[]) : [];
    const normalizedPrompts =
      promptInputs.length > 0
        ? promptInputs
            .map((prompt: unknown) => {
              if (typeof prompt === 'string') {
                return prompt;
              }
              if (prompt && typeof prompt === 'object' && 'text' in prompt) {
                const text = (prompt as { text?: unknown }).text;
                return typeof text === 'string' ? text : undefined;
              }
              return undefined;
            })
            .filter((prompt: string | undefined): prompt is string => typeof prompt === 'string')
        : undefined;
    const collectedPrompts = this.collectPrompts(normalizedPrompts ?? [], resolvedConfig);
    if (collectedPrompts.length === 0) {
      return {
        isError: true as const,
        error:
          'No prompts available to run the agent test. ' +
          'Provide prompts explicitly or add example phrases to the agent.',
      };
    }

    return {
      isError: false as const,
      sourceAgentId: resolvedConfig.id,
      prompts: collectedPrompts,
      provider: this.resolveProvider(
        explicitProvider ||
          resolvedConfig.providerSettings?.chatProvider ||
          (resolvedConfig as any)?.provider ||
          undefined
      ),
      config: resolvedConfig,
      maxPrompts: Math.max(1, Math.min(maxPrompts || 1, collectedPrompts.length)),
      waitSeconds,
    };
  }

  private resolveProvider(provider?: string | null): 'codex' | 'claude' {
    return provider === 'claude' ? 'claude' : 'codex';
  }

  private normalizeAgentConfig(agentConfig: AgentConfig, memories?: string | null): AgentConfig {
    const cloned: AgentConfig = {
      ...agentConfig,
      id: agentConfig.id || `agent-${randomUUID()}`,
      name: agentConfig.name || agentConfig.id || `agent-${randomUUID()}`,
      systemPrompt:
        buildSystemPromptWithAssets(agentConfig, memories) || agentConfig.description || '',
      toolIds: Array.isArray(agentConfig.toolIds) ? agentConfig.toolIds.slice() : [],
      toolIdToAgentSpecificToolContext: agentConfig.toolIdToAgentSpecificToolContext || {},
      examplePhrases: agentConfig.examplePhrases || [],
    } as AgentConfig;

    if (!cloned.systemPrompt || cloned.systemPrompt.trim().length === 0) {
      throw new Error('Agent configuration must include a systemPrompt.');
    }

    return cloned;
  }

  private applyAgentUpdates(baseAgent: AgentConfig, updates: Partial<AgentConfig>): AgentConfig {
    const mergedContext = {
      ...(baseAgent.toolIdToAgentSpecificToolContext || {}),
    } as AgentConfig['toolIdToAgentSpecificToolContext'];

    if (updates.toolIdToAgentSpecificToolContext) {
      Object.entries(updates.toolIdToAgentSpecificToolContext).forEach(([toolId, ctx]) => {
        if (!mergedContext) return;
        mergedContext[toolId] = { ...(mergedContext?.[toolId] || {}), ...(ctx || {}) };
      });
    }

    return {
      ...baseAgent,
      ...updates,
      toolIdToAgentSpecificToolContext: mergedContext,
      toolIds: Array.isArray(updates.toolIds) ? updates.toolIds.slice() : baseAgent.toolIds || [],
      examplePhrases: updates.examplePhrases || baseAgent.examplePhrases,
    } as AgentConfig;
  }

  /** Collect explicit prompts and all configured examples, regardless of legacy tags. */
  private collectPrompts(explicit: string[], agent: AgentConfig): string[] {
    return Array.from(
      new Set(
        [
          ...explicit.filter(value => typeof value === 'string').map(value => value.trim()),
          ...examplePhrasesToStrings(normalizeExamplePhraseList(agent.examplePhrases)),
        ].filter(Boolean)
      )
    );
  }

  private async ensureHiddenAgent(
    source: AgentConfig
  ): Promise<{ agent: AgentConfig; cleanup: () => void }> {
    const baseName = source.name || source.id || 'Test Agent';
    const payload: AgentConfig = {
      ...source,
      id: HIDDEN_TEST_AGENT_ID,
      version: source.version ?? 1,
      createdAt: undefined as any,
      updatedAt: undefined as any,
      deletedAt: undefined,
      name: `${baseName} (hidden test)`,
      shortDescription: source.shortDescription ?? 'Hidden system test agent',
      description: source.description ?? source.systemPrompt,
      hidden: true,
      isDefault: false,
      toolIdToAgentSpecificToolContext: source.toolIdToAgentSpecificToolContext || {},
      toolIds: Array.isArray(source.toolIds) ? source.toolIds.slice() : [],
      providerSettings: source.providerSettings,
    };

    const registered = this.agentManagementService!.registerEphemeralAgent(payload, {
      ttlMs: 5 * 60_000,
    });
    this.hiddenAgentCleanup = () => {
      this.agentManagementService!.unregisterEphemeralAgent(HIDDEN_TEST_AGENT_ID);
    };

    return { agent: registered, cleanup: this.hiddenAgentCleanup };
  }

  private async cleanupHiddenAgent() {
    if (this.hiddenAgentCleanup) {
      await Promise.resolve(this.hiddenAgentCleanup());
      this.hiddenAgentCleanup = undefined;
    }
  }

  private async verifyToolsAvailable(
    toolIds: string[]
  ): Promise<{ missingTools: string[]; availableTools: string[] }> {
    const missingTools: string[] = [];
    const availableTools: string[] = [];

    if (!this.toolsProviderService || toolIds.length === 0) {
      return { missingTools, availableTools };
    }

    for (const toolId of toolIds) {
      try {
        const tool = await this.toolsProviderService.findTool(toolId);
        if (tool) {
          availableTools.push(toolId);
        } else {
          missingTools.push(toolId);
          console.warn(`[AgentTool] Tool not found: ${toolId}`);
        }
      } catch (error) {
        missingTools.push(toolId);
        console.warn(`[AgentTool] Error verifying tool ${toolId}:`, error);
      }
    }

    if (missingTools.length > 0) {
      console.warn(
        `[AgentTool] ${missingTools.length} of ${toolIds.length} tools are missing:`,
        missingTools
      );
    }

    return { missingTools, availableTools };
  }

  private emitStreamUpdate(context: ToolExecutionContext | undefined, type: string, data: any) {
    if (context?.streamUpdate) {
      try {
        context.streamUpdate(type, data);
      } catch (error) {
        console.warn('[AgentTool] Failed to emit stream update:', error);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // LIST VERSIONS (consolidated from p1_system_agent_version)
  // ─────────────────────────────────────────────────────────────

  private async listVersions(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for list_versions action');
    }

    try {
      const versionHistory = this.agentManagementService!.getAgentVersionHistory(agentId);

      if (!versionHistory) {
        return {
          content: [{ type: 'text', text: `No version history found for agent: ${agentId}` }],
          _meta: { agentId, versions: [], currentVersion: null },
        };
      }

      const result = {
        agentId,
        versions: versionHistory.versions || [],
        currentVersion: versionHistory.currentVersion,
      };

      const versionCount = result.versions.length;

      return {
        content: [
          {
            type: 'text',
            text: `Agent ${agentId} has ${versionCount} version(s). Current version: ${result.currentVersion ?? 'N/A'}`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to get version history';
      return this.createErrorResult(message);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // GET VERSION (consolidated from p1_system_agent_version)
  // ─────────────────────────────────────────────────────────────

  private async getVersion(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId, versionId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for get_version action');
    }
    if (versionId === undefined || versionId === null) {
      return this.createErrorResult('versionId is required for get_version action');
    }

    try {
      const agentVersion = this.agentManagementService!.getAgentVersion(agentId, versionId);

      if (!agentVersion) {
        return {
          content: [{ type: 'text', text: `Version ${versionId} not found for agent: ${agentId}` }],
          _meta: { agentId, version: versionId, found: false },
        };
      }

      const result = {
        agentId,
        version: versionId,
        agent: agentVersion,
        found: true,
      };

      return {
        content: [
          {
            type: 'text',
            text: `Retrieved version ${versionId} of agent ${agentId}: ${agentVersion.name || 'Unnamed'}`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to get agent version';
      return this.createErrorResult(message);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // COMPARE VERSIONS (consolidated from p1_system_agent_version)
  // ─────────────────────────────────────────────────────────────

  private async compareVersions(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId, fromVersion, toVersion } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for compare_versions action');
    }
    if (fromVersion === undefined || fromVersion === null) {
      return this.createErrorResult('fromVersion is required for compare_versions action');
    }
    if (toVersion === undefined || toVersion === null) {
      return this.createErrorResult('toVersion is required for compare_versions action');
    }

    try {
      const delta = this.agentManagementService!.compareAgentVersions(
        agentId,
        fromVersion,
        toVersion
      );

      if (!delta) {
        const result = {
          agentId,
          fromVersion,
          toVersion,
          delta: null,
        };

        return {
          content: [
            {
              type: 'text',
              text: `No differences found between version ${fromVersion} and ${toVersion} of agent ${agentId}, or one of the versions doesn't exist.`,
            },
          ],
          _meta: result,
        };
      }

      // Transform AgentVersionDelta to the expected output format
      const added: Record<string, unknown> = {};
      const removed: Record<string, unknown> = {};
      const changed: Record<string, unknown> = {};

      for (const change of delta.changes) {
        if (change.type === 'added') {
          added[change.field] = change.newValue;
        } else if (change.type === 'removed') {
          removed[change.field] = change.oldValue;
        } else if (change.type === 'modified') {
          changed[change.field] = { old: change.oldValue, new: change.newValue };
        }
      }

      const result = {
        agentId,
        fromVersion,
        toVersion,
        delta: {
          added: Object.keys(added).length > 0 ? added : undefined,
          removed: Object.keys(removed).length > 0 ? removed : undefined,
          changed: Object.keys(changed).length > 0 ? changed : undefined,
        },
      };

      const addedCount = Object.keys(added).length;
      const removedCount = Object.keys(removed).length;
      const changedCount = Object.keys(changed).length;

      return {
        content: [
          {
            type: 'text',
            text: `Comparison of agent ${agentId} from v${fromVersion} to v${toVersion}:\n- Added: ${addedCount} field(s)\n- Removed: ${removedCount} field(s)\n- Changed: ${changedCount} field(s)`,
          },
        ],
        _meta: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to compare agent versions';
      return this.createErrorResult(message);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE API KEY (consolidated from p1_system_create_api_key)
  // ─────────────────────────────────────────────────────────────

  private async createApiKey(
    args: AgentToolInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      return this.createErrorResult('agentId is required for create_api_key action');
    }

    const keyName =
      parseOptionalNonEmptyString(args.apiKeyName) ||
      parseOptionalNonEmptyString(args.name) ||
      `API Key ${new Date().toISOString().replace('T', ' ').replace('Z', '')}`;

    try {
      const apiKeyService = container.resolve<ApiKeyService>(ApiKeyService);
      const apiKey = await apiKeyService.createApiKey(agentId, keyName);

      return this.createSuccessResult(
        {
          success: true,
          apiKey: apiKey.key,
          keyId: apiKey.id,
          agentId,
          name: apiKey.name,
          createdAt: apiKey.createdAt,
        },
        'system',
        `API key created successfully for agent ${agentId}.\n\nKey ID: ${apiKey.id}\nName: ${apiKey.name}\n\nKey:\n${apiKey.key}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create API key: ${errorMessage}`);
    }
  }

  private async listApiKeys(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for list_api_keys action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      const apiKeyService = container.resolve<ApiKeyService>(ApiKeyService);
      const apiKeys = await apiKeyService.getApiKeys(agentId);
      const safeKeys = apiKeys.map(key => ({
        id: key.id,
        name: key.name,
        createdAt: key.createdAt,
        lastUsed: key.lastUsed,
        key: key.key,
      }));

      return this.createSuccessResult(
        {
          success: true,
          agentId,
          apiKeys: safeKeys,
        },
        'system',
        `Found ${safeKeys.length} API key(s) for agent ${agentId}.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list API keys: ${message}`);
    }
  }

  private async deleteApiKey(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId, apiKeyId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for delete_api_key action');
    }
    if (!apiKeyId) {
      return this.createErrorResult('apiKeyId is required for delete_api_key action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      const apiKeyService = container.resolve<ApiKeyService>(ApiKeyService);
      const deleted = await apiKeyService.deleteApiKey(agentId, apiKeyId);
      if (!deleted) {
        return this.createErrorResult(`API key not found: ${apiKeyId}`);
      }

      return this.createSuccessResult({
        success: true,
        agentId,
        apiKeyId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to delete API key: ${message}`);
    }
  }

  private formatMemoriesResponse(
    data: AgentMemoriesData | null,
    memoryEnabled: boolean,
    workspaceMemories: readonly { id: string; content: string }[] = []
  ): Record<string, unknown> {
    return {
      text: data?.text ?? '',
      entries: data?.entries ?? [],
      updatedAt: data?.updatedAt ?? undefined,
      sizeBytes: data?.sizeBytes ?? 0,
      byteLimit: MEMORY_BYTE_LIMIT,
      memoryEnabled,
      workspaceMemories,
    };
  }

  private formatSkillsResponse(data: AgentSkillsData | null): Record<string, unknown> {
    return {
      text: data?.text ?? '',
      updatedAt: data?.updatedAt ?? undefined,
      sizeBytes: data?.sizeBytes ?? 0,
      byteLimit: SKILLS_BYTE_LIMIT,
    };
  }

  private async getMemories(
    args: AgentToolInput,
    action: 'get_memories' | 'view_other_agent_memories'
  ): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult(`agentId is required for ${action} action`);
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      const data = await readAgentMemoriesWithMetadata(agentId);
      return this.createSuccessResult({
        success: true,
        action,
        agentId,
        memories: this.formatMemoriesResponse(
          data,
          agent.memoryEnabled !== false,
          agent.workspaceMemories
        ),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to load memories: ${message}`);
    }
  }

  private async updateMemories(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId, memoryText } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for update_memories action');
    }
    if (typeof memoryText !== 'string') {
      return this.createErrorResult('memoryText must be a string');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      await writeAgentMemories(agentId, memoryText);
      const data = await readAgentMemoriesWithMetadata(agentId);
      return this.createSuccessResult({
        success: true,
        agentId,
        memories: this.formatMemoriesResponse(
          data,
          agent.memoryEnabled !== false,
          agent.workspaceMemories
        ),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to update memories: ${message}`);
    }
  }

  private async clearMemories(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for clear_memories action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      await clearAgentMemories(agentId);
      return this.createSuccessResult({
        success: true,
        agentId,
        memories: this.formatMemoriesResponse(
          null,
          agent.memoryEnabled !== false,
          agent.workspaceMemories
        ),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to clear memories: ${message}`);
    }
  }

  private async getSkills(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for get_skills action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      const overview = await getAgentSkillsOverview({
        agentId,
        projectRoot: agent.startDirectory,
      });
      return this.createSuccessResult({
        success: true,
        agentId,
        skills: {
          ...this.formatSkillsResponse(overview.stored),
          globalSkills: overview.globalSkills,
          validationSkills: overview.validationSkills,
          projectRoot: overview.projectRoot,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to load skills: ${message}`);
    }
  }

  private async updateSkills(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId, skillsText } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for update_skills action');
    }
    if (typeof skillsText !== 'string') {
      return this.createErrorResult('skillsText must be a string');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      await writeAgentSkills(agentId, skillsText);
      const data = await readAgentSkillsWithMetadata(agentId);
      return this.createSuccessResult({
        success: true,
        agentId,
        skills: this.formatSkillsResponse(data),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to update skills: ${message}`);
    }
  }

  private async clearSkills(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for clear_skills action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      await clearAgentSkills(agentId);
      return this.createSuccessResult({
        success: true,
        agentId,
        skills: this.formatSkillsResponse(null),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to clear skills: ${message}`);
    }
  }

  private async getSuggestedPhrases(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for get_suggested_phrases action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      const data = await readSuggestedPhrases(agentId);
      return this.createSuccessResult({
        action: 'get_suggested_phrases',
        success: true,
        suggestedPhrases: data
          ? {
              examplePhrases: data.examplePhrases,
              introductionPhrase: data.introductionPhrase,
              updatedAt: data.updatedAt,
            }
          : null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to load suggested phrases: ${message}`);
    }
  }

  private async clearSuggestedPhrases(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for clear_suggested_phrases action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      await clearSuggestedPhrases(agentId);
      return this.createSuccessResult({
        action: 'clear_suggested_phrases',
        success: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to clear suggested phrases: ${message}`);
    }
  }

  private async getAgentStatus(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for status action');
    }

    const agent = await this.resolveAgentForRead(args);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`);
    }

    try {
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteAccessMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      const agentStatus = await remoteAccessService.ensureAgentStatus(agentId, {
        mapping: remoteAccessMapping,
      });

      const hasRemoteAccess =
        remoteAccessMapping?.enabled === true &&
        ((remoteAccessMapping.domain && remoteAccessMapping.domain.length > 0) ||
          (remoteAccessMapping.tunnelUrl && remoteAccessMapping.tunnelUrl.length > 0));

      const status = {
        remoteAccessEnabled: remoteAccessMapping?.enabled ?? false,
        isOnline: agentStatus?.isOnline ?? false,
        lastHeartbeat: agentStatus?.lastHeartbeat
          ? agentStatus.lastHeartbeat.toISOString()
          : undefined,
        remoteMcpEnabled: !!(hasRemoteAccess && (agent?.remoteMcpEnabled ?? false)),
        remotePublicChatEnabled: !!(hasRemoteAccess && (agent?.remotePublicChatEnabled ?? false)),
        remotePublicChatDomain: remoteAccessMapping?.domain || undefined,
        remotePublicChatUrl:
          remoteAccessMapping?.publicChatUrl || agent?.remotePublicChatUrl || undefined,
        tunnelStatus: remoteAccessMapping?.tunnelStatus || undefined,
        isActive: remoteAccessMapping?.isActive || false,
        tunnelUrl: remoteAccessMapping?.tunnelUrl || undefined,
      };

      return this.createSuccessResult({
        success: true,
        agentId,
        agentStatus: status,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get agent status: ${message}`);
    }
  }

  private async getAgentStatuses(): Promise<CallToolResult> {
    try {
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const agents = (await this.agentManagementService!.getAllAgents(true)) as AgentConfig[];

      let remoteMappings: RemoteAccessMapping[] = [];
      try {
        remoteMappings = await remoteAccessService.getAllRemoteAccessMappings();
      } catch (error) {
        console.warn('⚠️ [AgentTool] Failed to load remote access mappings:', error);
      }

      const mappingByAgentId = new Map(remoteMappings.map(mapping => [mapping.agentId, mapping]));
      const statusSeedPromises: Promise<unknown>[] = [];

      agents.forEach((agent: AgentConfig) => {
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

      const statuses: Record<string, unknown> = {};
      agents.forEach((agent: AgentConfig) => {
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
          remoteAccessEnabled: remoteMapping?.enabled ?? false,
          isOnline: agentStatus?.isOnline ?? false,
          lastHeartbeat: agentStatus?.lastHeartbeat
            ? agentStatus.lastHeartbeat.toISOString()
            : undefined,
          remoteMcpEnabled: hasRemoteAccess && (agent?.remoteMcpEnabled ?? false),
          remotePublicChatEnabled: hasRemoteAccess && (agent?.remotePublicChatEnabled ?? false),
          remotePublicChatDomain: remoteMapping?.domain || undefined,
          remotePublicChatUrl:
            remoteMapping?.publicChatUrl || agent?.remotePublicChatUrl || undefined,
          tunnelStatus: remoteMapping?.tunnelStatus || undefined,
          isActive: remoteMapping?.isActive || false,
          tunnelUrl: remoteMapping?.tunnelUrl || undefined,
        };
      });

      return this.createSuccessResult({
        success: true,
        agentStatuses: statuses,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list agent statuses: ${message}`);
    }
  }

  private async configureChatGPT(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;
    if (!agentId) {
      return this.createErrorResult('agentId is required for configure_chatgpt action');
    }

    try {
      const agent = await this.agentManagementService!.getAgent(agentId);
      if (!agent) {
        return this.createErrorResult(`Agent not found: ${agentId}`);
      }

      let memoryText: string | null = null;
      if (agent.memoryEnabled !== false) {
        try {
          memoryText = await readAgentMemories(agentId);
        } catch (error) {
          console.warn(`⚠️ [AgentTool] Failed to load memories for ${agentId}:`, error);
        }
      }

      const agentDescription =
        buildSystemPromptWithAssets(agent, memoryText) || 'A specialized AI agent';
      const agentName = agent.name || 'Custom Agent';

      const instructions = `You are "${agentName}", ${agentDescription}

Available Tools:
${(agent.toolIds ?? []).map((toolId: string, index: number) => `${index + 1}. ${toolId}`).join('\n')}

Instructions:
- Follow the agent's specific guidelines and context
- Use the available tools to accomplish tasks effectively
- Maintain the agent's personality and expertise focus
- Provide clear, actionable responses based on your capabilities

Agent Context:
${Object.entries(agent.toolIdToAgentSpecificToolContext || {})
  .map(([tool, context]) => `- ${tool}: ${(context as any)?.customDescription || 'Standard usage'}`)
  .join('\n')}`;

      const configuration = {
        type: 'custom_gpt_instructions',
        name: agentName,
        description: agentDescription,
        instructions,
        capabilities: agent.toolIds,
        setup_guide: [
          '1. Copy the instructions below',
          '2. Create a new Custom GPT in ChatGPT',
          '3. Paste the instructions in the "Instructions" field',
          '4. Configure any additional settings as needed',
          '5. Save your Custom GPT',
        ],
      };

      return this.createSuccessResult({
        success: true,
        agentId,
        configuration,
        instructions,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to configure ChatGPT: ${message}`);
    }
  }
}
