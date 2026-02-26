import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { delay, inject, singleton } from 'tsyringe';

import type { AgentScenario, CreateTaskRequest, Task } from '@aglit-ai/types';

import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { PathManager } from '../../utils/path-manager';
import { ensureToolDirectory, resolveToolDirectory } from '../tool/shared/tool-filesystem';

type ScenarioRecord = AgentScenario & {
  taskId?: string;
  variables?: Record<string, string>;
  createChatMessage?: string;
};

type ScenarioTaskMetadata = {
  agentId: string;
  scenarioId: string;
  name: string;
  description?: string;
  toolId?: string;
  createChatMessage?: string;
  variables?: Record<string, string>;
};

const LEGACY_DATABASE_NAME = 'agent-scenarios';
const SCENARIO_TASK_CATEGORY = 'scenario';
const SCENARIO_AGENT_CATEGORY_PREFIX = 'scenario-agent:';
const SCENARIO_TASK_METADATA_KEY = 'scenarioConfig';
const NOOP_TOOL_ID = 'p1_system';
const DEFAULT_SCENARIO_TOOL_IDS = [
  'custom_scenario_avatar_motion_showcase',
  'custom_scenario_blockchain_walkthrough',
  'custom_scenario_lucas_intro_showcase',
  'custom_scenario_lucas_pr_takeover',
  'custom_scenario_meridian_qa_test',
] as const;
const DEFAULT_SCENARIO_TEMPLATE = '';

@singleton()
export class AgentScenarioService {
  constructor(
    @inject('StorageManager') private readonly storageManager: FileStorageManager,
    @inject(delay(() => TaskService)) private readonly taskService: TaskService
  ) {
    // Ensure bundled scenario tools exist so scenario-backed tasks can execute on fresh installs.
    DEFAULT_SCENARIO_TOOL_IDS.forEach(toolId => {
      try {
        this.ensureBundledScenarioTool(toolId);
      } catch (error) {
        console.warn(
          '[AgentScenarioService] Failed to sync bundled scenario tool on startup:',
          (error as Error)?.message || error
        );
      }
    });
  }

  private syncBundledScenarioFiles(toolId: string, toolPath: string): boolean {
    const bundledDir = path.resolve(__dirname, 'scenario-defaults', toolId);
    if (!fs.existsSync(bundledDir) || !fs.statSync(bundledDir).isDirectory()) {
      return false;
    }

    const copyRecursive = (source: string, target: string) => {
      const entries = fs.readdirSync(source, { withFileTypes: true });
      fs.mkdirSync(target, { recursive: true });
      entries.forEach(entry => {
        const sourcePath = path.join(source, entry.name);
        const targetPath = path.join(target, entry.name);
        if (entry.isDirectory()) {
          copyRecursive(sourcePath, targetPath);
          return;
        }
        const sourceBuffer = fs.readFileSync(sourcePath);
        const targetBuffer = fs.existsSync(targetPath) ? fs.readFileSync(targetPath) : null;
        const needsWrite = !targetBuffer || !sourceBuffer.equals(targetBuffer);
        if (needsWrite) {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, sourceBuffer, 'utf-8');
          if (entry.name === 'main.ts') {
            fs.chmodSync(targetPath, 0o755);
          }
        }
      });
    };

    copyRecursive(bundledDir, toolPath);
    return true;
  }

  private ensureBundledScenarioTool(toolId: string): void {
    if (!DEFAULT_SCENARIO_TOOL_IDS.includes(toolId as (typeof DEFAULT_SCENARIO_TOOL_IDS)[number])) {
      return;
    }

    const resolvedDir =
      resolveToolDirectory(toolId) || resolveToolDirectory(toolId, 'scenario-defaults');
    const { toolPath } = resolvedDir
      ? { toolPath: resolvedDir }
      : ensureToolDirectory(toolId, 'scenario-defaults');
    const toolsRoot = path.join(PathManager.getUserDataPath(), 'tools');
    const encodedFolder = Buffer.from(toolId).toString('base64url');
    const encodedToolPath = path.join(toolsRoot, encodedFolder);
    fs.mkdirSync(toolsRoot, { recursive: true });
    fs.mkdirSync(encodedToolPath, { recursive: true });

    const metadataPath = path.join(encodedToolPath, 'metadata.json');
    const versionsDir = path.join(encodedToolPath, 'versions');
    const versionPath = path.join(versionsDir, '0.json');
    const mainPath = path.join(encodedToolPath, 'main.ts');

    const synced =
      this.syncBundledScenarioFiles(toolId, toolPath) ||
      this.syncBundledScenarioFiles(toolId, encodedToolPath);
    if (synced) {
      try {
        const indexPath = path.join(toolsRoot, 'tool-index.json');
        const now = new Date().toISOString();
        const index = fs.existsSync(indexPath)
          ? (JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as any)
          : {};
        const existing = index[toolId];
        index[toolId] = {
          sessionId: (existing && existing.sessionId) || 'hidden',
          relativePath: encodedFolder,
          createdAt: (existing && existing.createdAt) || now,
          updatedAt: now,
        };
        fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
      } catch (error) {
        console.warn(
          '[AgentScenarioService] Failed to update tool-index for bundled scenario:',
          (error as Error)?.message || error
        );
      }
      return;
    }

    fs.mkdirSync(versionsDir, { recursive: true });

    if (!fs.existsSync(metadataPath)) {
      const metadata = {
        toolId,
        latestVersion: 0,
        versions: {
          0: {
            createdAt: new Date().toISOString(),
            description: 'Bundled blockchain explorer scenario script',
          },
        },
        entryPoint: 'main.ts',
        language: 'typescript',
        categories: ['Demo', 'crypto'],
        description: 'Narrated blockchain explorer walkthrough',
      };
      fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    }

    if (!fs.existsSync(versionPath)) {
      const version = {
        id: toolId,
        tool: {
          id: toolId,
          name: toolId,
          normalizedName: toolId,
          description: 'Narrated blockchain explorer walkthrough using the Aglit SDK',
          categories: ['Demo', 'crypto'],
          inputSchema: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Wallet address to inspect' },
              explorerUrl: { type: 'string', description: 'Explorer URL' },
              persona: { type: 'string', description: 'Name/persona for narration' },
            },
          },
          outputSchema: { type: 'object' },
          type: 'code',
          body: { kind: 'code', filePath: 'main.ts', language: 'typescript' },
        },
        testCases: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 0,
        isLatest: true,
      };
      fs.writeFileSync(versionPath, JSON.stringify(version, null, 2), 'utf-8');
    }

    if (!fs.existsSync(mainPath)) {
      const fallbackTemplate =
        DEFAULT_SCENARIO_TEMPLATE ||
        `#!/usr/bin/env -S node\nconsole.log('Fallback blockchain scenario placeholder');\n`;
      fs.writeFileSync(mainPath, fallbackTemplate, 'utf-8');
      fs.chmodSync(mainPath, 0o755);
    }
  }

  private normalizeScenario(scenario: AgentScenario | null | undefined): ScenarioRecord | null {
    if (!scenario || typeof scenario !== 'object') {
      return null;
    }
    const record = scenario as ScenarioRecord;
    const id = typeof scenario.id === 'string' ? scenario.id.trim() : '';
    const name = typeof scenario.name === 'string' ? scenario.name.trim() : '';
    if (!id || !name) {
      return null;
    }
    const description =
      typeof scenario.description === 'string' && scenario.description.trim().length > 0
        ? scenario.description.trim()
        : undefined;
    const toolId =
      typeof record.toolId === 'string' && record.toolId.trim().length > 0
        ? record.toolId.trim()
        : undefined;
    const createChatMessage =
      typeof record.createChatMessage === 'string' && record.createChatMessage.trim().length > 0
        ? record.createChatMessage.trim()
        : undefined;
    const taskId =
      typeof record.taskId === 'string' && record.taskId.trim().length > 0
        ? record.taskId.trim()
        : undefined;
    const variables =
      record.variables && typeof record.variables === 'object' && !Array.isArray(record.variables)
        ? Object.fromEntries(
            Object.entries(record.variables as Record<string, unknown>).map(([key, value]) => [
              key,
              typeof value === 'string' ? value : String(value),
            ])
          )
        : undefined;

    return {
      id,
      name,
      ...(description ? { description } : {}),
      ...(toolId ? { toolId } : {}),
      ...(createChatMessage ? ({ createChatMessage } as any) : {}),
      ...(taskId ? ({ taskId } as any) : {}),
      ...(variables ? { variables } : {}),
    };
  }

  private normalizeList(scenarios: AgentScenario[] | null | undefined): ScenarioRecord[] {
    if (!Array.isArray(scenarios)) {
      return [];
    }
    const seen = new Set<string>();
    const normalized: ScenarioRecord[] = [];
    scenarios.forEach(entry => {
      const normalizedEntry = this.normalizeScenario(entry);
      if (!normalizedEntry) {
        return;
      }
      if (seen.has(normalizedEntry.id)) {
        return;
      }
      seen.add(normalizedEntry.id);
      normalized.push(normalizedEntry);
    });
    return normalized;
  }

  private getScenarioAgentCategory(agentId: string): string {
    return `${SCENARIO_AGENT_CATEGORY_PREFIX}${agentId}`;
  }

  private getAgentIdFromTask(task: Task): string | null {
    const metadata = this.getScenarioMetadataFromTask(task);
    if (metadata?.agentId) {
      return metadata.agentId;
    }

    const categoryMatch = (task.categories ?? []).find(category =>
      category.startsWith(SCENARIO_AGENT_CATEGORY_PREFIX)
    );
    if (!categoryMatch) {
      return null;
    }
    const parsed = categoryMatch.slice(SCENARIO_AGENT_CATEGORY_PREFIX.length).trim();
    return parsed.length > 0 ? parsed : null;
  }

  private getScenarioMetadataFromTask(task: Task): ScenarioTaskMetadata | null {
    const metadata = (task.sequence?.tool as any)?.config?.metadata;
    if (!metadata || typeof metadata !== 'object') {
      return null;
    }
    const candidate = (metadata as Record<string, unknown>)[SCENARIO_TASK_METADATA_KEY];
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return null;
    }

    const entry = candidate as Record<string, unknown>;
    const agentId = typeof entry.agentId === 'string' ? entry.agentId.trim() : '';
    const scenarioId = typeof entry.scenarioId === 'string' ? entry.scenarioId.trim() : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!agentId || !scenarioId || !name) {
      return null;
    }

    const description =
      typeof entry.description === 'string' && entry.description.trim().length > 0
        ? entry.description.trim()
        : undefined;
    const toolId =
      typeof entry.toolId === 'string' && entry.toolId.trim().length > 0
        ? entry.toolId.trim()
        : undefined;
    const createChatMessage =
      typeof entry.createChatMessage === 'string' && entry.createChatMessage.trim().length > 0
        ? entry.createChatMessage.trim()
        : undefined;
    const variables =
      entry.variables && typeof entry.variables === 'object' && !Array.isArray(entry.variables)
        ? Object.fromEntries(
            Object.entries(entry.variables as Record<string, unknown>).map(([key, value]) => [
              key,
              typeof value === 'string' ? value : String(value),
            ])
          )
        : undefined;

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

  private parseScenarioFromTask(task: Task): { agentId: string; scenario: ScenarioRecord } | null {
    const scenarioTrigger = Array.isArray(task.trigger)
      ? (task.trigger.find(
          trigger =>
            trigger &&
            typeof trigger === 'object' &&
            (trigger as { type?: unknown }).type === 'scenario'
        ) as { scenarioId?: unknown } | undefined)
      : undefined;
    const triggerScenarioId =
      typeof scenarioTrigger?.scenarioId === 'string' ? scenarioTrigger.scenarioId.trim() : '';

    const metadata = this.getScenarioMetadataFromTask(task);
    const scenarioId = metadata?.scenarioId || triggerScenarioId;
    if (!scenarioId) {
      return null;
    }

    const agentId = metadata?.agentId || this.getAgentIdFromTask(task);
    if (!agentId) {
      return null;
    }

    const taskToolId = (task.sequence?.tool as any)?.config?.toolId;
    const derivedToolId = metadata
      ? metadata.toolId
      : typeof taskToolId === 'string'
        ? taskToolId
        : undefined;
    const scenario = this.normalizeScenario({
      id: scenarioId,
      name: metadata?.name || task.name || scenarioId,
      description: metadata?.description || task.description || undefined,
      toolId: derivedToolId,
      createChatMessage: metadata?.createChatMessage,
      variables: metadata?.variables,
      taskId: task.id,
    } as ScenarioRecord);

    if (!scenario) {
      return null;
    }

    if (scenario.toolId) {
      this.ensureBundledScenarioTool(scenario.toolId);
    }

    return {
      agentId,
      scenario,
    };
  }

  private buildScenarioTaskPayload(
    agentId: string,
    scenario: ScenarioRecord,
    existingNodeId?: string
  ): Pick<
    CreateTaskRequest,
    'name' | 'description' | 'categories' | 'status' | 'trigger' | 'sequence'
  > {
    const metadata: ScenarioTaskMetadata = {
      agentId,
      scenarioId: scenario.id,
      name: scenario.name,
      ...(scenario.description ? { description: scenario.description } : {}),
      ...(scenario.toolId ? { toolId: scenario.toolId } : {}),
      ...(scenario.createChatMessage ? { createChatMessage: scenario.createChatMessage } : {}),
      ...(scenario.variables ? { variables: scenario.variables } : {}),
    };

    const toolId = scenario.toolId?.trim() || NOOP_TOOL_ID;
    const argumentsPayload: Record<string, unknown> = scenario.toolId
      ? {
          ...(scenario.variables ?? {}),
          ...(scenario.variables ? { env: { ...scenario.variables } } : {}),
          __userInitiated: true,
        }
      : { action: 'wait', seconds: 0 };

    const initialInput =
      scenario.variables || scenario.createChatMessage
        ? {
            ...(scenario.variables ? { variables: scenario.variables } : {}),
            ...(scenario.createChatMessage
              ? { createChatMessage: scenario.createChatMessage }
              : {}),
          }
        : undefined;

    return {
      name: scenario.name,
      description: scenario.description,
      categories: [SCENARIO_TASK_CATEGORY, this.getScenarioAgentCategory(agentId)],
      status: 'active',
      trigger: [
        {
          type: 'scenario',
          scenarioId: scenario.id,
          ...(initialInput ? { initialInput } : {}),
        } as any,
      ],
      sequence: {
        tool: {
          id: existingNodeId || randomUUID(),
          type: 'call-tool',
          label: 'Run scenario',
          description: 'Task-backed scenario execution',
          config: {
            toolId,
            arguments: argumentsPayload,
            metadata: {
              [SCENARIO_TASK_METADATA_KEY]: metadata,
            },
          },
        },
      },
    };
  }

  private async listScenarioTasksForAgent(
    agentId: string
  ): Promise<Array<{ task: Task; scenario: ScenarioRecord }>> {
    const tasks = await this.taskService.listTasks();
    const entries: Array<{ task: Task; scenario: ScenarioRecord }> = [];

    for (const task of tasks) {
      const parsed = this.parseScenarioFromTask(task);
      if (!parsed || parsed.agentId !== agentId) {
        continue;
      }
      entries.push({ task, scenario: parsed.scenario });
    }

    return entries;
  }

  private async readLegacyScenarios(agentId: string): Promise<ScenarioRecord[]> {
    const stored = await this.storageManager.get<AgentScenario[]>(LEGACY_DATABASE_NAME, agentId);
    return this.normalizeList(stored ?? []);
  }

  private async clearLegacyScenarios(agentId: string): Promise<void> {
    try {
      await this.storageManager.delete(LEGACY_DATABASE_NAME, agentId);
    } catch {
      // Ignore cleanup failures to avoid blocking scenario usage.
    }
  }

  private async migrateLegacyScenariosIfNeeded(agentId: string): Promise<void> {
    const existing = await this.listScenarioTasksForAgent(agentId);
    if (existing.length > 0) {
      return;
    }

    const legacy = await this.readLegacyScenarios(agentId);
    if (legacy.length === 0) {
      return;
    }

    await this.replaceAll(agentId, legacy, {
      skipLegacyCleanup: true,
      skipLegacyMigration: true,
    });
    await this.clearLegacyScenarios(agentId);
  }

  async list(agentId: string): Promise<AgentScenario[]> {
    if (!agentId) {
      return [];
    }

    await this.migrateLegacyScenariosIfNeeded(agentId);
    const entries = await this.listScenarioTasksForAgent(agentId);
    return this.normalizeList(entries.map(entry => entry.scenario));
  }

  async get(agentId: string, scenarioId: string): Promise<AgentScenario | null> {
    const scenarioIdTrimmed = typeof scenarioId === 'string' ? scenarioId.trim() : '';
    if (!scenarioIdTrimmed) {
      return null;
    }
    const scenarios = await this.list(agentId);
    return scenarios.find(s => s.id === scenarioIdTrimmed) ?? null;
  }

  async upsert(agentId: string, scenario: AgentScenario): Promise<AgentScenario> {
    const normalized = this.normalizeScenario(scenario);
    if (!normalized) {
      throw new Error('Scenario is missing required fields');
    }
    if (normalized.toolId) {
      this.ensureBundledScenarioTool(normalized.toolId);
    }

    await this.migrateLegacyScenariosIfNeeded(agentId);
    const existingEntries = await this.listScenarioTasksForAgent(agentId);
    const existing = existingEntries.find(entry => entry.scenario.id === normalized.id);

    const payload = this.buildScenarioTaskPayload(
      agentId,
      normalized,
      existing?.task.sequence?.tool?.id
    );

    const savedTask = existing
      ? await this.taskService.updateTask(existing.task.id, payload)
      : await this.taskService.createTask(payload);

    await this.clearLegacyScenarios(agentId);
    return { ...normalized, taskId: savedTask.id } as AgentScenario;
  }

  async replaceAll(
    agentId: string,
    scenarios: AgentScenario[],
    options?: { skipLegacyCleanup?: boolean; skipLegacyMigration?: boolean }
  ): Promise<AgentScenario[]> {
    const normalized = this.normalizeList(scenarios);
    normalized.forEach(entry => {
      if (entry.toolId) {
        this.ensureBundledScenarioTool(entry.toolId);
      }
    });

    if (!options?.skipLegacyMigration) {
      await this.migrateLegacyScenariosIfNeeded(agentId);
    }
    const existingEntries = await this.listScenarioTasksForAgent(agentId);
    const existingByScenarioId = new Map(existingEntries.map(entry => [entry.scenario.id, entry]));

    const saved: ScenarioRecord[] = [];
    for (const scenario of normalized) {
      const existing = existingByScenarioId.get(scenario.id);
      const payload = this.buildScenarioTaskPayload(
        agentId,
        scenario,
        existing?.task.sequence?.tool?.id
      );
      const task = existing
        ? await this.taskService.updateTask(existing.task.id, payload)
        : await this.taskService.createTask(payload);
      saved.push({ ...scenario, taskId: task.id });
      existingByScenarioId.delete(scenario.id);
    }

    for (const stale of existingByScenarioId.values()) {
      await this.taskService.deleteTask(stale.task.id);
    }

    if (!options?.skipLegacyCleanup) {
      await this.clearLegacyScenarios(agentId);
    }

    return this.normalizeList(saved);
  }

  async delete(agentId: string, scenarioId: string): Promise<boolean> {
    const scenarioIdTrimmed = typeof scenarioId === 'string' ? scenarioId.trim() : '';
    if (!scenarioIdTrimmed) {
      return false;
    }

    await this.migrateLegacyScenariosIfNeeded(agentId);
    const existingEntries = await this.listScenarioTasksForAgent(agentId);
    const existing = existingEntries.find(entry => entry.scenario.id === scenarioIdTrimmed);
    if (!existing) {
      return false;
    }

    await this.taskService.deleteTask(existing.task.id);
    await this.clearLegacyScenarios(agentId);
    return true;
  }

  async migrateFromAgent(agentId: string, scenarios?: AgentScenario[] | null): Promise<void> {
    if (!Array.isArray(scenarios) || scenarios.length === 0) {
      return;
    }
    await this.replaceAll(agentId, scenarios);
  }
}
