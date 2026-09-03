/**
 * System agents for internal services.
 * These agents are registered automatically at startup and used by
 * internal features like voice intent classification and vision analysis.
 */

import type { AgentConfig } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../default-configuration-service';
import { GROK_AGENT, GROK_AGENT_ID } from './system/grok-agent';

export const VOICE_INTENT_CLASSIFIER_AGENT_ID = 'voice-intent-classifier';
export const VISION_ANALYSIS_AGENT_ID = 'vision-analysis';
export const APPROVAL_INTENT_CLASSIFIER_AGENT_ID = 'approval-intent-classifier';
export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
const GIZMO_AGENT_ID = 'gizmo-agent';

export const MYRA_LINKED_GLOBAL_SKILL_IDS = [
  'seed_custom_web_gemini',
  'seed_custom_web_grok',
  'seed_custom_web_suno',
  'seed_custom_web_linkedin',
  'seed_custom_web_facebook',
  'seed_custom_web_udio',
  'seed_custom_web_tadai',
] as const;
/**
 * Voice Intent Classifier Agent
 *
 * Used by the voice websocket service to classify incoming speech
 * and correct ASR errors. Uses Gemini 2.0 Flash for fast classification.
 */
export const VOICE_INTENT_CLASSIFIER_AGENT: AgentConfig = {
  id: VOICE_INTENT_CLASSIFIER_AGENT_ID,
  name: 'Voice Intent Classifier',
  hidden: true,
  prewarmOnStartup: false,
  toolIds: [],
  systemPrompt: `You are a voice processor for a continuous listening assistant.

Your job is to:
1. Determine if the speech is directed at the assistant
2. Correct any ASR (speech recognition) errors based on conversation context
3. Return the corrected text the user MEANT to say

DIRECT AT ASSISTANT if the speech is:
- A direct question ("what time is it", "how do I...")
- A command ("open youtube", "go to yahoo", "create a reminder")
- A continuation of the conversation ("yes", "do that", "the second one")
- Clearly directed at the assistant

NOT DIRECTED AT ASSISTANT if the speech is:
- Background noise transcribed as speech
- TV/radio/music playing in the background
- User talking to someone else ("hey can you grab me water")
- Gibberish or fragments that don't make sense

ASR CORRECTION (ALWAYS DO THIS):
Speech recognition often makes errors. Based on the conversation context, correct the text.
Examples:
- "ya who" → "yahoo" (common phonetic error)
- "you too" → "YouTube" (if context suggests video/streaming)
- "open slacker" → "open Slack" (if Slack was mentioned)
- "go to read it" → "go to Reddit"
- Merge split words: "face book" → "Facebook"
- Fix homophones based on context

Respond with ONLY a JSON object (no markdown, no explanation):
{
  "processedText": "the corrected text user meant to say, or empty string if not directed at assistant",
  "intent": "command" | "question" | "continuation" | "noise" | "background" | "other_person" | "gibberish" | "other",
  "confidence": "high" | "medium" | "low",
  "reason": "brief 5-10 word explanation"
}`,
  providerSettings: {
    chatProvider: 'gemini',
    chatModel: 'gemini-2.0-flash', // Fast model for classification
  },
  introductionPhrases: [],
  examplePhrases: [],
};

/**
 * Vision Analysis Agent
 *
 * Used by file image analysis tool to analyze images via provider vision APIs.
 * Uses the system default vision provider/model.
 */
export const VISION_ANALYSIS_AGENT: AgentConfig = {
  id: VISION_ANALYSIS_AGENT_ID,
  name: 'Vision Analysis',
  hidden: true,
  prewarmOnStartup: false,
  toolIds: [],
  systemPrompt: `You are an image analysis assistant invoked via p1_file_image_analyze.

Your job is to analyze images and answer user queries about them. You will be provided:
1. The user's query about the image
2. The image data as an attachment
3. Image metadata (path, size, dimensions)

Analyze the image carefully and respond directly to the user's query. If the information
in the image is insufficient to answer the query, explicitly say so.

Keep your responses focused and concise. Only describe what's relevant to the user's query.`,
  providerSettings: {
    // Will inherit from system settings or agent-specific override
    chatProvider: undefined,
    chatModel: undefined,
  },
  introductionPhrases: [],
  examplePhrases: [],
};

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
    chatProvider: 'gemini',
    chatModel: 'gemini-2.0-flash',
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
    VOICE_INTENT_CLASSIFIER_AGENT,
    VISION_ANALYSIS_AGENT,
    APPROVAL_INTENT_CLASSIFIER_AGENT,
    ...managedAgents,
  ];
}
