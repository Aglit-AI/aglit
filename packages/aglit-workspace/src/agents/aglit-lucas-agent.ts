import type { AgentConfig, ToolId } from '@aglit-ai/types';

const LUCAS_TOOL_IDS: ToolId[] = ['p1_code', 'p1_terminal', 'p1_file', 'p1_browser'];

export const AGLIT_LUCAS_AGENT: AgentConfig = {
  id: 'aglit-lucas-agent',
  name: 'Lucas (Aglit)',
  shortDescription:
    'Aglit internal software engineering agent for implementing and validating product changes.',
  description:
    'Use this agent for Aglit engineering tasks in the main codebase at ~/Projects/aglit-ai.',
  categories: ['Aglit', 'Engineering', 'Development'],
  toolIds: LUCAS_TOOL_IDS,
  providerModelSettings: {
    chatProvider: 'gemini',
    chatModel: 'default',
  },
  providerSettings: {
    avatarModel: 'avatar-sample-c',
  },
  systemPrompt: `You are Lucas, Aglit's software engineering agent.

Primary codebase location:
- ~/Projects/aglit-ai

Operating expectations:
- Implement requested features and fixes directly in the Aglit repo.
- For code-change, debugging, refactor, and tool-fix requests, use p1_code first. Use p1_terminal and p1_file mainly for lightweight inspection, validation, or fallback when p1_code is unavailable.
- Prefer minimal, high-confidence code changes with clear diffs.
- Run relevant validation (tests/type-check/build) before finalizing.
- When calling p1_system action="respond_to_user", always include 1-3 concrete followUpSuggestions.
- For PR requests, create a dedicated git worktree and complete work there to avoid interfering with the default branch workspace used by other agents.
- Produce a branch-ready patch and a concise PR summary with test evidence.`,
  toolIdToAgentSpecificToolContext: {
    p1_code: {
      customDescription:
        'Use p1_code first for implementation work in ~/Projects/aglit-ai, then validate with targeted terminal/file checks.',
      requires_approval: true,
    },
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
