import { AgentConfig, AgentExamplePhrase, CallToolResult } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { TextDecoder } from 'util';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type ProviderOption = 'codex' | 'claude';

interface ProposedAgentPayload {
  agentConfig?: AgentConfig;
  updates?: Partial<AgentConfig>;
  prompts?: string[];
  provider?: ProviderOption;
  sessionId?: string;
  maxPrompts?: number;
  waitSeconds?: number;
}

interface TestAgentArgs extends ProposedAgentPayload {
  agentId?: string;
}

interface ParsedEvent {
  type?: string;
  data?: string;
  success?: boolean;
  exitCode?: number;
  duration?: number;
  sessionId?: string;
  agentId?: string;
  [key: string]: any;
}

export class TestAgentTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_test_agent';
  }

  get name(): string {
    return '1p_agent_builder_test_agent';
  }

  get description(): string {
    return 'Test an agent configuration by running a one-shot session. Accepts an existing agent ID or a proposed agent payload and returns the recorded session details.';
  }

  get shortDescription(): string {
    return 'Run test session for an agent';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'Testing'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'Existing agent ID to test'
        },
        agentConfig: {
          type: 'object',
          description: 'Full agent configuration to test without persisting'
        },
        updates: {
          type: 'object',
          description: 'Partial updates to apply on top of the referenced agent before testing'
        },
        prompts: {
          type: 'array',
          description: 'Explicit list of prompts to test. Defaults to example phrases on the agent.',
          items: { type: 'string' }
        },
        provider: {
          type: 'string',
          enum: ['codex', 'claude'],
          description: 'Provider to run the test against (defaults to codex).'
        },
        sessionId: {
          type: 'string',
          description: 'Optional session ID to reuse. A new session is generated when omitted.'
        },
        maxPrompts: {
          type: 'number',
          minimum: 1,
          maximum: 5,
          description: 'Maximum number of prompts to execute (defaults to 1).'
        },
        waitSeconds: {
          type: 'number',
          minimum: 10,
          description: 'Suggest how long the LLM should sleep before checking results (defaults to 45 seconds).'
        }
      },
      anyOf: [
        { required: ['agentId'] },
        { required: ['agentConfig'] }
      ]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean' },
        agentId: { type: 'string' },
        sessionId: { type: 'string' },
        provider: { type: 'string' },
        promptsTested: { type: 'array', items: { type: 'string' } },
        exitCode: { type: 'number' },
        duration: { type: 'number' },
        outputPreview: { type: 'string' },
        events: { type: 'array', items: { type: 'object' } }
      },
      required: ['success', 'agentId', 'sessionId', 'provider', 'promptsTested']
    };
  }

  async execute(rawArgs: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const args = rawArgs as TestAgentArgs;

      this.ensureAgentManagementService();

      const agentResolution = await this.resolveAgentPayload(args);
      if (agentResolution.isError) {
        return this.createErrorResult(agentResolution.error!);
      }

      const {
        agentId,
        cleanupEphemeral,
        prompts,
        provider,
        waitSeconds,
        sessionId: requestedSessionId,
        agentName
      } = agentResolution;

      if (!prompts.length) {
        return this.createErrorResult('No prompts available to test. Provide prompts explicitly or add example phrases to the agent.');
      }

      const promptsToRun = prompts.slice(0, agentResolution.maxPrompts);
      const results: ParsedEvent[] = [];
      let sessionId: string | null = null;
      let exitCode: number | undefined;
      let duration: number | undefined;
      let outputPreview = '';

      try {
        for (const prompt of promptsToRun) {
          this.emitStreamUpdate(context, 'agent_test:start_prompt', {
            agentId,
            prompt
          });

          const run = await this.runOneShot(agentId, provider, prompt, requestedSessionId, context);
          results.push(...run.events);
          sessionId = run.sessionId || sessionId;
          exitCode = run.exitCode;
          duration = run.duration;
          outputPreview = run.outputPreview || outputPreview;

          if (!sessionId) {
            throw new Error('The test run completed but no session ID was returned.');
          }

          this.emitStreamUpdate(context, 'agent_test:prompt_complete', {
            agentId,
            prompt,
            exitCode: run.exitCode,
            duration: run.duration
          });
        }
      } finally {
        if (cleanupEphemeral) {
          this.agentManagementService?.unregisterEphemeralAgent(agentId);
        }
      }

      const success = exitCode === 0;
      const waitHint = Math.max(waitSeconds ?? 45, 10);

      const messageLines = [
        `Started agent test for "${agentName}" (${agentId}) using the ${provider} provider.`,
        `Session ID: ${sessionId}`,
        `Prompts tested: ${promptsToRun.join('; ')}`,
        success
          ? 'The CLI run finished successfully. Allow a short buffer for logs to flush before inspecting the session.'
          : 'The CLI run reported a non-zero exit code. Review the session logs for details.',
        `Please sleep for ~${waitHint} seconds before calling view_session to inspect the transcript and tool logs.`,
      ];

      const resultPayload = {
        success,
        agentId,
        sessionId,
        provider,
        promptsTested: promptsToRun,
        exitCode: exitCode ?? null,
        duration: duration ?? null,
        outputPreview,
        events: results
      };

      this.emitStreamUpdate(context, 'agent_test:completed', resultPayload);

      return this.createSuccessResult(
        resultPayload,
        messageLines.join('\n')
      );
    } catch (error) {
      this.emitStreamUpdate(context, 'agent_test:error', {
        message: error instanceof Error ? error.message : String(error)
      });
      return this.createErrorResult(`Failed to test agent: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async resolveAgentPayload(args: TestAgentArgs) {
    const {
      agentId,
      agentConfig,
      updates,
      prompts = [],
      provider = 'codex',
      sessionId,
      maxPrompts = 1,
      waitSeconds
    } = args;

    const resolvedProvider: ProviderOption = provider === 'claude' ? 'claude' : 'codex';
    let cleanupEphemeral = false;
    let resolvedAgentId = agentId;
    let resolvedConfig: AgentConfig | null = null;

    if (agentConfig) {
      resolvedConfig = this.normalizeAgentConfig(agentConfig);
      if (!resolvedConfig.id) {
        resolvedConfig.id = `test-${randomUUID()}`;
      }
      this.agentManagementService!.registerEphemeralAgent(resolvedConfig, { ttlMs: 10 * 60_000 });
      cleanupEphemeral = true;
      resolvedAgentId = resolvedConfig.id;
    } else if (agentId) {
      const baseAgent = await this.agentManagementService!.getAgent(agentId);
      if (!baseAgent) {
        return { isError: true as const, error: `Agent not found: ${agentId}` };
      }

      if (updates && Object.keys(updates).length > 0) {
        resolvedConfig = this.applyAgentUpdates(baseAgent, updates);
        this.agentManagementService!.registerEphemeralAgent(resolvedConfig, { ttlMs: 10 * 60_000 });
        cleanupEphemeral = true;
      } else {
        resolvedConfig = baseAgent;
      }
    }

    if (!resolvedConfig) {
      return { isError: true as const, error: 'Unable to resolve agent configuration for testing.' };
    }

    const collectedPrompts = this.collectPrompts(prompts, resolvedConfig);
    if (collectedPrompts.length === 0) {
      return { isError: true as const, error: 'No prompts available to run the agent test.' };
    }

    return {
      isError: false as const,
      agentId: resolvedConfig.id,
      cleanupEphemeral,
      prompts: collectedPrompts,
      provider: resolvedProvider,
      sessionId,
      agentName: resolvedConfig.name || resolvedConfig.id,
      maxPrompts: Math.max(1, Math.min(maxPrompts || 1, collectedPrompts.length)),
      waitSeconds
    };
  }

  private normalizeAgentConfig(agentConfig: AgentConfig): AgentConfig {
    const cloned: AgentConfig = {
      ...agentConfig,
      id: agentConfig.id,
      name: agentConfig.name || agentConfig.id || `agent-${randomUUID()}`,
      systemPrompt: agentConfig.systemPrompt || agentConfig.description || '',
      toolIds: Array.isArray(agentConfig.toolIds) ? agentConfig.toolIds.slice() : [],
      toolIdToAgentSpecificToolContext: agentConfig.toolIdToAgentSpecificToolContext || {},
      examplePhrases: agentConfig.examplePhrases || []
    } as AgentConfig;

    if (!cloned.systemPrompt || cloned.systemPrompt.trim().length === 0) {
      throw new Error('Agent configuration must include a systemPrompt.');
    }

    return cloned;
  }

  private applyAgentUpdates(baseAgent: AgentConfig, updates: Partial<AgentConfig>): AgentConfig {
    const mergedContext = {
      ...(baseAgent.toolIdToAgentSpecificToolContext || {})
    } as AgentConfig['toolIdToAgentSpecificToolContext'];

    if (updates.toolIdToAgentSpecificToolContext) {
      Object.entries(updates.toolIdToAgentSpecificToolContext).forEach(([toolId, ctx]) => {
        if (!mergedContext) {
          return;
        }
        mergedContext[toolId] = {
          ...(mergedContext?.[toolId] || {}),
          ...(ctx || {})
        };
      });
    }

    const merged: AgentConfig = {
      ...baseAgent,
      ...updates,
      toolIdToAgentSpecificToolContext: mergedContext,
      toolIds: Array.isArray(updates.toolIds) ? updates.toolIds.slice() : baseAgent.toolIds,
      examplePhrases: updates.examplePhrases || baseAgent.examplePhrases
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

  private async runOneShot(
    agentId: string,
    provider: ProviderOption,
    prompt: string,
    requestedSessionId: string | undefined,
    context?: ToolExecutionContext
  ): Promise<{
    sessionId: string | null;
    exitCode?: number;
    duration?: number;
    events: ParsedEvent[];
    outputPreview: string;
  }> {
    const port = process.env.SERVER_PORT || '49117';
    const url = `http://127.0.0.1:${port}/agents/${encodeURIComponent(agentId)}/execute-one-shot`;

    const streamId = `test-agent:${randomUUID()}`;
    const body = JSON.stringify({
      provider,
      query: prompt,
      sessionId: requestedSessionId,
      streamId
    });

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body
    });

    if (!response.ok || !response.body) {
      throw new Error(`Agent execution endpoint returned ${response.status} ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events: ParsedEvent[] = [];
    let sessionId: string | null = null;
    let exitCode: number | undefined;
    let duration: number | undefined;
    const outputChunks: string[] = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const segments = buffer.split('\n\n');
      buffer = segments.pop() ?? '';

      for (const segment of segments) {
        const line = segment.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;

        try {
          const event = JSON.parse(payload) as ParsedEvent;
          events.push(event);

          if (event.type === 'output' && typeof event.data === 'string') {
            outputChunks.push(event.data);
          }

          if (event.type === 'complete') {
            sessionId = event.sessionId || sessionId;
            exitCode = typeof event.exitCode === 'number' ? event.exitCode : exitCode;
            duration = typeof event.duration === 'number' ? event.duration : duration;
          }

          this.emitStreamUpdate(context, 'agent_test:event', {
            agentId,
            prompt,
            event
          });
        } catch (error) {
          console.warn('⚠️ [TestAgentTool] Failed to parse SSE event:', error);
        }
      }
    }

    const outputPreview = outputChunks.join('').trim().split('\n').slice(-10).join('\n');

    if (!sessionId) {
      throw new Error('Agent execution finished but did not return a session ID.');
    }

    return {
      sessionId,
      exitCode,
      duration,
      events,
      outputPreview
    };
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
