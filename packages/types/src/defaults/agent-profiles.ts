import { AgentConfig } from '../agent-types';
import generatedAgentProfiles from './generated/agents.generated.json';

const GENERATED_AGENT_PROFILES: AgentConfig[] = Array.isArray(generatedAgentProfiles)
  ? (generatedAgentProfiles as AgentConfig[])
  : [];

/**
 * Managed agent profiles - these are default agents that come bundled with the app.
 *
 * NOTE: Default agents are owned by root-workspace; Pipeline exports their resources
 * and are now deployed via the public API instead of being bundled in the app.
 * Only generated profiles from local development are included here.
 */
export const MANAGED_AGENT_PROFILES: ReadonlyArray<AgentConfig> = [...GENERATED_AGENT_PROFILES];
