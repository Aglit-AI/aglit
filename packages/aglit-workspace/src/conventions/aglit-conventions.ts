import type { AglitRepoConventions } from '@aglit-ai/template-workspace';

export const AGLIT_AGLIT_CONVENTIONS: AglitRepoConventions = {
  packageSlug: 'aglit-workspace',
  packageDisplayName: 'Aglit Internal Package',
  requiredFolders: ['agents', 'tasks', 'tools', 'profiles', 'conventions'],
  namingRules: [
    'Use aglit-prefixed stable IDs for all resources (agents, tasks, and profiles).',
    'Low-risk root tasks should have explicit outcome-focused names (designer, desktop app release, marketing video).',
    'High-risk agent IDs should clearly indicate restricted purpose (cloudflare, reddit).',
    'Engineering agent prompts should include the primary codebase path (~/Projects/aglit-ai).',
  ],
  securityRules: [
    'Security split is mandatory: low-risk automations run as root-agent tasks; high-risk external surfaces run as isolated agents.',
    'Only Cloudflare and Reddit workflows are isolated agents in this package due prompt-injection risk.',
    'High-risk agents must run with strict domain allowlists plus containerized terminal profile restrictions.',
  ],
  taskRules: [
    'Root-agent data refresh tasks should default to on-demand unless explicitly requested otherwise.',
    'Root-agent non-data tasks should remain on-demand (trigger: []).',
    'Root-agent tasks should only cover low-risk internal workflows; implementation tasks may target the Lucas engineering agent.',
    'Task instructions should include concrete completion criteria and output format.',
  ],
};
