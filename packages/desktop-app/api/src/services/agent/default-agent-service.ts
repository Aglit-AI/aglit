import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';

/**
 * Get ROOT_AGENT dynamically to support HMR.
 * When published-agents is rebuilt and cache is cleared, this will return the fresh config.
 */
function getRootAgent(): AgentConfig {
  // Dynamic require ensures we get the latest version after HMR cache clearing
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ROOT_AGENT } = require('./system/root-agent');
  return ROOT_AGENT;
}

function getRootAgentId(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ROOT_AGENT_ID } = require('./system/root-agent');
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
