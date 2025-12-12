export type Provider = 'claude' | 'codex' | 'gemini' | 'qwen' | 'mock';

export interface ProviderModelSettings {
  chatProvider?: Provider;
  chatModel?: string;
  visionProvider?: Provider;
  visionModel?: string;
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
