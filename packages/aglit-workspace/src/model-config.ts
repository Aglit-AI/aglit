import type { WorkspaceModelConfig } from '@aglit-ai/types';

/** Workspace-owned Codex model defaults shared by all employees. */
export const AGLIT_MODEL_CONFIG: WorkspaceModelConfig = {
  defaults: {
    model: 'gpt-5.6-sol',
    reasoningEffort: 'medium',
  },
  roleDefaults: {
    ic: { model: 'gpt-5.6-sol', reasoningEffort: 'medium' },
    manager: { model: 'gpt-5.6-sol', reasoningEffort: 'medium' },
  },
};
