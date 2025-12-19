import { AgentConfig, AgentExamplePhrase, CallToolResult, Provider } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { buildSystemPromptWithAssets } from '../../../../agent/agent-system-prompt-service';
import { readAgentMemories } from '../../../../agent/agent-memory-storage';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type ProviderOption = 'codex' | 'claude';

interface ProposedAgentPayload {
  agentConfig?: AgentConfig;
  updates?: Partial<AgentConfig>;
  prompts?: string[];
  sessionId?: string;
  maxPrompts?: number;
  waitSeconds?: number;
}

interface TestAgentArgs extends ProposedAgentPayload {
  agentId?: string;
}

interface ParsedEvent {
  type: string;
  prompt?: string;
  success?: boolean;
  data?: Record<string, unknown> | null;
}

const HIDDEN_TEST_AGENT_ID = 'system-test-agent';

export class TestAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_test_agent';
  }

  get name(): string {
    return 'p1_system_test_agent';
  }

  get description(): string {
    return 'Test an agent configuration by cloning it into the hidden system test agent and dispatching prompts through the create_chat flow.';
  }

  get shortDescription(): string {
    return 'Run test session for an agent';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return false;
  }

  async execute(
    rawArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.ensureAgentManagementService();
      this.ensureToolsProviderService();

      const args = rawArgs as TestAgentArgs;

      const agentResolution = await this.resolveAgentPayload(args);
      if (agentResolution.isError) {
        return this.createErrorResult(agentResolution.error!);
      }

      const { agent: hiddenAgent } = await this.ensureHiddenAgent(agentResolution.config);
      const promptsToRun = agentResolution.prompts.slice(0, agentResolution.maxPrompts);
      if (!promptsToRun.length) {
        return this.createErrorResult(
          'No prompts available to test. Provide prompts explicitly or add example phrases to the agent.'
        );
      }

      const events: ParsedEvent[] = [];
      const createChatArgs: Record<string, any> = {
        initial_text: promptsToRun[0],
        agent_id: hiddenAgent.id,
      };

      if (agentResolution.provider) {
        createChatArgs.provider = agentResolution.provider;
      }

      const providedSessionId =
        typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
          ? args.sessionId.trim()
          : undefined;

      if (providedSessionId) {
        createChatArgs.session_id = providedSessionId;
      }

      const createChatResult = await this.toolsProviderService!.executeTool(
        'p1_system_create_chat',
        createChatArgs,
        { id: 'test-agent:create', agentId: hiddenAgent.id }
      );

      const sessionId =
        (createChatResult as any)?._meta?.sessionId ||
        (createChatResult as any)?._meta?.result?.sessionId ||
        providedSessionId ||
        null;

      if (!sessionId) {
        return this.createErrorResult(
          'create_chat did not return a session ID for the test run.',
          createChatResult._meta as any
        );
      }

      events.push({
        type: 'create_chat',
        prompt: promptsToRun[0],
        success: createChatResult.isError !== true,
        data: (createChatResult as any)?._meta || null,
      });

      if (createChatResult.isError) {
        return this.createErrorResult(
          'Failed to start test chat via p1_system_create_chat.',
          createChatResult._meta as any
        );
      }

      // Send any follow-up prompts using the existing chat session
      for (const prompt of promptsToRun.slice(1)) {
        const followUpResult = await this.toolsProviderService!.executeTool(
          'p1_system_send_follow_up_chat',
          {
            follow_up_text: prompt,
            agent_id: hiddenAgent.id,
            session_id: sessionId || undefined,
            provider: agentResolution.provider || undefined,
          },
          {
            id: `test-agent:follow-up:${prompt.slice(0, 12)}`,
            agentId: hiddenAgent.id,
            sessionId: sessionId || undefined,
          }
        );

        events.push({
          type: 'follow_up',
          prompt,
          success: followUpResult.isError !== true,
          data: (followUpResult as any)?._meta || null,
        });
      }

      const {
        provider,
        waitSeconds,
        config: sourceAgent,
        sourceAgentId,
      } = agentResolution;

      const waitHint = Math.max(waitSeconds ?? 45, 10);
      const providerForResult: Provider =
        provider ||
        (hiddenAgent.providerSettings?.chatProvider as Provider | undefined) ||
        'codex';

      const messageLines = [
        `Started agent test for "${sourceAgent.name || sourceAgent.id}" using hidden agent ${hiddenAgent.id}${hiddenAgent.version ? ` (v${hiddenAgent.version})` : ''}.`,
        `Session ID: ${sessionId}`,
        sourceAgentId ? `Source agent: ${sourceAgentId}` : undefined,
        `Prompts queued: ${promptsToRun.join('; ')}`,
        `Sleep for ~${waitHint} seconds, then call p1_system_view_chat with this session ID to inspect the transcript and tool logs.`,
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

      return this.createSuccessResult(
        resultPayload,
        messageLines.filter(Boolean).join('\n')
      );
    } catch (error) {
      this.emitStreamUpdate(context, 'agent_test:error', {
        message: error instanceof Error ? error.message : String(error),
      });
      return this.createErrorResult(
        `Failed to test agent: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      await this.cleanupHiddenAgent().catch(err =>
        console.warn('[TestAgentTool] Failed to clean up hidden test agent:', err)
      );
    }
  }

  private async resolveAgentPayload(args: TestAgentArgs) {
    const {
      agentId,
      agentConfig,
      updates,
      prompts = [],
      maxPrompts = 1,
      waitSeconds,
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
        console.warn(`⚠️ [TestAgentTool] Failed to load memories for ${resolvedConfig.id}:`, error);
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

  private resolveProvider(provider?: string | null): ProviderOption {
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
        if (!mergedContext) {
          return;
        }
        mergedContext[toolId] = {
          ...(mergedContext?.[toolId] || {}),
          ...(ctx || {}),
        };
      });
    }

    const merged: AgentConfig = {
      ...baseAgent,
      ...updates,
      toolIdToAgentSpecificToolContext: mergedContext,
      toolIds: Array.isArray(updates.toolIds) ? updates.toolIds.slice() : baseAgent.toolIds || [],
      examplePhrases: updates.examplePhrases || baseAgent.examplePhrases,
    } as AgentConfig;

    return merged;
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

  private hiddenAgentCleanup?: () => void;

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

  private emitStreamUpdate(context: ToolExecutionContext | undefined, type: string, data: any) {
    if (context?.streamUpdate) {
      try {
        context.streamUpdate(type, data);
      } catch (error) {
        console.warn('[TestAgentTool] Failed to emit stream update:', error);
      }
    }
  }
}
