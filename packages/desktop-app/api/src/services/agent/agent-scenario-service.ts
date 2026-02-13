import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import type { AgentScenario } from '@aglit-ai/types';

import { FileStorageManager } from '../core/file-storage-manager';
import { PathManager } from '../../utils/path-manager';
import { ensureToolDirectory, resolveToolDirectory } from '../tool/shared/tool-filesystem';

type ScenarioRecord = AgentScenario & { variables?: Record<string, string> };

const DATABASE_NAME = 'agent-scenarios';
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
  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    // Ensure the bundled default scenario tool is present in the user data dir
    // so executions don't 404 when the server starts fresh.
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
    // Also ensure the tool exists in the encoded (base64url) layout that LocalToolsProvider expects.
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
      // Update tool-index.json to point at the encoded folder so other services can resolve it.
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

  private normalizeScenario(scenario: AgentScenario | null | undefined): AgentScenario | null {
    if (!scenario || typeof scenario !== 'object') {
      return null;
    }
    const record = scenario as ScenarioRecord;
    const id = typeof scenario.id === 'string' ? scenario.id.trim() : '';
    const name = typeof scenario.name === 'string' ? scenario.name.trim() : '';
    if (!id || !name) {
      return null;
    }
    const isVisibleInDropdown =
      typeof (record as any).isVisibleInDropdown === 'boolean'
        ? (record as any).isVisibleInDropdown
        : true;
    const description =
      typeof scenario.description === 'string' && scenario.description.trim().length > 0
        ? scenario.description.trim()
        : undefined;
    const toolId =
      typeof record.toolId === 'string' && record.toolId.trim().length > 0
        ? record.toolId.trim()
        : undefined;
    const entryPoint =
      typeof record.entryPoint === 'string' && record.entryPoint.trim().length > 0
        ? record.entryPoint.trim()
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
      ...(entryPoint ? { entryPoint } : {}),
      ...(variables ? { variables } : {}),
      isVisibleInDropdown,
    };
  }

  private normalizeList(scenarios: AgentScenario[] | null | undefined): AgentScenario[] {
    if (!Array.isArray(scenarios)) {
      return [];
    }
    const seen = new Set<string>();
    const normalized: AgentScenario[] = [];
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

  private async save(agentId: string, scenarios: AgentScenario[]): Promise<void> {
    await this.storageManager.put<AgentScenario[]>(DATABASE_NAME, agentId, scenarios);
  }

  async list(agentId: string): Promise<AgentScenario[]> {
    if (!agentId) {
      return [];
    }
    const stored = await this.storageManager.get<AgentScenario[]>(DATABASE_NAME, agentId);
    stored?.forEach(scenario => {
      if (scenario?.toolId) {
        this.ensureBundledScenarioTool(scenario.toolId);
      }
    });
    return this.normalizeList(stored);
  }

  async get(agentId: string, scenarioId: string): Promise<AgentScenario | null> {
    const scenarios = await this.list(agentId);
    return scenarios.find(s => s.id === scenarioId) ?? null;
  }

  async upsert(agentId: string, scenario: AgentScenario): Promise<AgentScenario> {
    const normalized = this.normalizeScenario(scenario);
    if (!normalized) {
      throw new Error('Scenario is missing required fields');
    }
    if (normalized.toolId) {
      this.ensureBundledScenarioTool(normalized.toolId);
    }
    const scenarios = await this.list(agentId);
    const without = scenarios.filter(entry => entry.id !== normalized.id);
    const next = [...without, normalized];
    await this.save(agentId, next);
    return normalized;
  }

  async replaceAll(agentId: string, scenarios: AgentScenario[]): Promise<AgentScenario[]> {
    const normalized = this.normalizeList(scenarios);
    normalized.forEach(entry => {
      if (entry.toolId) {
        this.ensureBundledScenarioTool(entry.toolId);
      }
    });
    await this.save(agentId, normalized);
    return normalized;
  }

  async delete(agentId: string, scenarioId: string): Promise<boolean> {
    const scenarios = await this.list(agentId);
    const filtered = scenarios.filter(entry => entry.id !== scenarioId);
    if (filtered.length === scenarios.length) {
      return false;
    }
    await this.save(agentId, filtered);
    return true;
  }

  async migrateFromAgent(agentId: string, scenarios?: AgentScenario[] | null): Promise<void> {
    if (!Array.isArray(scenarios) || scenarios.length === 0) {
      return;
    }
    await this.replaceAll(agentId, scenarios);
  }
}
