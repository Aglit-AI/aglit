import type { AgentConfig } from '@aglit-ai/types';

import { BLENDER_AUTOMATION_AGENT } from './defaults/blender-automation-agent';
import { CRYPTO_ACCOUNTANT_AGENT } from './defaults/crypto-accountant-agent';
import { EXECUTIVE_ASSISTANT } from './defaults/executive-assistant-agent';
import { ROOT_AGENT } from './system/root-agent';
import { SOFTWARE_ENGINEER_AGENT } from './defaults/software-engineer-agent';

const DEFAULT_AGENTS: AgentConfig[] = [
  SOFTWARE_ENGINEER_AGENT,
  EXECUTIVE_ASSISTANT,
  CRYPTO_ACCOUNTANT_AGENT,
  BLENDER_AUTOMATION_AGENT,
  ROOT_AGENT,
];

export class DefaultAgentService {
  static getAllAgents(): AgentConfig[] {
    return DEFAULT_AGENTS;
  }

  static getAgentById(agentId: string): AgentConfig | null {
    return DEFAULT_AGENTS.find(agent => agent.id === agentId) ?? null;
  }
}

export { DEFAULT_AGENTS };
