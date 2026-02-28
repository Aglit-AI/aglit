import type { AgentConfig } from '@aglit-ai/types';
import { TEMPLATE_CLOUDFLARE_SECURITY_AGENT } from './cloudflare-security-agent.js';
import { TEMPLATE_REDDIT_MODERATION_AGENT } from './reddit-moderation-agent.js';

export const SPECIAL_RISK_AGENTS: AgentConfig[] = [
  TEMPLATE_CLOUDFLARE_SECURITY_AGENT,
  TEMPLATE_REDDIT_MODERATION_AGENT,
];

// Backward-compatible aliases
export const AGENT: AgentConfig = TEMPLATE_CLOUDFLARE_SECURITY_AGENT;
export const TEMPLATE_AGENT = AGENT;
