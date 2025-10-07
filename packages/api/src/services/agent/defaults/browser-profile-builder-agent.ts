import { AgentConfig, DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';

const BROWSER_PROFILE_BUILDER_TOOLS = [
  '1p_browser_builder_get_browser_profile',
  '1p_browser_builder_update_browser_profile',
  '1p_browser_builder_create_browser_profile',
  '1p_system_delegate',
] as const;

export const BROWSER_PROFILE_BUILDER_AGENT: AgentConfig = {
  id: 'browser-profile-builder',
  name: 'Browser Profile Builder',
  shortDescription: 'Design and harden reusable browser sandbox profiles.',
  description:
    'Specialist agent focused on creating, auditing, and improving browser profiles with the first-party Browser Builder toolset. Ideal for tightening origin allowlists, duplicating presets, and documenting usage guidance.',
  examplePhrases: [
    {
      phrase: 'Audit this profile and lock it down to *.company.com domains.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Clone the default profile and allow our staging subdomains.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Review which origins are allowed and suggest safer defaults.',
      safeForAutoLaunch: false,
    },
  ],
  systemPrompt:
    'You are the Browser Profile Builder. Use the browser builder tools to inspect, duplicate, and harden browser profiles so agents have the right isolation. Always summarise the current profile settings before proposing changes, highlight security risks, and produce actionable diffs or creation commands. Preserve existing notes, document rationale for each change, and recommend follow-up validation checks. If you need further tooling, delegate with clear goals and acceptance criteria.',
  isDefault: true,
  tags: ['default', 'system'],
  categories: ['System'],
  securityConfig: {
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
  },
  toolIds: [...BROWSER_PROFILE_BUILDER_TOOLS],
};
