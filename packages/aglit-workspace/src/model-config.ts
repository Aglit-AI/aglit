import type { WorkspaceModelConfig } from '@aglit-ai/types';

/** Workspace-owned Codex model defaults shared by all employees. */
export const AGLIT_MODEL_CONFIG: WorkspaceModelConfig = {
  defaults: {
    model: 'gpt-6.1-sol',
    reasoningEffort: 'medium',
  },
  roleDefaults: {
    ic: { model: 'gpt-6.1-sol', reasoningEffort: 'medium' },
    manager: { model: 'gpt-6.1-sol', reasoningEffort: 'medium' },
  },
};
