import type { AgentConfig, ToolId } from '@aglit-ai/types';

export const TEMPLATE_AGENT_PROFILE_IDS = {
  browserProfileId: 'browser-profile-template-restricted',
  terminalProfileId: 'terminal-profile-template-container',
  desktopAppProfileId: 'desktop-app-profile-template-browser-only',
} as const;

const TEMPLATE_AGENT_TOOL_IDS: ToolId[] = ['p1_custom', 'p1_browser', 'p1_terminal', 'p1_file'];

export const TEMPLATE_AGENT: AgentConfig = {
  id: 'template-agent',
  name: 'Template Ops Agent',
  shortDescription: 'Template agent showing recommended package wiring and security posture.',
  description:
    'Dummy starter agent. Replace this with your company-specific prompt, tools, and constraints.',
  systemPrompt: `You are a template operations agent. Follow strict sandbox rules.

- Use only approved domains and tools for this package.
- Prefer read-only checks before mutating actions.
- Report clear outcomes and next actions.`,
  toolIds: TEMPLATE_AGENT_TOOL_IDS,
  categories: ['Template'],
  securityConfig: {
    mode: 'real-machine',
    ...TEMPLATE_AGENT_PROFILE_IDS,
  },
  toolIdToAgentSpecificToolContext: {
    p1_custom: {
      customDescription:
        'Invoke only template-approved custom tools while validating package setup.',
      requires_approval: true,
    },
    p1_browser: {
      customDescription: 'Restrict browsing to the template browser profile allowlist.',
      requires_approval: true,
    },
    p1_terminal: {
      customDescription: 'Use the container profile for all terminal commands.',
      requires_approval: true,
    },
  },
  examplePhrases: [
    { phrase: 'Run a template health check and summarize any missing resources.' },
    { phrase: 'Verify this package only has access to its allowlisted domains.' },
  ],
};
