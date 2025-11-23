import { AgentConfig } from '../agent-types';
import { COMMIT_MESSAGE_ASSISTANT_AGENT } from './agents/commit-message-assistant-agent';
import { CRYPTO_ACCOUNTANT_AGENT } from './agents/crypto-accountant-agent';
import generatedAgentProfiles from './generated/agents.generated.json';

const GENERATED_AGENT_PROFILES: AgentConfig[] = Array.isArray(generatedAgentProfiles)
  ? (generatedAgentProfiles as AgentConfig[])
  : [];

export const MANAGED_AGENT_PROFILES: ReadonlyArray<AgentConfig> = [
  CRYPTO_ACCOUNTANT_AGENT,
  // SCHEDULING_ASSISTANT_AGENT,
  // OUTREACH_ASSISTANT_AGENT,
  COMMIT_MESSAGE_ASSISTANT_AGENT,
  ...GENERATED_AGENT_PROFILES,
];
