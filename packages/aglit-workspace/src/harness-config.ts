import type { WorkspaceHarnessConfig } from '@aglit-ai/types';

/** Workspace-owned Codex model defaults shared by all employees. */
export const AGLIT_HARNESS_CONFIG: WorkspaceHarnessConfig = {
  id: 'codex',
  defaults: {
    model: 'gpt-5.6-sol',
    reasoningEffort: 'low',
    format: 'responses',
    provider: 'openai-codex',
  },
  roleDefaults: {
    ic: { model: 'gpt-5.6-sol', reasoningEffort: 'low' },
    manager: { model: 'gpt-5.6-sol', reasoningEffort: 'high' },
  },
};
