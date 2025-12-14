import { ProviderModelSettings, normalizeProviderInput, Provider } from '@aglit-ai/types';
import api from '../hooks/api';

type ProviderSettings = ProviderModelSettings & {
  chatProvider: Provider;
  chatModel?: string;
  visionProvider: Provider;
  visionModel?: string;
};

const DEFAULT_PROVIDER: Provider = 'gemini';
const DEFAULT_MODEL_BY_PROVIDER: Record<Provider, string> = {
  claude: 'claude-sonnet-4-5',
  codex: 'gpt-5.1-codex-mini',
  gemini: 'gemini-2.5-flash',
  qwen: 'coder-model',
  mock: 'mock-model',
};

export function getDefaultModelForProvider(provider?: Provider | null): string | undefined {
  if (!provider) return undefined;
  return DEFAULT_MODEL_BY_PROVIDER[provider];
}

const DEFAULT_VISION_MODEL_BY_PROVIDER: Partial<Record<Provider, string | null>> = {
  claude: 'claude-sonnet-4-5',
  gemini: 'gemini-2.5-flash',
  qwen: 'vision-model',
  codex: null,
};

export function providerSupportsVision(provider?: Provider | null): boolean {
  if (!provider) return false;
  return provider === 'claude' || provider === 'gemini' || provider === 'qwen';
}

export function getDefaultVisionModelForProvider(provider?: Provider | null): string | undefined {
  if (!provider || !providerSupportsVision(provider)) {
    return undefined;
  }
  const explicitDefault = DEFAULT_VISION_MODEL_BY_PROVIDER[provider];
  if (typeof explicitDefault !== 'undefined') {
    return explicitDefault ?? undefined;
  }
  return getDefaultModelForProvider(provider);
}

export function resolveVisionModelRecommendation(
  provider: Provider | null | undefined,
  model: string | null | undefined
): string | undefined {
  if (!providerSupportsVision(provider)) {
    return undefined;
  }
  if (provider === 'qwen') {
    return 'vision-model';
  }
  const trimmed = model?.trim();
  if (trimmed) {
    return trimmed;
  }
  return getDefaultVisionModelForProvider(provider);
}

export function modelSupportsVision(provider: Provider | null | undefined, model?: string | null) {
  if (!providerSupportsVision(provider)) {
    return false;
  }
  if (provider === 'qwen') {
    return (model ?? '').trim() === 'vision-model';
  }
  // Current Claude and Gemini SKUs in the UI support vision
  return true;
}

let lastProvider: Provider | null = null;
let lastVisionProvider: Provider | null = null;

export async function fetchProviderSettings(): Promise<ProviderSettings> {
  try {
    const response = await api.call<{
      success: boolean;
      settings?: {
        chatProvider?: string | null;
        chatModel?: string | null;
        visionProvider?: string | null;
        visionModel?: string | null;
      };
    }>({
      method: 'GET',
      path: '/system/user-settings',
    });

    if (response?.success && response.settings) {
      const candidateProvider = response.settings.chatProvider ?? null;
      const normalized = normalizeProviderInput(candidateProvider) ?? DEFAULT_PROVIDER;
      let model =
        typeof response.settings.chatModel === 'string' && response.settings.chatModel.trim().length > 0
          ? response.settings.chatModel.trim()
          : null;
      const visionProvider =
        typeof response.settings.visionProvider === 'string'
          ? normalizeProviderInput(response.settings.visionProvider)
          : null;
      let visionModel =
        typeof response.settings.visionModel === 'string' &&
        response.settings.visionModel.trim().length > 0
          ? response.settings.visionModel.trim()
          : null;

      if (lastProvider && normalized !== lastProvider) {
        model = null;
      }
      if (lastVisionProvider && visionProvider && visionProvider !== lastVisionProvider) {
        visionModel = null;
      }

      lastProvider = normalized;
      if (visionProvider) {
        lastVisionProvider = visionProvider;
      }

      const resolvedModel = model ?? getDefaultModelForProvider(normalized);
      const resolvedVisionProvider =
        visionProvider ??
        (providerSupportsVision(normalized) ? normalized : normalized);
      let resolvedVisionModel =
        visionModel ?? getDefaultVisionModelForProvider(resolvedVisionProvider);
      if (
        resolvedVisionProvider &&
        resolvedVisionProvider !== normalized &&
        resolvedVisionModel &&
        resolvedVisionModel === (visionModel ?? model ?? resolvedModel ?? null)
      ) {
        resolvedVisionModel = getDefaultVisionModelForProvider(resolvedVisionProvider);
      }
      if (resolvedVisionProvider && resolvedVisionModel) {
        const supported = modelSupportsVision(resolvedVisionProvider, resolvedVisionModel);
        if (!supported) {
          resolvedVisionModel = getDefaultVisionModelForProvider(resolvedVisionProvider);
        }
      }

      return {
        chatProvider: normalized,
        chatModel: resolvedModel ?? undefined,
        visionProvider: resolvedVisionProvider ?? normalized,
        visionModel: resolvedVisionModel ?? undefined,
      };
    }
  } catch (error) {
    console.error('⚠️ Failed to fetch provider settings:', error);
  }

  return {
    chatProvider: DEFAULT_PROVIDER,
    chatModel: getDefaultModelForProvider(DEFAULT_PROVIDER) ?? undefined,
    visionProvider: DEFAULT_PROVIDER,
    visionModel: getDefaultVisionModelForProvider(DEFAULT_PROVIDER) ?? undefined,
  };
}
