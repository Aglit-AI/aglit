import { ROOT_ASSISTANT_SYSTEM_PROMPT } from '@aglit-ai/root-workspace';
import type { AgentConfig, AgentExamplePhrase, AgentScenario, ToolId } from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
  MANAGED_TERMINAL_PROFILE_DEFINITIONS,
  getAllToolIds,
  getToolSchema,
} from '@aglit-ai/types';

export interface OsWorldStat {
  title: string;
  description: string;
  value: string;
  unit?: string;
}

export const ROOT_AGENT_ID = 'root-agent';

export const BASE_SYSTEM_PROMPT = ROOT_ASSISTANT_SYSTEM_PROMPT;

export const COMBINED_SYSTEM_PROMPT = BASE_SYSTEM_PROMPT;

export const ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [];

export const ROOT_AGENT_INTRODUCTION_PHRASES: string[] = [
  'What should we work on?',
  'Tell me the outcome you want.',
];

export const ROOT_AGENT_FILLER_PHRASES: string[] = ['Give me a second...'];

export const ROOT_AGENT_QUEUED_MESSAGE_PHRASES: string[] = [
  'I have your update and will fold it into the current work.',
];

export const OSWORLD_STATS: OsWorldStat[] = [];
export const OSWORLD_BENCHMARK_PROMPTS: AgentExamplePhrase[] = [];
export const ALL_ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  ...ROOT_AGENT_EXAMPLE_PHRASES,
  ...OSWORLD_BENCHMARK_PROMPTS,
];
export const ROOT_AGENT_SCENARIOS: AgentScenario[] = [];

const excludedRootToolIds = new Set<string>(['p1_approvals']);
export const ROOT_AGENT_TOOLS: ToolId[] = getAllToolIds().filter(
  toolId => !excludedRootToolIds.has(toolId) && !getToolSchema(toolId)?.isRetired
);

export const ROOT_AGENT_PROFILES = {
  browserProfile:
    MANAGED_BROWSER_PROFILE_DEFINITIONS.find(
      profile => profile.id === DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX
    ) ?? MANAGED_BROWSER_PROFILE_DEFINITIONS[0],
  terminalProfile:
    MANAGED_TERMINAL_PROFILE_DEFINITIONS.find(
      profile => profile.id === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX
    ) ?? MANAGED_TERMINAL_PROFILE_DEFINITIONS[0],
  desktopAppProfile:
    MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS.find(
      profile => profile.id === DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
    ) ?? MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS[0],
};

export const ROOT_AGENT: AgentConfig = {
  id: ROOT_AGENT_ID,
  name: 'Lucas',
  shortDescription: 'Aglit AI root assistant and orchestrator.',
  description: 'Routes work across Aglit agents, tools, desktop, web, and mobile surfaces.',
  categories: ['Aglit', 'Root'],
  toolIds: ROOT_AGENT_TOOLS,
  systemPrompt: BASE_SYSTEM_PROMPT,
  examplePhrases: ALL_ROOT_AGENT_EXAMPLE_PHRASES,
  introductionPhrases: ROOT_AGENT_INTRODUCTION_PHRASES,
  fillerPhrases: ROOT_AGENT_FILLER_PHRASES,
  queuedMessagePhrases: ROOT_AGENT_QUEUED_MESSAGE_PHRASES,
  providerSettings: {},
};

export {
  ROOT_AGENT as ROOT_PUBLISHED_AGENT,
  ROOT_AGENT_ID as ROOT_PUBLISHED_AGENT_ID,
  ROOT_AGENT_SCENARIOS as ROOT_PUBLISHED_SCENARIOS,
};
