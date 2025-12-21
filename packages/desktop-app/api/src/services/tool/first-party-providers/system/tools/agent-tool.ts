/**
 * Unified Agent Tool - Consolidated agent management operations
 * Combines: create_or_update_agent, get_agent, list_agents, test_agent
 *
 * Actions:
 * - create: Create a new agent
 * - update: Update an existing agent
 * - delete: Delete an agent
 * - clone: Clone an agent
 * - import: Import from agent store
 * - get: Get a single agent by ID
 * - list: List all agents
 * - test: Test an agent configuration
 */

import { AgentConfig, AgentExamplePhrase, CallToolResult, Provider } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { container } from 'tsyringe';
import { buildSystemPromptWithAssets } from '../../../../agent/agent-system-prompt-service';
import { readAgentMemories } from '../../../../agent/agent-memory-storage';
import { AgentSyncService } from '../../../../default/agent-sync-service';
import { RemoteAccessService } from '../../../../remote/remote-access-service';
import { ApiKeyService } from '../../../../auth/api-key-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type AgentAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'clone'
  | 'import'
  | 'get'
  | 'list'
  | 'test'
  | 'publish'
  | 'unpublish'
  | 'list_versions'
  | 'get_version'
  | 'compare_versions'
  | 'create_api_key';

interface AgentToolInput {
  action: AgentAction;
  agentId?: string;
  cloneFrom?: string;
  importUrl?: string;
  importOwnerId?: string;
  importAgentId?: string;
  includeUserCreated?: boolean;
  // For test action
  agentConfig?: AgentConfig;
  updates?: Partial<AgentConfig>;
  prompts?: string[];
  sessionId?: string;
  maxPrompts?: number;
  waitSeconds?: number;
  // For unpublish action
  publicAgentId?: string;
  // For version actions
  versionId?: number;
  fromVersion?: number;
  toVersion?: number;
  // For create_api_key action
  name?: string;
  expiresIn?: string;
  scopes?: string[];
  // Agent config fields for create/update
  [key: string]: any;
}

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
function deepMergeWithNull<T extends Record<string, any>>(
  base: T,
  updates: Record<string, any>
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
      (result as any)[key] = deepMergeWithNull((result as any)[key], value);
    } else if (value !== undefined) {
      (result as any)[key] = value;
    }
  }

  return result;
}

export class AgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_agent';
  }

  get name(): string {
    return 'p1_system_agent';
  }

  get displayName(): string {
    return 'Agent';
  }

  get description(): string {
    return 'Unified agent management tool. Actions: create, update, delete, clone, import, get, list, test, publish, unpublish, list_versions, get_version, compare_versions, create_api_key.';
  }

  get shortDescription(): string {
    return 'Manage agents (CRUD, test, publish, versions, API keys)';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): string[] {
    return ['get', 'list', 'list_versions', 'get_version'];
  }

  async execute(
    rawArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const args = rawArgs as AgentToolInput;
    const { action } = args;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: create, update, delete, clone, import, get, list, test, publish, unpublish, list_versions, get_version, compare_versions, create_api_key'
      );
    }

    try {
      this.ensureAgentManagementService();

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
          return await this.getAgent(args);
        case 'list':
          return await this.listAgents(args);
        case 'test':
          return await this.testAgent(args, context);
        // Store actions (consolidated from p1_system_agent_store)
        case 'publish':
          return await this.publishAgent(args, context);
        case 'unpublish':
          return await this.unpublishAgent(args);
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
        default:
          return this.createErrorResult(
            `Invalid action: ${action}. Valid actions: create, update, delete, clone, import, get, list, test, publish, unpublish, list_versions, get_version, compare_versions, create_api_key`
          );
      }
    } catch (error) {
      return this.createErrorResult(
        `Failed to execute agent ${action}: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  private async createAgent(args: AgentToolInput): Promise<CallToolResult> {
    const configFields = this.extractConfigFields(args);
    const { name, systemPrompt, toolIds } = configFields;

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
    };

    this.logExecution('Creating new agent', { agentId, name, toolCount: toolIds.length });
    const savedAgent = await this.agentManagementService!.createAgent(agentConfig);
    this.logExecution('Agent created successfully', { agentId: savedAgent.id });

    return this.createSuccessResult(
      { success: true, operation: 'created', agentId: savedAgent.id, config: savedAgent },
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

    const changes: any[] = [];
    const mergedConfig = deepMergeWithNull({ ...existingAgent }, updates);

    for (const [key, newValue] of Object.entries(updates)) {
      const oldValue = (existingAgent as any)[key];
      if (newValue === null) {
        changes.push({ field: key, action: 'removed', from: oldValue });
      } else if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
        changes.push({ field: key, action: 'updated', from: oldValue, to: newValue });
      }
    }

    delete mergedConfig.id;
    const updatedAgent = await this.agentManagementService!.updateAgent(agentId, mergedConfig);

    this.logExecution('Agent updated successfully', { agentId, changeCount: changes.length });

    return this.createSuccessResult(
      {
        success: true,
        operation: 'updated',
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
      { success: true, operation: 'deleted', agentId, cleanedUpRemoteAccess },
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

    const overrides = this.extractConfigFields(args);
    this.logExecution('Cloning agent', {
      sourceAgentId: cloneFrom,
      sourceName: sourceAgent.name,
      hasOverrides: Object.keys(overrides).length > 0,
    });

    const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const clonedConfig = deepMergeWithNull(
      { ...sourceAgent },
      { ...overrides, id: agentId, name: overrides.name ?? `${sourceAgent.name} (Copy)` }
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
        operation: 'cloned',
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
        { success: true, operation: 'imported', agents: agentSummaries },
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

  private async getAgent(args: AgentToolInput): Promise<CallToolResult> {
    const { agentId } = args;

    if (!agentId) {
      return this.createErrorResult('agentId is required for get action');
    }

    this.logExecution('Getting agent', { agentId });
    const agent = await this.agentManagementService!.getAgent(agentId);

    const result = { agent, found: !!agent };

    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`, {
        windowId: 'system',
        toolName: 'agent',
        result,
      });
    }

    return this.createSuccessResult(
      result,
      'system',
      `Agent details:\n\n${JSON.stringify(result, null, 2)}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // LIST
  // ─────────────────────────────────────────────────────────────

  private async listAgents(args: AgentToolInput): Promise<CallToolResult> {
    const { includeUserCreated = true } = args;

    this.logExecution('Listing agents', { includeUserCreated });
    const agents = await this.agentManagementService!.getAllAgents();

    const result = { agents, total: agents.length };

    return this.createSuccessResult(
      result,
      'system',
      `Found ${agents.length} agents:\n\n${JSON.stringify(result, null, 2)}`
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

      const sendMessageArgs: Record<string, any> = {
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
        'p1_system_chat',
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
          'p1_system_chat did not return a session ID for the test run.',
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
          'Failed to start test chat via p1_system_chat.',
          createChatResult._meta as any
        );
      }

      for (const prompt of promptsToRun.slice(1)) {
        const followUpResult = await this.toolsProviderService!.executeTool(
          'p1_system_chat',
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
        `Sleep for ~${waitHint} seconds, then call p1_system_chat with action: "view" and this session ID to inspect the transcript and tool logs.`,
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

  private extractConfigFields(args: AgentToolInput): Record<string, any> {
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

    // Filter out internal fields
    const filtered: Record<string, any> = {};
    for (const [key, value] of Object.entries(configFields)) {
      if (!key.startsWith('x_aglit_ai_')) {
        filtered[key] = value;
      }
    }
    return filtered;
  }

  private async resolveAgentPayload(args: AgentToolInput) {
    const { agentId, agentConfig, updates, prompts = [], maxPrompts = 1, waitSeconds } = args;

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

    const collectedPrompts = this.collectPrompts(prompts, resolvedConfig);
    if (collectedPrompts.length === 0) {
      return { isError: true as const, error: 'No prompts available to run the agent test.' };
    }

    return {
      isError: false as const,
      sourceAgentId: resolvedConfig.id,
      prompts: collectedPrompts,
      provider: this.resolveProvider(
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

  private collectPrompts(explicit: string[], agent: AgentConfig): string[] {
    const promptSet = new Set<string>();

    explicit
      .filter(value => typeof value === 'string' && value.trim().length > 0)
      .forEach(prompt => promptSet.add(prompt.trim()));

    const examplePhrases = Array.isArray(agent.examplePhrases)
      ? (agent.examplePhrases as Array<AgentExamplePhrase | string | null | undefined>)
      : [];

    for (const phrase of examplePhrases) {
      if (!phrase) continue;
      if (typeof phrase === 'string') {
        const trimmed = phrase.trim();
        if (trimmed) promptSet.add(trimmed);
      } else if (typeof (phrase as AgentExamplePhrase).phrase === 'string') {
        const trimmed = (phrase as AgentExamplePhrase).phrase.trim();
        if (trimmed) promptSet.add(trimmed);
      }
    }

    return Array.from(promptSet);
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
  // PUBLISH (consolidated from p1_system_agent_store)
  // ─────────────────────────────────────────────────────────────

  private async publishAgent(
    args: AgentToolInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      return this.createErrorResult(
        'Agent ID is required. Provide agentId parameter or call from an agent context.'
      );
    }

    try {
      this.logExecution('Publishing local agent', { agentId });

      const agentSyncService = container.resolve<AgentSyncService>(AgentSyncService);
      const result = await agentSyncService.uploadAgent(agentId);

      return this.createSuccessResult(
        {
          agentId: result.localAgentId,
          publicAgentId: result.publicAgentId,
          shareUrl: result.shareUrl,
          pageUrl: result.pageUrl,
          status: 'published',
        },
        'system',
        `Agent published successfully!\n\nShare URL: ${result.shareUrl}\n\nOthers can use this URL to import the agent into their installation.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to publish local agent', { agentId, error: errorMessage });
      return this.createErrorResult(`Failed to publish local agent: ${errorMessage}`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // UNPUBLISH (consolidated from p1_system_agent_store)
  // ─────────────────────────────────────────────────────────────

  private async unpublishAgent(args: AgentToolInput): Promise<CallToolResult> {
    const { publicAgentId, agentId } = args;
    if (!publicAgentId) {
      return this.createErrorResult(
        'publicAgentId is required. This is the ID returned when the agent was published.'
      );
    }

    try {
      this.logExecution('Unpublishing local agent', { agentId, publicAgentId });

      const agentSyncService = container.resolve<AgentSyncService>(AgentSyncService);
      await agentSyncService.deletePublishedAgent(publicAgentId);

      return this.createSuccessResult(
        {
          agentId: agentId || publicAgentId,
          publicAgentId,
          status: 'unpublished',
        },
        'system',
        `Agent unpublished successfully. The share URL is no longer active.`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logExecution('Failed to unpublish local agent', {
        agentId,
        publicAgentId,
        error: errorMessage,
      });
      return this.createErrorResult(`Failed to unpublish local agent: ${errorMessage}`);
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

    const keyName = args.name || `API Key ${new Date().toISOString().split('T')[0]}`;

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
        `API key created successfully for agent ${agentId}.\n\nKey ID: ${apiKey.id}\nName: ${apiKey.name}\n\n⚠️ Save this key securely - it won't be shown again:\n${apiKey.key}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create API key: ${errorMessage}`);
    }
  }
}
