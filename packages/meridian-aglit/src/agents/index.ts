import type { AgentConfig } from '@aglit-ai/types';
import { MERIDIAN_LUCAS_AGENT } from './lucas-meridian-agent.js';

export * from './lucas-meridian-agent.js';

export const MERIDIAN_AGENTS: AgentConfig[] = [MERIDIAN_LUCAS_AGENT];
