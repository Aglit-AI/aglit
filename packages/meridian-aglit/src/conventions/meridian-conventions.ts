import type { AglitRepoConventions } from '@aglit-ai/template-aglit';

export const MERIDIAN_AGLIT_CONVENTIONS: AglitRepoConventions = {
  packageSlug: 'meridian-ai-aglit',
  packageDisplayName: 'Meridian Internal Package',
  requiredFolders: ['tasks', 'widgets', 'tools', 'conventions'],
  namingRules: [
    'Use meridian-prefixed stable IDs for tasks and widgets.',
    'Task names should clearly indicate whether they are validation or implementation flows.',
  ],
  securityRules: [
    'Root-agent tasks in this package should stay scoped to Meridian app validation and coding workflows.',
    'Do not fabricate test results; record blocked/error status when Meridian is unavailable.',
  ],
  taskRules: [
    'Smoke-test tasks must return concise markdown-table results and write widget data with p1_widget.',
    'Implementation tasks must wait for user feature direction before starting code changes.',
  ],
};
