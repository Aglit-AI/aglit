import type { AgentConfig, AgentExamplePhrase, AgentScenario, ToolId } from '@aglit-ai/types';

import { DefaultConfigurationService } from '../../default-configuration-service';
import { OSWORLD_BENCHMARK_PROMPTS, OSWORLD_STATS } from './osworld-benchmark-prompts';

export const ROOT_AGENT_ID = 'root-agent';

function getManagedRootAgent(): AgentConfig {
  const agent =
    (DefaultConfigurationService.getDefaultById('agents', ROOT_AGENT_ID) as AgentConfig | null) ??
    (DefaultConfigurationService.getDefaults('agents').find(
      candidate => candidate?.id === ROOT_AGENT_ID
    ) as AgentConfig | undefined);

  return (
    agent ?? {
      id: ROOT_AGENT_ID,
      name: 'Lucas',
      hidden: false,
      toolIds: [],
      systemPrompt: '',
      introductionPhrases: [],
      examplePhrases: [],
      fillerPhrases: ['Give me a second...'],
      queuedMessagePhrases: [],
    }
  );
}

export const ROOT_AGENT: AgentConfig = getManagedRootAgent();
export const ROOT_AGENT_TOOLS: ToolId[] = Array.from(ROOT_AGENT.toolIds ?? []);
export const ALL_ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = Array.from(
  ROOT_AGENT.examplePhrases ?? []
);
export const ROOT_AGENT_EXAMPLE_PHRASES = ALL_ROOT_AGENT_EXAMPLE_PHRASES;
export const ROOT_AGENT_SCENARIOS: AgentScenario[] = [];
export const ROOT_AGENT_FILLER_PHRASES: string[] = Array.from(ROOT_AGENT.fillerPhrases ?? []);
export const ROOT_AGENT_QUEUED_MESSAGE_PHRASES: string[] = Array.from(
  ROOT_AGENT.queuedMessagePhrases ?? []
);
export const ROOT_AGENT_INTRODUCTION_PHRASES: string[] = Array.from(
  ROOT_AGENT.introductionPhrases ?? []
);
export const BASE_SYSTEM_PROMPT = ROOT_AGENT.systemPrompt ?? '';
export const COMBINED_SYSTEM_PROMPT = BASE_SYSTEM_PROMPT;

export { OSWORLD_BENCHMARK_PROMPTS, OSWORLD_STATS };
