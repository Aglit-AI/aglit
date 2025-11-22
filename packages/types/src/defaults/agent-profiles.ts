import { CRYPTO_ACCOUNTANT_AGENT } from './agents/crypto-accountant-agent';
import { SCHEDULING_ASSISTANT_AGENT } from './agents/scheduling-assistant-agent';
import { OUTREACH_ASSISTANT_AGENT } from './agents/outreach-assistant-agent';
import { COMMIT_MESSAGE_ASSISTANT_AGENT } from './agents/commit-message-assistant-agent';
import generatedAgentProfiles from './generated/agents.generated.json';
import { AgentConfig } from '../agent-types';

const GENERATED_AGENT_PROFILES: AgentConfig[] = Array.isArray(generatedAgentProfiles)
  ? (generatedAgentProfiles as AgentConfig[])
  : [];

export const MANAGED_AGENT_PROFILES: ReadonlyArray<AgentConfig> = [
  CRYPTO_ACCOUNTANT_AGENT,
  SCHEDULING_ASSISTANT_AGENT,
  OUTREACH_ASSISTANT_AGENT,
  COMMIT_MESSAGE_ASSISTANT_AGENT,
  ...GENERATED_AGENT_PROFILES,
];
