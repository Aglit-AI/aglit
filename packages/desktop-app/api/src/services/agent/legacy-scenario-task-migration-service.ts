import { randomUUID } from 'crypto';
import { delay, inject, singleton } from 'tsyringe';

import type { AgentScenario, CreateTaskRequest, Task, UpdateTaskRequest } from '@aglit-ai/types';

import { TaskService } from '../task/task-service';

type LegacyScenarioRecord = {
  id: string;
  name: string;
  description?: string;
  toolId?: string;
  createChatMessage?: string;
  variables?: Record<string, string>;
};

type LegacyScenarioTaskMetadata = {
  agentId: string;
  scenarioId: string;
  name: string;
  description?: string;
  toolId?: string;
  createChatMessage?: string;
  variables?: Record<string, string>;
};

type LegacyMigrationSource = 'legacy_task' | 'agent_config' | 'archive_manifest';

type LegacyScenarioMigrationMetadata = {
  source: LegacyMigrationSource;
  migratedAt: string;
  agentId: string;
  scenarioId: string;
  toolId?: string | null;
};

type ParsedLegacyTask = {
  task: Task;
  agentId: string;
  scenario: LegacyScenarioRecord;
  toolArguments: Record<string, unknown>;
  existingMetadata: Record<string, unknown>;
  existingNodeId?: string;
  existingLabel?: string;
  existingDescription?: string;
};

const SCENARIO_TASK_CATEGORY = 'scenario';
const SCENARIO_AGENT_CATEGORY_PREFIX = 'scenario-agent:';
const SCENARIO_TASK_METADATA_KEY = 'scenarioConfig';
const LEGACY_SCENARIO_MIGRATION_METADATA_KEY = 'legacyScenarioMigration';
const LAMBDA_TASK_METADATA_KEY = 'lambdaTask';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const LAMBDA_RUNTIME_TOOL_ID = 'p1_system';
const LAMBDA_RUNTIME_ACTION = 'execute_app_js';
const DEFAULT_AGENT_ID = 'root-agent';
const LAMBDA_TIMEOUT_MS = 30000;
const LEGACY_SCENARIO_REASON = 'Legacy scenario migration lambda task execution';

const DEFAULT_TASK_EXECUTION_METADATA = {
  openWindowedChat: true,
  autoApproveTools: false,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const normalizeStringRecord = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value)
    .map(([key, rawValue]) => [
      key.trim(),
      typeof rawValue === 'string' ? rawValue : String(rawValue),
    ])
    .filter(([key]) => key.length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const stripToolRuntimeFields = (value: Record<string, unknown>): Record<string, unknown> => {
  const cleaned = { ...value };
  delete cleaned['__userInitiated'];
  delete cleaned['x_aglit_ai_tool_reason'];
  return cleaned;
};

const indentCode = (code: string, spaces: number): string => {
  const pad = ' '.repeat(spaces);
  return code
    .split('\n')
    .map(line => `${pad}${line}`)
    .join('\n');
};

const toTaskExecutionMetadata = (
  value: unknown
): { openWindowedChat: boolean; autoApproveTools: boolean } => {
  if (!isRecord(value)) {
    return { ...DEFAULT_TASK_EXECUTION_METADATA };
  }
  return {
    openWindowedChat:
      typeof value.openWindowedChat === 'boolean'
        ? value.openWindowedChat
        : DEFAULT_TASK_EXECUTION_METADATA.openWindowedChat,
    autoApproveTools:
      typeof value.autoApproveTools === 'boolean'
        ? value.autoApproveTools
        : DEFAULT_TASK_EXECUTION_METADATA.autoApproveTools,
  };
};

@singleton()
export class LegacyScenarioTaskMigrationService {
  constructor(@inject(delay(() => TaskService)) private readonly taskService: TaskService) {}

  private normalizeScenario(
    input: AgentScenario | LegacyScenarioRecord
  ): LegacyScenarioRecord | null {
    if (!input || typeof input !== 'object') {
      return null;
    }
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!id || !name) {
      return null;
    }

    const description =
      typeof input.description === 'string' && input.description.trim().length > 0
        ? input.description.trim()
        : undefined;
    const inputRecord = input as LegacyScenarioRecord;
    const toolId =
      typeof inputRecord.toolId === 'string' && inputRecord.toolId.trim().length > 0
        ? inputRecord.toolId.trim()
        : undefined;
    const createChatMessage =
      typeof inputRecord.createChatMessage === 'string' &&
      inputRecord.createChatMessage.trim().length > 0
        ? inputRecord.createChatMessage.trim()
        : undefined;
    const variables = normalizeStringRecord(inputRecord.variables);

    return {
      id,
      name,
      ...(description ? { description } : {}),
      ...(toolId ? { toolId } : {}),
      ...(createChatMessage ? { createChatMessage } : {}),
      ...(variables ? { variables } : {}),
    };
  }

  private getScenarioAgentIdFromCategories(categories: string[] | undefined): string | null {
    const match = (categories ?? []).find(
      category =>
        typeof category === 'string' && category.startsWith(SCENARIO_AGENT_CATEGORY_PREFIX)
    );
    if (!match) {
      return null;
    }
    const agentId = match.slice(SCENARIO_AGENT_CATEGORY_PREFIX.length).trim();
    return agentId.length > 0 ? agentId : null;
  }

  private getScenarioIdFromTrigger(task: Task): string | null {
    const trigger = Array.isArray(task.trigger)
      ? task.trigger.find(entry => isRecord(entry) && entry.type === 'scenario')
      : null;
    if (!trigger || !isRecord(trigger)) {
      return null;
    }
    const triggerRecord = trigger as Record<string, unknown>;
    const scenarioId =
      typeof triggerRecord.scenarioId === 'string' ? triggerRecord.scenarioId.trim() : '';
    return scenarioId.length > 0 ? scenarioId : null;
  }

  private parseScenarioMetadata(task: Task): LegacyScenarioTaskMetadata | null {
    const metadata = isRecord(task.sequence?.tool?.config?.metadata)
      ? (task.sequence?.tool?.config?.metadata as Record<string, unknown>)
      : null;
    if (!metadata) {
      return null;
    }
    const raw = metadata[SCENARIO_TASK_METADATA_KEY];
    if (!isRecord(raw)) {
      return null;
    }

    const agentId = typeof raw.agentId === 'string' ? raw.agentId.trim() : '';
    const scenarioId = typeof raw.scenarioId === 'string' ? raw.scenarioId.trim() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!agentId || !scenarioId || !name) {
      return null;
    }

    const description =
      typeof raw.description === 'string' && raw.description.trim().length > 0
        ? raw.description.trim()
        : undefined;
    const toolId =
      typeof raw.toolId === 'string' && raw.toolId.trim().length > 0
        ? raw.toolId.trim()
        : undefined;
    const createChatMessage =
      typeof raw.createChatMessage === 'string' && raw.createChatMessage.trim().length > 0
        ? raw.createChatMessage.trim()
        : undefined;
    const variables = normalizeStringRecord(raw.variables);

    return {
      agentId,
      scenarioId,
      name,
      ...(description ? { description } : {}),
      ...(toolId ? { toolId } : {}),
      ...(createChatMessage ? { createChatMessage } : {}),
      ...(variables ? { variables } : {}),
    };
  }

  private parseMigrationMetadata(task: Task): LegacyScenarioMigrationMetadata | null {
    const metadata = isRecord(task.sequence?.tool?.config?.metadata)
      ? (task.sequence?.tool?.config?.metadata as Record<string, unknown>)
      : null;
    if (!metadata) {
      return null;
    }
    const raw = metadata[LEGACY_SCENARIO_MIGRATION_METADATA_KEY];
    if (!isRecord(raw)) {
      return null;
    }

    const agentId = typeof raw.agentId === 'string' ? raw.agentId.trim() : '';
    const scenarioId = typeof raw.scenarioId === 'string' ? raw.scenarioId.trim() : '';
    if (!agentId || !scenarioId) {
      return null;
    }
    const source =
      raw.source === 'legacy_task' ||
      raw.source === 'agent_config' ||
      raw.source === 'archive_manifest'
        ? raw.source
        : 'legacy_task';
    const migratedAt =
      typeof raw.migratedAt === 'string' && raw.migratedAt.trim().length > 0
        ? raw.migratedAt
        : new Date().toISOString();
    const toolId =
      typeof raw.toolId === 'string' && raw.toolId.trim().length > 0 ? raw.toolId.trim() : null;

    return {
      source,
      migratedAt,
      agentId,
      scenarioId,
      toolId,
    };
  }

  private extractLegacyTask(task: Task): ParsedLegacyTask | null {
    const scenarioMetadata = this.parseScenarioMetadata(task);
    const triggerScenarioId = this.getScenarioIdFromTrigger(task);
    if (!scenarioMetadata && !triggerScenarioId) {
      return null;
    }

    const scenarioId = scenarioMetadata?.scenarioId ?? triggerScenarioId;
    if (!scenarioId) {
      return null;
    }

    const node = task.sequence?.tool;
    const config = isRecord(node?.config) ? (node?.config as Record<string, unknown>) : {};
    const existingMetadata = isRecord(config.metadata)
      ? (config.metadata as Record<string, unknown>)
      : {};
    const rawArguments = isRecord(config.arguments)
      ? (config.arguments as Record<string, unknown>)
      : {};
    const nodeToolId =
      typeof config.toolId === 'string' && config.toolId.trim().length > 0
        ? config.toolId.trim()
        : '';
    const derivedVariables = scenarioMetadata?.variables ?? normalizeStringRecord(rawArguments.env);
    const toolId =
      scenarioMetadata?.toolId ??
      (nodeToolId && nodeToolId !== LAMBDA_RUNTIME_TOOL_ID ? nodeToolId : undefined);
    const agentId =
      scenarioMetadata?.agentId ??
      this.getScenarioAgentIdFromCategories(task.categories) ??
      DEFAULT_AGENT_ID;
    const toolArguments =
      toolId && nodeToolId === toolId
        ? stripToolRuntimeFields(rawArguments)
        : {
            ...(derivedVariables ? { ...derivedVariables } : {}),
            ...(derivedVariables ? { env: { ...derivedVariables } } : {}),
          };

    const normalizedScenario = this.normalizeScenario({
      id: scenarioId,
      name: scenarioMetadata?.name || task.name || scenarioId,
      description: scenarioMetadata?.description || task.description || undefined,
      toolId,
      createChatMessage: scenarioMetadata?.createChatMessage,
      variables: derivedVariables,
    });

    if (!normalizedScenario) {
      return null;
    }

    return {
      task,
      agentId,
      scenario: normalizedScenario,
      toolArguments,
      existingMetadata,
      existingNodeId: typeof node?.id === 'string' ? node.id : undefined,
      existingLabel: typeof node?.label === 'string' ? node.label : undefined,
      existingDescription: typeof node?.description === 'string' ? node.description : undefined,
    };
  }

  private buildInlineLambdaCode(
    agentId: string,
    scenario: LegacyScenarioRecord,
    toolArguments: Record<string, unknown>
  ): string {
    const serializedAgentId = JSON.stringify(agentId);
    const serializedScenarioId = JSON.stringify(scenario.id);
    const serializedToolId = JSON.stringify(scenario.toolId ?? '');
    const serializedToolArguments = JSON.stringify(stripToolRuntimeFields(toolArguments), null, 2);
    const serializedCreateChatMessage = JSON.stringify(scenario.createChatMessage ?? '');
    const serializedReason = JSON.stringify(LEGACY_SCENARIO_REASON);

    return `const targetAgentId = ${serializedAgentId};
const scenarioId = ${serializedScenarioId};
const toolId = ${serializedToolId};
const toolArgs = ${serializedToolArguments};
const createChatMessage = ${serializedCreateChatMessage};
const reason = ${serializedReason};

let toolResult = null;
if (toolId) {
  toolResult = await aglit.executeTool(
    toolId,
    {
      ...(toolArgs && typeof toolArgs === 'object' ? toolArgs : {}),
      __userInitiated: true,
      x_aglit_ai_tool_reason: reason,
    },
    { agentId: targetAgentId, reason }
  );
}

if (createChatMessage) {
  const followUpReason = reason + ': follow-up chat';
  await aglit.executeTool(
    'p1_chat',
    {
      action: 'send_message',
      agent_id: targetAgentId,
      message: createChatMessage,
      __userInitiated: true,
      x_aglit_ai_tool_reason: followUpReason,
    },
    { agentId: targetAgentId, reason: followUpReason }
  );
}

return {
  ok: true,
  migratedFrom: 'legacy-scenario',
  scenarioId,
  toolId: toolId || null,
  toolResult,
};`;
  }

  private buildLambdaRuntimeCode(inlineCode: string): string {
    const workflowContext = `(() => {
  try {
    return JSON.parse((typeof process !== 'undefined' && process?.env?.AGLIT_WORKFLOW_CONTEXT) || '{}');
  } catch {
    return {};
  }
})()`;

    return `const env = {};
const aglit = {
  executeTool: async (toolName, args = {}, meta = {}) => {
    if (!window?.electronAPI?.invoke) {
      throw new Error('Aglit desktop API bridge is unavailable.');
    }
    const agentId =
      typeof meta.agentId === 'string' && meta.agentId.trim().length > 0
        ? meta.agentId.trim()
        : 'root-agent';
    const workflowSessionId = (() => {
      try {
        const raw =
          (typeof process !== 'undefined' && process?.env?.AGLIT_WORKFLOW_CONTEXT) || '{}';
        const parsed = JSON.parse(raw);
        return typeof parsed?.sessionId === 'string' && parsed.sessionId.trim().length > 0
          ? parsed.sessionId.trim()
          : null;
      } catch {
        return null;
      }
    })();
    const sessionId =
      typeof meta.sessionId === 'string' && meta.sessionId.trim().length > 0
        ? meta.sessionId.trim()
        : workflowSessionId || 'hidden';
    const requestId =
      'lambda:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const request = {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name: toolName,
        arguments: {
          ...(args || {}),
          x_aglit_ai_tool_reason:
            (typeof meta.reason === 'string' && meta.reason) || 'Task lambda execution',
          __userInitiated: true,
        },
      },
      context: {
        sessionId,
        agentId,
        userHidden: true,
      },
      _meta: {
        sessionId,
        conversationSessionId: sessionId,
        stream: false,
        source: 'user',
        hiddenFromConversation: true,
      },
    };
    const response = await window.electronAPI.invoke('api', {
      method: 'POST',
      path: '/agents/' + agentId + '/tools/execute',
      body: request,
    });
    if (response?.error) {
      throw new Error(response.error.message || 'Tool execution failed');
    }
    const result = response?.result;
    return result?._meta?.result ?? result?._meta ?? result;
  },
};
const workflow = ${workflowContext};
return (async () => {
  const lambda = async ({ env, workflow, aglit }) => {
${indentCode(inlineCode, 4)}
  };
  return await lambda({ env, workflow, aglit });
})();
`;
  }

  private buildLambdaNode(input: {
    source: LegacyMigrationSource;
    agentId: string;
    scenario: LegacyScenarioRecord;
    toolArguments: Record<string, unknown>;
    existingNodeId?: string;
    existingLabel?: string;
    existingDescription?: string;
    existingMetadata?: Record<string, unknown>;
  }): CreateTaskRequest['sequence'] {
    const inlineCode = this.buildInlineLambdaCode(
      input.agentId,
      input.scenario,
      input.toolArguments
    );
    const metadataBase = { ...(input.existingMetadata ?? {}) };
    delete metadataBase[SCENARIO_TASK_METADATA_KEY];
    const taskExecution = toTaskExecutionMetadata(metadataBase[TASK_EXECUTION_METADATA_KEY]);

    const legacyMigrationMetadata: LegacyScenarioMigrationMetadata = {
      source: input.source,
      migratedAt: new Date().toISOString(),
      agentId: input.agentId,
      scenarioId: input.scenario.id,
      toolId: input.scenario.toolId ?? null,
    };

    const lambdaTaskMetadata = {
      mode: 'inline',
      inlineCode,
      entryPath: '',
      env: {},
    };

    return {
      tool: {
        id: input.existingNodeId ?? randomUUID(),
        type: 'call-tool',
        label: input.existingLabel ?? 'Run lambda',
        description: input.existingDescription ?? 'Execute migrated legacy scenario as lambda.',
        config: {
          toolId: LAMBDA_RUNTIME_TOOL_ID,
          agentId: input.agentId,
          arguments: {
            action: LAMBDA_RUNTIME_ACTION,
            code: this.buildLambdaRuntimeCode(inlineCode),
            timeout: LAMBDA_TIMEOUT_MS,
          },
          metadata: {
            ...metadataBase,
            [TASK_EXECUTION_METADATA_KEY]: taskExecution,
            [LAMBDA_TASK_METADATA_KEY]: lambdaTaskMetadata,
            [LEGACY_SCENARIO_MIGRATION_METADATA_KEY]: legacyMigrationMetadata,
          },
        },
      } as CreateTaskRequest['sequence']['tool'],
    };
  }

  private stripScenarioCategories(categories: string[] | undefined): string[] {
    return (categories ?? []).filter(
      category =>
        category !== SCENARIO_TASK_CATEGORY && !category.startsWith(SCENARIO_AGENT_CATEGORY_PREFIX)
    );
  }

  private stripScenarioTriggers(trigger: Task['trigger']): Task['trigger'] {
    return (trigger ?? []).filter(item => !isRecord(item) || item.type !== 'scenario');
  }

  private buildScenarioKey(agentId: string, scenarioId: string): string {
    return `${agentId}::${scenarioId}`;
  }

  private extractScenarioKey(task: Task): string | null {
    const migrated = this.parseMigrationMetadata(task);
    if (migrated) {
      return this.buildScenarioKey(migrated.agentId, migrated.scenarioId);
    }
    const parsed = this.extractLegacyTask(task);
    if (!parsed) {
      return null;
    }
    return this.buildScenarioKey(parsed.agentId, parsed.scenario.id);
  }

  async migrateLegacyYahooScenarioTaskToLambda(): Promise<{ updated: number }> {
    const tasks = await this.taskService.listTasks();
    let updated = 0;

    for (const task of tasks) {
      const nodeConfig = isRecord(task.sequence?.tool?.config)
        ? (task.sequence?.tool?.config as Record<string, unknown>)
        : {};
      const nodeToolId =
        typeof nodeConfig.toolId === 'string' && nodeConfig.toolId.trim().length > 0
          ? nodeConfig.toolId.trim()
          : '';
      if (nodeToolId !== 'custom_web_yahoo') {
        continue;
      }

      const parsedLegacy = this.extractLegacyTask(task);
      const toolArguments = isRecord(nodeConfig.arguments)
        ? stripToolRuntimeFields(nodeConfig.arguments as Record<string, unknown>)
        : {};
      const scenario =
        parsedLegacy?.scenario ??
        this.normalizeScenario({
          id: 'yahoo-news-scenario',
          name:
            typeof task.name === 'string' && task.name.trim().length > 0
              ? task.name.trim()
              : 'Yahoo News Scenario',
          description:
            typeof task.description === 'string' && task.description.trim().length > 0
              ? task.description.trim()
              : undefined,
          toolId: 'custom_web_yahoo',
        });
      if (!scenario) {
        continue;
      }

      const updates: UpdateTaskRequest = {
        trigger: parsedLegacy ? this.stripScenarioTriggers(task.trigger) : task.trigger,
        categories: parsedLegacy ? this.stripScenarioCategories(task.categories) : task.categories,
        sequence: this.buildLambdaNode({
          source: 'legacy_task',
          agentId: parsedLegacy?.agentId ?? DEFAULT_AGENT_ID,
          scenario,
          toolArguments: parsedLegacy?.toolArguments ?? toolArguments,
          existingNodeId: parsedLegacy?.existingNodeId,
          existingLabel: parsedLegacy?.existingLabel,
          existingDescription: parsedLegacy?.existingDescription,
          existingMetadata: parsedLegacy?.existingMetadata,
        }),
      };

      await this.taskService.updateTask(task.id, updates);
      updated += 1;
    }

    return { updated };
  }

  async migrateLegacyScenarioTasksToLambda(): Promise<{ updated: number }> {
    const tasks = await this.taskService.listTasks();
    let updated = 0;

    for (const task of tasks) {
      const parsed = this.extractLegacyTask(task);
      if (!parsed) {
        continue;
      }

      const updates: UpdateTaskRequest = {
        categories: this.stripScenarioCategories(task.categories),
        trigger: this.stripScenarioTriggers(task.trigger),
        sequence: this.buildLambdaNode({
          source: 'legacy_task',
          agentId: parsed.agentId,
          scenario: parsed.scenario,
          toolArguments: parsed.toolArguments,
          existingNodeId: parsed.existingNodeId,
          existingLabel: parsed.existingLabel,
          existingDescription: parsed.existingDescription,
          existingMetadata: parsed.existingMetadata,
        }),
      };

      await this.taskService.updateTask(task.id, updates);
      updated += 1;
    }

    return { updated };
  }

  private normalizeScenarioList(
    scenarios: AgentScenario[] | null | undefined
  ): LegacyScenarioRecord[] {
    if (!Array.isArray(scenarios)) {
      return [];
    }
    const seen = new Set<string>();
    const normalized: LegacyScenarioRecord[] = [];
    scenarios.forEach(entry => {
      const scenario = this.normalizeScenario(entry);
      if (!scenario || seen.has(scenario.id)) {
        return;
      }
      seen.add(scenario.id);
      normalized.push(scenario);
    });
    return normalized;
  }

  async migrateScenarioListToLambdaTasks(
    agentId: string,
    scenarios: AgentScenario[] | null | undefined,
    source: LegacyMigrationSource
  ): Promise<{ created: number }> {
    const normalized = this.normalizeScenarioList(scenarios);
    if (normalized.length === 0) {
      return { created: 0 };
    }

    const tasks = await this.taskService.listTasks();
    const existingKeys = new Set<string>();
    tasks.forEach(task => {
      const key = this.extractScenarioKey(task);
      if (key) {
        existingKeys.add(key);
      }
    });

    let created = 0;
    for (const scenario of normalized) {
      const key = this.buildScenarioKey(agentId, scenario.id);
      if (existingKeys.has(key)) {
        continue;
      }

      const createPayload: CreateTaskRequest = {
        name: scenario.name,
        description: scenario.description,
        status: 'active',
        categories: [],
        trigger: [],
        sequence: this.buildLambdaNode({
          source,
          agentId,
          scenario,
          toolArguments: {
            ...(scenario.variables ? { ...scenario.variables } : {}),
            ...(scenario.variables ? { env: { ...scenario.variables } } : {}),
          },
        }),
      };

      await this.taskService.createTask(createPayload);
      existingKeys.add(key);
      created += 1;
    }

    return { created };
  }
}
