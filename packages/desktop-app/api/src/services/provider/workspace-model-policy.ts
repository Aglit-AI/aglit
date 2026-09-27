import type { ModelPolicy, WorkspaceModelConfig } from '@aglit-ai/types';

export const DEFAULT_WORKSPACE_MODEL = 'gpt-5.6-sol';

export const resolveWorkspaceModelPolicy = (
  config: WorkspaceModelConfig | undefined,
  agentId: string,
  orgRole?: string | null,
  agentPolicy?: ModelPolicy,
  explicitPolicy?: ModelPolicy
): ModelPolicy & {
  model: string;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh';
} => ({
  model: orgRole === 'manager' ? 'gpt-6-sol' : DEFAULT_WORKSPACE_MODEL,
  reasoningEffort: orgRole === 'manager' ? 'high' : 'medium',
  ...config?.defaults,
  ...(orgRole === 'manager' ? config?.roleDefaults?.manager : config?.roleDefaults?.ic),
  ...agentPolicy,
  ...config?.agentOverrides?.[agentId],
  ...explicitPolicy,
});
