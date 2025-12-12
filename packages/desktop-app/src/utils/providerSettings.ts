import api from '../hooks/api';
import { normalizeProviderInput } from '@aglit-ai/types';

import { Provider } from '@aglit-ai/types';

interface ProviderSettings {
  provider: Provider;
  model: string | null;
}

const DEFAULT_PROVIDER: Provider = 'gemini';
const DEFAULT_MODEL_BY_PROVIDER: Record<Provider, string> = {
  claude: 'sonnet-4.5',
  codex: 'gpt-5.1-codex-mini',
  gemini: 'gemini-2.5-flash',
  qwen: 'coder-model',
  mock: 'mock-model',
};

export function getDefaultModelForProvider(provider?: Provider | null): string | null {
  if (!provider) return null;
  return DEFAULT_MODEL_BY_PROVIDER[provider] ?? null;
}
let lastProvider: Provider | null = null;

export async function fetchProviderSettings(): Promise<ProviderSettings> {
  try {
    const response = await api.call<{
      success: boolean;
      settings?: {
        provider?: string | null;
        llmProvider?: string | null;
        model?: string | null;
      };
    }>({
      method: 'GET',
      path: '/system/user-settings',
    });

    if (response?.success && response.settings) {
      const candidateProvider = response.settings.provider ?? response.settings.llmProvider ?? null;
      const normalized = normalizeProviderInput(candidateProvider) ?? DEFAULT_PROVIDER;
      let model =
        typeof response.settings.model === 'string' && response.settings.model.trim().length > 0
          ? response.settings.model.trim()
          : null;
      if (lastProvider && normalized !== lastProvider) {
        model = null;
      }
      lastProvider = normalized;
      const resolvedModel = model ?? getDefaultModelForProvider(normalized);

      return {
        provider: normalized,
        model: resolvedModel,
      };
    }
  } catch (error) {
    console.error('⚠️ Failed to fetch provider settings:', error);
  }

  return {
    provider: DEFAULT_PROVIDER,
    model: getDefaultModelForProvider(DEFAULT_PROVIDER),
  };
}
