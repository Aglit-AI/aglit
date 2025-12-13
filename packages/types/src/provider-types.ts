export type Provider = 'claude' | 'codex' | 'gemini' | 'qwen' | 'mock';

export interface ProviderModelSettings {
  chatProvider?: Provider;
  chatModel?: string;
  visionProvider?: Provider;
  visionModel?: string;
}

export interface ProviderModelInfo {
  id: string;
  name: string;
  supportsVision?: boolean;
}

/**
 * Supported models for each provider.
 * Models marked with supportsVision: true can be used for vision tasks.
 */
export const PROVIDER_MODELS: Record<Provider, ProviderModelInfo[]> = {
  claude: [
    { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', supportsVision: true },
    { id: 'claude-opus-4-20250514', name: 'Claude Opus 4', supportsVision: true },
    { id: 'claude-3-7-sonnet-20250219', name: 'Claude 3.7 Sonnet', supportsVision: true },
    { id: 'claude-3-5-sonnet-20241022', name: 'Claude 3.5 Sonnet', supportsVision: true },
    { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku', supportsVision: true },
    { id: 'claude-3-opus-20240229', name: 'Claude 3 Opus', supportsVision: true },
  ],
  codex: [
    { id: 'o3', name: 'o3', supportsVision: true },
    { id: 'o4-mini', name: 'o4-mini', supportsVision: true },
    { id: 'gpt-4.1', name: 'GPT-4.1', supportsVision: true },
    { id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini', supportsVision: true },
    { id: 'gpt-4.1-nano', name: 'GPT-4.1 Nano', supportsVision: true },
    { id: 'gpt-4o', name: 'GPT-4o', supportsVision: true },
    { id: 'gpt-4o-mini', name: 'GPT-4o Mini', supportsVision: true },
  ],
  gemini: [
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', supportsVision: true },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', supportsVision: true },
    { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', supportsVision: true },
    { id: 'gemini-2.0-flash-lite', name: 'Gemini 2.0 Flash Lite', supportsVision: true },
    { id: 'gemini-1.5-pro', name: 'Gemini 1.5 Pro', supportsVision: true },
    { id: 'gemini-1.5-flash', name: 'Gemini 1.5 Flash', supportsVision: true },
  ],
  qwen: [
    { id: 'qwen-max', name: 'Qwen Max', supportsVision: true },
    { id: 'qwen-plus', name: 'Qwen Plus', supportsVision: true },
    { id: 'qwen-turbo', name: 'Qwen Turbo', supportsVision: true },
    { id: 'qwen2.5-coder-32b', name: 'Qwen 2.5 Coder 32B', supportsVision: false },
    { id: 'qwen2.5-72b', name: 'Qwen 2.5 72B', supportsVision: true },
  ],
  mock: [{ id: 'mock-model', name: 'Mock Model', supportsVision: true }],
};

/**
 * Get the list of models for a provider
 */
export function getProviderModels(provider: Provider | null | undefined): ProviderModelInfo[] {
  if (!provider || !(provider in PROVIDER_MODELS)) {
    return [];
  }
  return PROVIDER_MODELS[provider];
}

/**
 * Get models that support vision for a provider
 */
export function getVisionModels(provider: Provider | null | undefined): ProviderModelInfo[] {
  return getProviderModels(provider).filter(m => m.supportsVision);
}

/**
 * Map of provider to their logo asset filename.
 * Consuming apps should resolve these filenames using their own asset utilities.
 */
export const PROVIDER_LOGO_FILES: Record<Provider, string> = {
  claude: 'anthropic.png',
  codex: 'chat-gpt.png',
  gemini: 'google.png',
  qwen: 'qwen.png',
  mock: 'logo.png',
};

/**
 * Get the logo filename for a provider
 */
export function getProviderLogoFile(provider: Provider | null | undefined): string {
  if (!provider || !(provider in PROVIDER_LOGO_FILES)) {
    return PROVIDER_LOGO_FILES.mock;
  }
  return PROVIDER_LOGO_FILES[provider];
}

export function normalizeProviderInput(value?: string | null): Provider | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'claude' || lower === 'anthropic') {
    return 'claude';
  }
  if (lower === 'codex' || lower === 'openai') {
    return 'codex';
  }
  if (lower === 'gemini') {
    return 'gemini';
  }
  if (lower === 'qwen' || lower === 'tongyi') {
    return 'qwen';
  }
  if (lower === 'mock') {
    return 'mock';
  }
  return null;
}

export function providerDisplayLabel(provider: Provider | null | undefined): string {
  if (!provider) {
    return 'Unknown';
  }
  switch (provider) {
    case 'codex':
      return 'OpenAI';
    case 'claude':
      return 'Anthropic';
    case 'gemini':
      return 'Google';
    case 'qwen':
      return 'Qwen';
    case 'mock':
      return 'Mock';
    default:
      return 'Unknown';
  }
}

export function normalizeSessionProvider(value?: string | null): Provider {
  return normalizeProviderInput(value) ?? 'gemini';
}
