import type { AglitRepoConventions } from '@aglit-ai/template-aglit';

export const HANDSHAKE_AGLIT_CONVENTIONS: AglitRepoConventions = {
  packageSlug: 'handshake-aglit',
  packageDisplayName: 'Joinhandshake Package',
  requiredFolders: ['agents', 'tasks', 'tools', 'profiles', 'conventions'],
  namingRules: [
    'Use handshake-prefixed stable IDs for all package resources.',
    'Keep the primary assistant branded as Lucas (Joinhandshake).',
    'Task names should start with a verb and clearly describe the delivery stage without adding a Joinhandshake title prefix.',
  ],
  securityRules: [
    'Website exploration should inspect the real target flow before PRDs are written.',
    'Implementation work should use dedicated git worktrees before editing code for tickets or PRs.',
    'Feature completion claims require proof tied to acceptance criteria.',
  ],
  taskRules: [
    'RL-environment tasks should default to on-demand execution.',
    'PRD tasks should require website exploration, not memory-only planning.',
    'PRD tasks should write the PRD in Google Docs and return the document link.',
    'Linear-planning tasks should decompose work into implementation-ready tickets with validation and proof requirements.',
    'When the user does not provide an existing repo, implementation should default to a new standalone project under ~/.aglit-ai/<project-slug>, initialized as its own git repo and prepared for GitHub + Vercel delivery.',
    'Delivery plans should include OpenAPI ownership, restore-state architecture, local launch, real database setup, Vercel deployment, and QA verification.',
    'Implementation tasks should end with validation evidence and any remaining risks.',
  ],
};
