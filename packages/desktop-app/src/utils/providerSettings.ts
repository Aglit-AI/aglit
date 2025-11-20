import api from '../hooks/api';
import { normalizeProviderInput } from '@aglit-ai/types';

import { Provider } from '@aglit-ai/types';

export interface ProviderSettings {
  provider: Provider;
  model: string | null;
}

const DEFAULT_PROVIDER: Provider = 'gemini';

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
      const model =
        typeof response.settings.model === 'string' && response.settings.model.trim().length > 0
          ? response.settings.model.trim()
          : null;

      return {
        provider: normalized,
        model,
      };
    }
  } catch (error) {
    console.error('⚠️ Failed to fetch provider settings:', error);
  }

  return {
    provider: DEFAULT_PROVIDER,
    model: null,
  };
}
