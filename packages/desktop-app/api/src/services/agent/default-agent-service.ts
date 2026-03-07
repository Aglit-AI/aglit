import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';
import { ROOT_AGENT, ROOT_AGENT_ID } from './system/root-agent';

const ROOT_AGENT_CACHE_BUST_INTERVAL_MS = 2000;
let lastRootAgentCacheBustAt = 0;

function maybeBustRootAgentRequireCache(): void {
  // In dev (especially desktop-only flows), root-agent prompt edits can land on disk
  // without a full API module cache clear. Periodically clear relevant require cache
  // entries so dynamic require picks up the latest published-agents output.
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
      normalized.includes('/packages/published-agents/') ||
      normalized.includes('/@aglit-ai/published-agents/')
    ) {
      delete require.cache[key];
    }
  }
}

function getRootAgent(): AgentConfig {
  maybeBustRootAgentRequireCache();
  return ROOT_AGENT;
}

function getRootAgentId(): string {
  maybeBustRootAgentRequireCache();
  return ROOT_AGENT_ID;
}

export class DefaultAgentService {
  static getAllAgents(): AgentConfig[] {
    const defaults = DefaultConfigurationService.getDefaults('agents');
    const rootAgentId = getRootAgentId();
    const hasRoot = defaults.some(agent => agent.id === rootAgentId);
    return hasRoot ? defaults : [getRootAgent(), ...defaults];
  }

  static getAgentById(agentId: string): AgentConfig | null {
    if (agentId === getRootAgentId()) {
      return getRootAgent();
    }
    return DefaultConfigurationService.getDefaultById('agents', agentId);
  }
}
