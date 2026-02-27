import type { AglitRepoConventions } from '../types';

export const TEMPLATE_AGLIT_CONVENTIONS: AglitRepoConventions = {
  packageSlug: 'template-aglit',
  packageDisplayName: 'Template Aglit Package',
  requiredFolders: ['agents', 'tasks', 'tools', 'profiles', 'conventions'],
  namingRules: [
    'Repository name should follow <company>-aglit (example: coinbase-aglit).',
    'All resource IDs should be kebab-case and company-prefixed when practical.',
    'Task IDs should be stable and not include timestamps.',
  ],
  securityRules: [
    'Every agent should reference explicit browser + container + desktop profiles.',
    'Prefer allowlists (domains, commands, directories) over broad wildcard access.',
    'Keep custom tool access scoped to the minimum set needed for that agent.',
  ],
  taskRules: [
    'Default task mode is on-demand unless an explicit schedule is required.',
    'Use create-chat tasks first for multi-step operational playbooks.',
    'Attach clear acceptance criteria directly in each task message body.',
  ],
};
