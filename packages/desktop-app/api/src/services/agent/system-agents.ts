/**
 * System agents for internal services.
 * These agents are registered automatically at startup and used by
 * managed agent configuration.
 */

import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';
import { GROK_AGENT, GROK_AGENT_ID } from './system/grok-agent';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
const GIZMO_AGENT_ID = 'gizmo-agent';

export const MYRA_LINKED_GLOBAL_SKILL_IDS = [
  'seed_custom_web_grok',
  'seed_custom_web_linkedin',
  'seed_custom_web_facebook',
  'seed_custom_web_udio',
  'seed_custom_web_tadai',
] as const;
function getManagedAgent(agentId: string): AgentConfig | null {
  return (
    (DefaultConfigurationService.getDefaultById('agents', agentId) as AgentConfig | null) ?? null
  );
}

/**
 * Get all system agents that should be registered at startup.
 */
export function getSystemAgents(): AgentConfig[] {
  const managedAgents = [
    getManagedAgent(GIZMO_AGENT_ID),
    getManagedAgent(GROK_AGENT_ID) ?? GROK_AGENT,
    getManagedAgent(MYRA_PERSONALIZATION_AGENT_ID),
  ].filter((agent): agent is AgentConfig => Boolean(agent));

  return managedAgents;
}
