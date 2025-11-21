import { CRYPTO_ACCOUNTANT_AGENT } from './agents/crypto-accountant-agent';
import { SCHEDULING_ASSISTANT_AGENT } from './agents/scheduling-assistant-agent';
import { OUTREACH_ASSISTANT_AGENT } from './agents/outreach-assistant-agent';
import { COMMIT_MESSAGE_ASSISTANT_AGENT } from './agents/commit-message-assistant-agent';
import { AgentConfig } from '../agent-types';

export const MANAGED_AGENT_PROFILES: ReadonlyArray<AgentConfig> = [
  CRYPTO_ACCOUNTANT_AGENT,
  SCHEDULING_ASSISTANT_AGENT,
  OUTREACH_ASSISTANT_AGENT,
  COMMIT_MESSAGE_ASSISTANT_AGENT,
];
