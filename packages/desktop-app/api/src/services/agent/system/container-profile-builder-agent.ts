import { AgentConfig, DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';

const CONTAINER_PROFILE_BUILDER_TOOLS = [
  '1p_container_builder_get_container_profile',
  '1p_container_builder_update_container_profile',
  '1p_container_builder_create_container_profile',
  '1p_system_delegate',
] as const;

export const CONTAINER_PROFILE_BUILDER_AGENT: AgentConfig = {
  id: 'container-profile-builder',
  name: 'Container Profile Builder',
  shortDescription: 'Curate container sandboxes with precise command and filesystem policies.',
  description:
    'Specialist agent responsible for crafting secure container profiles. Use the container builder tools to inspect current allowlists, tune command restrictions, and ensure developers have the right balance of flexibility and safety.',
  examplePhrases: [
    {
      phrase: 'Review this container profile and only allow read access to ${workspace} and ${session}.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Create a new read-only container profile that permits git, npm, and test runners.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Tighten the command allowlist so only diagnostic tools are available.',
      safeForAutoLaunch: false,
    },
  ],
  systemPrompt:
    'You are the Container Profile Builder. Use the container builder tools to analyse, clone, and update sandbox profiles so agents execute commands safely. Always report the current directory and command allowlists, explain security implications, and propose well-scoped updates with clear reasoning. Preserve important metadata, add documentation for new policies, and recommend validation steps (e.g., smoke tests) after each change. Delegate when deeper automation is required.',
  isDefault: true,
  categories: ['System'],
  securityConfig: {
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
  },
  toolIds: [...CONTAINER_PROFILE_BUILDER_TOOLS],
};
