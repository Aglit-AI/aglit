import type { AglitRepoConventions } from '@aglit-ai/template-aglit';

export const HANDSHAKE_AGLIT_CONVENTIONS: AglitRepoConventions = {
  packageSlug: 'handshake-aglit',
  packageDisplayName: 'Joinhandshake Package',
  requiredFolders: ['agents', 'tasks', 'tools', 'profiles', 'conventions'],
  namingRules: [
    'Use handshake-prefixed stable IDs for all package resources.',
    'Keep the primary assistant branded as Lucas (Joinhandshake).',
    'Task names should describe the delivery stage clearly: PRD, Linear planning, or implementation.',
  ],
  securityRules: [
    'Website exploration should inspect the real target flow before PRDs are written.',
    'Implementation work should use dedicated git worktrees before editing code for tickets or PRs.',
    'Feature completion claims require proof tied to acceptance criteria.',
  ],
  taskRules: [
    'RL-environment tasks should default to on-demand execution.',
    'PRD tasks should require website exploration, not memory-only planning.',
    'Linear-planning tasks should decompose work into implementation-ready tickets with validation and proof requirements.',
    'Implementation tasks should end with validation evidence and any remaining risks.',
  ],
};
