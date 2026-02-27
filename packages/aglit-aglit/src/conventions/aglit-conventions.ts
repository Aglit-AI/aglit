import type { AglitRepoConventions } from '@aglit-ai/template-aglit';

export const AGLIT_AGLIT_CONVENTIONS: AglitRepoConventions = {
  packageSlug: 'aglit-aglit',
  packageDisplayName: 'Aglit Internal Package',
  requiredFolders: ['agents', 'tasks', 'tools', 'profiles', 'conventions'],
  namingRules: [
    'Use aglit-prefixed stable IDs for all resources (agents, tasks, and profiles).',
    'Keep customer-facing task names explicit about outcome and verification steps.',
    'Create-chat tasks should target a specific agent_id and include completion criteria.',
  ],
  securityRules: [
    'Marketing and moderation agents must run with explicit browser and container profile IDs.',
    'Browser profiles should only allow required domains for each agent workflow.',
    'Container profiles should default to executionMode=container with restricted paths and commands.',
  ],
  taskRules: [
    'All operational tasks here are on-demand by default (trigger: []).',
    'Task instructions should include verification checkpoints and expected output format.',
    'Escalation actions (like Linear ticket creation) must be conditional and reasoned in output.',
  ],
};
