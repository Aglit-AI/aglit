/**
 * System agents for internal services.
 * These agents are registered automatically at startup and used by
 * approval classification and managed agent configuration.
 */

import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';
import { GROK_AGENT, GROK_AGENT_ID } from './system/grok-agent';

export const APPROVAL_INTENT_CLASSIFIER_AGENT_ID = 'approval-intent-classifier';
export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
const GIZMO_AGENT_ID = 'gizmo-agent';

export const MYRA_LINKED_GLOBAL_SKILL_IDS = [
  'seed_custom_web_grok',
  'seed_custom_web_linkedin',
  'seed_custom_web_facebook',
  'seed_custom_web_udio',
  'seed_custom_web_tadai',
] as const;
/**
 * Approval Intent Classifier Agent
 *
 * Used when regex approval matching is ambiguous. This keeps approval handling
 * deterministic for obvious cases while allowing an LLM fallback for unclear text.
 */
export const APPROVAL_INTENT_CLASSIFIER_AGENT: AgentConfig = {
  id: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
  name: 'Approval Intent Classifier',
  hidden: true,
  prewarmOnStartup: false,
  toolIds: [],
  systemPrompt: `You classify a user reply while a tool approval is pending.

Return ONLY strict JSON:
{
  "action": "approve" | "reject" | "unknown",
  "confidence": "high" | "medium" | "low",
  "reason": "short reason"
}

Rules:
- Return "approve" only for clear consent to run the pending tool now.
- Return "reject" for denial, correction, or alternative instruction.
- Return "unknown" for acknowledgements/chitchat/ambiguous text with no clear approval decision.
- If the user asks to do something else, reject and include that request as reason.
- No markdown and no extra fields.`,
  providerSettings: {
    chatProvider: 'aglit',
    chatModel: 'smart-auto',
  },
  introductionPhrases: [],
  examplePhrases: [],
};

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

  return [
    APPROVAL_INTENT_CLASSIFIER_AGENT,
    ...managedAgents,
  ];
}
