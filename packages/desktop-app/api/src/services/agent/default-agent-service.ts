import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';

export class DefaultAgentService {
  static getAllAgents(): AgentConfig[] {
    return DefaultConfigurationService.getDefaults('agents');
  }

  static getAgentById(agentId: string): AgentConfig | null {
    return DefaultConfigurationService.getDefaultById('agents', agentId);
  }
}
