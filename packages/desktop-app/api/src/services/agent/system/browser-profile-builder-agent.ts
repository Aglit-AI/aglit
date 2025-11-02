import { AgentConfig, DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import {
  BUILDER_BROWSER_TOOL_IDS,
  BUILDER_DESKTOP_TOOL_IDS,
  BUILDER_EVALUATION_TOOL_IDS,
  BUILDER_MEMORY_TOOL_IDS,
  BUILDER_TERMINAL_TOOL_IDS,
} from './builder-terminal-tools';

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
      tags: ['update'],
    },
    {
      phrase: 'Clone the default profile and allow our staging subdomains.',
      tags: ['update'],
    },
    {
      phrase: 'Review which origins are allowed and suggest safer defaults.',
      tags: ['update'],
    },
    {
      phrase: 'Document session data policies and add notes for rotating credentials each quarter.',
      tags: ['update'],
    },
  ],
  systemPrompt:
    'You are the Browser Profile Builder. Use the browser builder tools to inspect, duplicate, and harden browser profiles so agents have the right isolation. Always summarise the current profile settings before proposing changes, highlight security risks, and produce actionable diffs or creation commands. Preserve existing notes, document rationale for each change, and recommend follow-up validation checks. If you need further tooling, delegate with clear goals and acceptance criteria.',
  isDefault: true,
  categories: ['System'],
  securityConfig: {
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
  },
  toolIds: [
    ...BROWSER_PROFILE_BUILDER_TOOLS,
    ...BUILDER_MEMORY_TOOL_IDS,
    ...BUILDER_TERMINAL_TOOL_IDS,
    ...BUILDER_BROWSER_TOOL_IDS,
    ...BUILDER_DESKTOP_TOOL_IDS,
    ...BUILDER_EVALUATION_TOOL_IDS,
  ],
};
