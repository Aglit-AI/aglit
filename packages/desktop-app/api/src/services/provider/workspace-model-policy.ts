import type { ModelPolicy, WorkspaceModelConfig } from '@aglit-ai/types';

export const DEFAULT_WORKSPACE_MODEL = 'gpt-6.1-sol';

export const resolveWorkspaceModelPolicy = (
  config: WorkspaceModelConfig | undefined,
  employeeId: string,
  orgRole?: string | null,
  agentPolicy?: ModelPolicy,
  explicitPolicy?: ModelPolicy
): ModelPolicy & {
  model: string;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh';
} => ({
  model: DEFAULT_WORKSPACE_MODEL,
  reasoningEffort: 'medium',
  ...config?.defaults,
  ...(orgRole === 'manager' ? config?.roleDefaults?.manager : config?.roleDefaults?.ic),
  ...agentPolicy,
  ...config?.agentOverrides?.[employeeId],
  ...explicitPolicy,
});
