import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';
import { ROOT_AGENT, ROOT_AGENT_ID } from './system/root-agent';

export class DefaultAgentService {
  static getAllAgents(): AgentConfig[] {
    const defaults = DefaultConfigurationService.getDefaults('agents');
    const hasRoot = defaults.some(agent => agent.id === ROOT_AGENT_ID);
    return hasRoot ? defaults : [ROOT_AGENT, ...defaults];
  }

  static getAgentById(agentId: string): AgentConfig | null {
    if (agentId === ROOT_AGENT_ID) {
      return ROOT_AGENT;
    }
    return DefaultConfigurationService.getDefaultById('agents', agentId);
  }
}
