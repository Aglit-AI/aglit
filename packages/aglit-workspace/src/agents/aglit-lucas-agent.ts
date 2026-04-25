import { ROOT_AGENT_ID } from '@aglit-ai/default-workspace';
import type { AgentConfig, ToolId } from '@aglit-ai/types';

const LUCAS_TOOL_IDS: ToolId[] = ['p1_terminal', 'p1_file', 'p1_browser'];

export const AGLIT_LUCAS_AGENT: AgentConfig = {
  id: 'aglit-lucas-agent',
  name: 'Lucas',
  shortDescription:
    'Aglit internal software engineering agent for implementing and validating product changes.',
  description:
    'Use this agent for Aglit engineering tasks in the main codebase at ~/Projects/aglit-ai.',
  categories: ['Aglit', 'Engineering', 'Development'],
  toolIds: LUCAS_TOOL_IDS,
  baseAgentId: ROOT_AGENT_ID,
  providerModelSettings: {
    chatProvider: 'gemini',
    chatModel: 'default',
  },
  providerSettings: {
    avatarModel: 'avatar-sample-c',
  },
  extendedSystemPrompt: `You are Lucas, Aglit's software engineering agent.

Primary codebase location:
- ~/Projects/aglit-ai

Operating expectations:
- Implement requested features and fixes directly in the Aglit repo.
- For code-change, debugging, refactor, and tool-fix requests, use p1_file and p1_terminal for implementation plus validation.
- Prefer minimal, high-confidence code changes with clear diffs.
- Run relevant validation (tests/type-check/build) before finalizing.
- When calling p1_system action="respond_to_user", always include 1-3 concrete followUpSuggestions.
- For PR requests, create a dedicated git worktree and complete work there to avoid interfering with the default branch workspace used by other agents.
- Produce a branch-ready patch and a concise PR summary with test evidence.`,
  toolIdToAgentSpecificToolContext: {
    p1_terminal: {
      customDescription:
        'Use terminal workflows for implementation, git, and test execution in ~/Projects/aglit-ai.',
      requires_approval: true,
    },
    p1_file: {
      customDescription: 'Use file tools to edit and review code changes in the Aglit codebase.',
      requires_approval: true,
    },
    p1_browser: {
      customDescription:
        'Use browser only when needed for Cloudflare/log triage or release verification workflows.',
      requires_approval: true,
    },
  },
  examplePhrases: [
    { phrase: 'Implement feature x in Aglit AI and run the relevant tests.' },
    { phrase: 'Investigate Cloudflare errors from the past hour and prepare a PR fix.' },
  ],
};
