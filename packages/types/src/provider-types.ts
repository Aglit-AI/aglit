// Import from generated schemas (SSOT) - exported via tool-schemas in index.ts
import type { Provider, ProviderModelSettings } from './generated/tool-schemas';

// Re-export for backwards compatibility with direct imports from provider-types
export type { Provider, ProviderModelSettings };

export interface ProviderModelInfo {
  id: string;
  name: string;
  supportsVision?: boolean;
  isDefault?: boolean;
  isDefaultVision?: boolean;
}

/**
 * Supported models for each provider.
 * Models marked with supportsVision: true can be used for vision tasks.
 */
export const PROVIDER_MODELS: Record<Provider, ProviderModelInfo[]> = {
  claude: [
    { id: 'claude-opus-4-5', name: 'claude-opus-4-5', supportsVision: true },
    { id: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5', supportsVision: true, isDefault: true },
    { id: 'claude-haiku-4-5', name: 'claude-haiku-4-5', supportsVision: true },
  ],
  codex: [
    { id: 'gpt-5.2-codex', name: 'gpt-5.2-codex', supportsVision: false, isDefault: true },
    { id: 'gpt-5.1-codex-max', name: 'gpt-5.1-codex-max', supportsVision: false },
    { id: 'gpt-5.1-codex', name: 'gpt-5.1-codex', supportsVision: false },
    {
      id: 'gpt-5.1-codex-mini',
      name: 'gpt-5.1-codex-mini',
      supportsVision: false,
    },
    { id: 'gpt-5.1', name: 'gpt-5.1', supportsVision: false },
  ],
  gemini: [
    // { id: 'gemini-3-pro', name: 'gemini-3-pro', supportsVision: true, isDefault: true, },
    { id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', supportsVision: true, isDefault: true },
    {
      id: 'gemini-2.5-flash',
      name: 'gemini-2.5-flash',
      supportsVision: true,
      isDefaultVision: true,
    },
    { id: 'gemini-2.5-flash-lite', name: 'gemini-2.5-flash-lite', supportsVision: true },
  ],
  qwen: [
    { id: 'coder-model', name: 'coder-model', supportsVision: false, isDefault: true },
    { id: 'vision-model', name: 'vision-model', supportsVision: true },
  ],
  mock: [{ id: 'mock-model', name: 'mock-model', supportsVision: true, isDefault: true }],
};

// =============================================================================
// TTS (Text-to-Speech) Provider Types
// =============================================================================

export type TTSProvider = 'kokoro';

export interface TTSModelInfo {
  id: string;
  name: string;
  voices?: string[];
  isDefault?: boolean;
}

export const TTS_MODELS: Record<TTSProvider, TTSModelInfo[]> = {
  kokoro: [
    {
      id: 'kokoro-v1.0',
      name: 'Kokoro v1.0',
      voices: ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'am_adam', 'am_michael'],
      isDefault: true,
    },
  ],
};

export function getTTSModels(provider: TTSProvider): TTSModelInfo[] {
  return TTS_MODELS[provider] ?? [];
}

export function getDefaultTTSModel(provider: TTSProvider): TTSModelInfo | undefined {
  const models = getTTSModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}

// =============================================================================
// STT (Speech-to-Text) Provider Types
// =============================================================================

export type STTProvider = 'whisper';

export interface STTModelInfo {
  id: string;
  name: string;
  isDefault?: boolean;
}

export const STT_MODELS: Record<STTProvider, STTModelInfo[]> = {
  whisper: [
    { id: 'base', name: 'Whisper Base', isDefault: true },
    { id: 'small', name: 'Whisper Small' },
    { id: 'medium', name: 'Whisper Medium' },
    { id: 'large-v3', name: 'Whisper Large v3' },
  ],
};

export function getSTTModels(provider: STTProvider): STTModelInfo[] {
  return STT_MODELS[provider] ?? [];
}

export function getDefaultSTTModel(provider: STTProvider): STTModelInfo | undefined {
  const models = getSTTModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}

// =============================================================================
// Avatar Model Types
// =============================================================================

export interface AvatarModelInfo {
  id: string;
  name: string;
  path: string;
  thumbnail?: string;
  isDefault?: boolean;
}

export interface AvatarSceneInfo {
  id: string;
  name: string;
  isDefault?: boolean;
}

export const AVATAR_MODELS: AvatarModelInfo[] = [
  { id: 'aglit', name: 'Aglit', path: '/models/aglit.vrm', isDefault: true },
  // Mini avatar from: https://booth.pm/en/items/4188754
  // License permits commercial use per terms:
  // 【 OK / 許可 】
  // ・色の変更や模様の書き込みなど、データ改変
  // ・動画、配信、VirtualCast、VRchat、clusterなどでの使用
  // ・商用利用（ご連絡をいただけると嬉しいです）
  { id: 'mini', name: 'Mini', path: '/models/MINI.vrm' },
];

export const AVATAR_SCENES: AvatarSceneInfo[] = [
  { id: 'office-anime', name: 'Office (Anime)', isDefault: true },
];

export function getAvatarModel(id: string | null | undefined): AvatarModelInfo | undefined {
  if (!id) return AVATAR_MODELS.find(m => m.isDefault);
  return AVATAR_MODELS.find(m => m.id === id);
}

export function getDefaultAvatarModel(): AvatarModelInfo {
  return AVATAR_MODELS.find(m => m.isDefault) ?? AVATAR_MODELS[0];
}

export function getAvatarScene(id: string | null | undefined): AvatarSceneInfo | undefined {
  if (!id) return AVATAR_SCENES.find(scene => scene.isDefault);
  return AVATAR_SCENES.find(scene => scene.id === id);
}

export function getDefaultAvatarScene(): AvatarSceneInfo {
  return AVATAR_SCENES.find(scene => scene.isDefault) ?? AVATAR_SCENES[0];
}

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
 * Get the default model for a provider
 */
export function getDefaultModel(
  provider: Provider | null | undefined
): ProviderModelInfo | undefined {
  const models = getProviderModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}

/**
 * Get models that support vision for a provider
 */
export function getVisionModels(provider: Provider | null | undefined): ProviderModelInfo[] {
  return getProviderModels(provider).filter(m => m.supportsVision);
}

/**
 * Get the default vision model for a provider
 */
export function getDefaultVisionModel(
  provider: Provider | null | undefined
): ProviderModelInfo | undefined {
  const visionModels = getVisionModels(provider);
  // First try to find a vision model explicitly marked as default for vision
  const explicitDefaultVision = visionModels.find(m => m.isDefaultVision);
  if (explicitDefaultVision) return explicitDefaultVision;
  // Then try to find a vision model marked as default
  const defaultVision = visionModels.find(m => m.isDefault);
  if (defaultVision) return defaultVision;
  // Otherwise, check if the provider's default model supports vision
  const defaultModel = getDefaultModel(provider);
  if (defaultModel?.supportsVision) return defaultModel;
  // Fall back to first vision model
  return visionModels[0];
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
