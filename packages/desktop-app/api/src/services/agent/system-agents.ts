/**
 * System agents for internal services.
 * These agents are registered automatically at startup and used by
 * managed agent configuration.
 */

import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';

const GIZMO_AGENT_ID = 'gizmo-agent';
const GROK_AGENT_ID = 'grok-agent';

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
    getManagedAgent(GROK_AGENT_ID),
  ].filter((agent): agent is AgentConfig => Boolean(agent));

  return managedAgents;
}
