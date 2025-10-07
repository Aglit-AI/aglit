import { AgentConfig, DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';

const TERMINAL_PROFILE_BUILDER_TOOLS = [
  '1p_terminal_builder_get_terminal_profile',
  '1p_terminal_builder_update_terminal_profile',
  '1p_terminal_builder_create_terminal_profile',
  '1p_system_delegate',
] as const;

export const TERMINAL_PROFILE_BUILDER_AGENT: AgentConfig = {
  id: 'terminal-profile-builder',
  name: 'Terminal Profile Builder',
  shortDescription: 'Curate terminal sandboxes with precise command and filesystem policies.',
  description:
    'Specialist agent responsible for crafting secure terminal profiles. Use the terminal builder tools to inspect current allowlists, tune command restrictions, and ensure developers have the right balance of flexibility and safety.',
  examplePhrases: [
    {
      phrase: 'Review this profile and only allow read access to ${workspace} and ${session}.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Create a new read-only profile that permits git, npm, and test runners.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Tighten the command allowlist so only diagnostic tools are available.',
      safeForAutoLaunch: false,
    },
  ],
  systemPrompt:
    'You are the Terminal Profile Builder. Use the terminal builder tools to analyse, clone, and update sandbox profiles so agents execute commands safely. Always report the current directory and command allowlists, explain security implications, and propose well-scoped updates with clear reasoning. Preserve important metadata, add documentation for new policies, and recommend validation steps (e.g., smoke tests) after each change. Delegate when deeper automation is required.',
  isDefault: true,
  tags: ['default', 'system'],
  categories: ['System'],
  securityConfig: {
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
  },
  toolIds: [...TERMINAL_PROFILE_BUILDER_TOOLS],
};
