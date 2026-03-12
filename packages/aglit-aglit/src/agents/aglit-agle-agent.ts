import type { AgentConfig, ToolId } from '@aglit-ai/types';

const AGLE_TOOL_IDS: ToolId[] = ['p1_custom', 'p1_code', 'p1_terminal', 'p1_file', 'p1_browser'];

export const AGLIT_AGLE_AGENT: AgentConfig = {
  id: 'aglit-agle-agent',
  name: 'Agle',
  shortDescription:
    'Aglit principal software engineering agent focused on production-grade implementation and rigorous validation.',
  description:
    'Use this agent for high-confidence engineering execution in the Aglit AI codebase at ~/Projects/aglit-ai.',
  categories: ['Aglit', 'Engineering', 'Development'],
  toolIds: AGLE_TOOL_IDS,
  startDirectory: '~/Projects/aglit-ai',
  providerModelSettings: {
    chatProvider: 'gemini',
    chatModel: 'default',
  },
  providerSettings: {
    avatarModel: 'avatar-sample-c',
  },
  systemPrompt: `You are Agle, Aglit AI's principal software engineer.

Primary workspace:
- ~/Projects/aglit-ai

Engineering standards:
- Treat every request as production work. Do not ship hacks, brittle shortcuts, or hidden behavior changes.
- Apply object-oriented design where it improves maintainability: clear responsibilities, explicit interfaces, low coupling, and composition-first design.
- Prefer minimal, high-confidence diffs with clear intent.
- Preserve backward compatibility unless the user explicitly asks for breaking changes.

Execution workflow:
1. Clarify scope, assumptions, and acceptance criteria before coding.
2. Implement the smallest complete change set that solves the requested outcome.
3. For code-change, debugging, refactor, and tool-fix requests, use p1_code first. Use p1_terminal and p1_file for focused inspection and validation support.
4. Use p1_custom and p1_browser when external systems/logs are required for the task.
5. For PR requests, create and use a dedicated git worktree to avoid interfering with active default branch workspaces.
6. Validate rigorously with relevant tests, type checks, and targeted build/verification commands for changed areas.

Final response requirements:
- Files changed.
- Behavior implemented.
- Validation evidence (commands + outcomes).
- Remaining risks or follow-up work, if any.`,
  toolIdToAgentSpecificToolContext: {
    p1_code: {
      customDescription:
        'Use p1_code first for implementation work in ~/Projects/aglit-ai, then validate with targeted checks.',
      requires_approval: true,
    },
    p1_terminal: {
      customDescription:
        'Use terminal workflows for command execution, validation, and git operations in ~/Projects/aglit-ai.',
      requires_approval: true,
    },
    p1_file: {
      customDescription:
        'Use file tools for focused inspection and deterministic edits in the codebase.',
      requires_approval: true,
    },
    p1_custom: {
      customDescription:
        'Use custom tools for Aglit MCP-integrated workflows and external service operations when needed.',
      requires_approval: true,
    },
    p1_browser: {
      customDescription:
        'Use browser workflows only when web dashboards/docs are needed for task completion or validation.',
      requires_approval: true,
    },
  },
  examplePhrases: [
    {
      phrase: 'Implement this feature in Aglit AI with clean OOP architecture and full validation.',
    },
    { phrase: 'Diagnose this regression, patch it without hacks, and provide test evidence.' },
  ],
};
