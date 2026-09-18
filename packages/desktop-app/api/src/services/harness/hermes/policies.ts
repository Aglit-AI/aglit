import type { HarnessModelPolicy, WorkspaceHarnessConfig } from '@aglit-ai/types';

export const DEFAULT_HERMES_MODEL = 'gpt-5.6-sol';

/** Hermes model identifiers belong to the gateway, not a native CLI's model allowlist. */
export const resolveHermesSelectedModel = (
  policyModel: string,
  ...selections: unknown[]
): string => {
  for (const selection of selections) {
    if (typeof selection !== 'string') continue;
    const model = selection.trim();
    if (model && !['auto', 'smart-auto'].includes(model.toLowerCase())) return model;
  }
  return policyModel && !['auto', 'smart-auto'].includes(policyModel.toLowerCase())
    ? policyModel
    : DEFAULT_HERMES_MODEL;
};

export const resolveHermesModelPolicy = (
  config: WorkspaceHarnessConfig | undefined,
  agentId: string,
  orgRole?: string | null,
  agentPolicy?: HarnessModelPolicy,
  explicitPolicy?: HarnessModelPolicy
): HarnessModelPolicy & {
  model: string;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh';
  format: 'responses' | 'chat_completions';
} => ({
  model: DEFAULT_HERMES_MODEL,
  reasoningEffort: 'low',
  format: 'responses',
  provider: 'openai-codex',
  ...config?.defaults,
  ...(orgRole === 'manager' ? config?.roleDefaults?.manager : config?.roleDefaults?.ic),
  ...agentPolicy,
  ...config?.agentOverrides?.[agentId],
  ...explicitPolicy,
});
