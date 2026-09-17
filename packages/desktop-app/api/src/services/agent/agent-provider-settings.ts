import { DEFAULT_CHAT_PROVIDER, type AgentConfig } from '@aglit-ai/types';

export interface ResolvedAgentProviderSettings {
  chatProvider: string | null;
  chatModel: string | null;
  visionProvider: string | null;
  visionModel: string | null;
}

const normalizeSetting = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export function resolveAgentProviderSettings(
  agentConfig?: AgentConfig | null
): ResolvedAgentProviderSettings {
  const providerSettings = agentConfig?.providerSettings;
  const providerModelSettings = agentConfig?.providerModelSettings;

  const chatProvider =
    normalizeSetting(providerSettings?.chatProvider) ??
    normalizeSetting(providerModelSettings?.chatProvider) ??
    DEFAULT_CHAT_PROVIDER;
  const chatModel =
    normalizeSetting(providerSettings?.chatModel) ??
    normalizeSetting(providerModelSettings?.chatModel);
  const visionProvider =
    normalizeSetting(providerSettings?.visionProvider) ??
    normalizeSetting(providerModelSettings?.visionProvider) ??
    chatProvider;
  const visionModel =
    normalizeSetting(providerSettings?.visionModel) ??
    normalizeSetting(providerModelSettings?.visionModel) ??
    chatModel;

  return {
    chatProvider,
    chatModel,
    visionProvider,
    visionModel,
  };
}
