import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';

const ROOT_AGENT_CACHE_BUST_INTERVAL_MS = 2000;
let lastRootAgentCacheBustAt = 0;

function maybeBustRootAgentRequireCache(): void {
  // In dev (especially desktop-only flows), root-agent prompt edits can land on disk
  // without a full API module cache clear. Periodically clear relevant require cache
  // entries so dynamic require picks up the latest default-workspace output.
  if (process.env.NODE_ENV === 'production') {
    return;
  }
  const now = Date.now();
  if (now - lastRootAgentCacheBustAt < ROOT_AGENT_CACHE_BUST_INTERVAL_MS) {
    return;
  }
  lastRootAgentCacheBustAt = now;

  for (const key of Object.keys(require.cache)) {
    const normalized = key.replace(/\\/g, '/');
    if (
      normalized.includes('/services/agent/system/root-agent') ||
      normalized.includes('/packages/default-workspace/') ||
      normalized.includes('/@aglit-ai/default-workspace/')
    ) {
      delete require.cache[key];
    }
  }
}

function loadSystemAgentsModule(): typeof import('./system-agents') {
  maybeBustRootAgentRequireCache();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('./system-agents');
}

function loadRootAgentModule(): typeof import('./system/root-agent') {
  maybeBustRootAgentRequireCache();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('./system/root-agent');
}

function getSystemAgents(): AgentConfig[] {
  return loadSystemAgentsModule().getSystemAgents();
}

function getRootAgent(): AgentConfig {
  return loadRootAgentModule().ROOT_AGENT;
}

function getRootAgentId(): string {
  return loadRootAgentModule().ROOT_AGENT_ID;
}

function getSystemAgentById(agentId: string): AgentConfig | null {
  return getSystemAgents().find(agent => agent.id === agentId) ?? null;
}

export class DefaultAgentService {
  static getAllAgents(): AgentConfig[] {
    const defaults = DefaultConfigurationService.getDefaults('agents');
    const merged = new Map<string, AgentConfig>();
    const rootAgent = getRootAgent();

    merged.set(rootAgent.id, rootAgent);
    for (const agent of getSystemAgents()) {
      merged.set(agent.id, agent);
    }
    for (const agent of defaults) {
      merged.set(agent.id, agent);
    }

    return Array.from(merged.values());
  }

  static getAgentById(agentId: string): AgentConfig | null {
    if (agentId === getRootAgentId()) {
      return getRootAgent();
    }

    const systemAgent = getSystemAgentById(agentId);
    if (systemAgent) {
      return systemAgent;
    }
    return DefaultConfigurationService.getDefaultById('agents', agentId);
  }
}
