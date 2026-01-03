import { inject, singleton } from 'tsyringe';

import type { AgentScenario } from '@aglit-ai/types';

import { FileStorageManager } from '../core/file-storage-manager';

type ScenarioRecord = AgentScenario & { variables?: Record<string, string> };

const DATABASE_NAME = 'agent-scenarios';

@singleton()
export class AgentScenarioService {
  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {}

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
        : undefined;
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
      ...(isVisibleInDropdown === false ? { isVisibleInDropdown } : {}),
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
    const scenarios = await this.list(agentId);
    const without = scenarios.filter(entry => entry.id !== normalized.id);
    const next = [...without, normalized];
    await this.save(agentId, next);
    return normalized;
  }

  async replaceAll(agentId: string, scenarios: AgentScenario[]): Promise<AgentScenario[]> {
    const normalized = this.normalizeList(scenarios);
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
