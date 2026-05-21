import type { AglitRepoConventions } from '@aglit-ai/template-workspace';

export const AGLIT_AGLIT_CONVENTIONS: AglitRepoConventions = {
  packageSlug: 'aglit-workspace',
  packageDisplayName: 'Aglit Internal Package',
  requiredFolders: ['agents', 'tasks', 'tools', 'profiles', 'conventions'],
  namingRules: [
    'Use aglit-prefixed stable IDs for all resources (agents, tasks, and profiles).',
    'Root-agent tasks should have explicit outcome-focused names for smoke testing, computer setup, and account login.',
    'High-risk agent IDs should clearly indicate restricted purpose (cloudflare, reddit).',
    'Engineering agent prompts should include the primary codebase path (~/Projects/aglit-ai).',
  ],
  securityRules: [
    'Security split is mandatory: low-risk automations run as root-agent tasks; high-risk external surfaces run as isolated agents.',
    'Only Cloudflare and Reddit workflows are isolated agents in this package due prompt-injection risk.',
    'High-risk agents must run with strict domain allowlists plus containerized terminal profile restrictions.',
  ],
  taskRules: [
    'Root-agent setup and validation tasks should remain on-demand (trigger: []).',
    'Tasks that use account credentials must describe the credential source without exposing raw secrets.',
    'Tasks should store agent ownership in sequence.tool.config.agentId, not in runtime launch parameters.',
    'Task instructions should include concrete completion criteria and output format.',
  ],
};
