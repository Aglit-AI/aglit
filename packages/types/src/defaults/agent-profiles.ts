import { CRYPTO_ACCOUNTANT_AGENT } from '../../../../desktop-app/api/src/services/agent/defaults/crypto-accountant-agent';
import { SCHEDULING_ASSISTANT_AGENT } from '../../../../desktop-app/api/src/services/agent/defaults/scheduling-assistant-agent';
import { OUTREACH_ASSISTANT_AGENT } from '../../../../desktop-app/api/src/services/agent/defaults/outreach-assistant-agent';
import { AgentConfig } from '../../agent-types';

export const MANAGED_AGENT_PROFILES: ReadonlyArray<AgentConfig> = [
  CRYPTO_ACCOUNTANT_AGENT,
  SCHEDULING_ASSISTANT_AGENT,
  OUTREACH_ASSISTANT_AGENT,
];
