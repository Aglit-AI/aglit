import { AgentConfig } from '../agent-types';
import generatedAgentProfiles from './generated/agents.generated.json';

const GENERATED_AGENT_PROFILES: AgentConfig[] = Array.isArray(generatedAgentProfiles)
  ? (generatedAgentProfiles as AgentConfig[])
  : [];

/**
 * Managed agent profiles - these are default agents that come bundled with the app.
 *
 * NOTE: Default agents have been moved to the @aglit-ai/default-workspace package
 * and are now deployed via the public API instead of being bundled in the app.
 * Only generated profiles from local development are included here.
 */
export const MANAGED_AGENT_PROFILES: ReadonlyArray<AgentConfig> = [...GENERATED_AGENT_PROFILES];
