import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';

import { ROOT_AGENT, ROOT_AGENT_ID } from './system/root-agent';

export class DefaultAgentService {
  static getAllAgents(): AgentConfig[] {
    const defaults = DefaultConfigurationService.getDefaults('agents');
    const merged = new Map<string, AgentConfig>();
    const rootAgent = ROOT_AGENT;

    merged.set(rootAgent.id, rootAgent);
    for (const agent of defaults) {
      merged.set(agent.id, agent);
    }

    // A persisted/default export cannot replace the code-managed root base.
    merged.set(rootAgent.id, rootAgent);
    return Array.from(merged.values());
  }

  static getAgentById(agentId: string): AgentConfig | null {
    if (agentId === ROOT_AGENT_ID) {
      return ROOT_AGENT;
    }

    return DefaultConfigurationService.getDefaultById('agents', agentId);
  }
}
