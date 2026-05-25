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
 * Sentinel selection value meaning "use the app-selected default model".
 * Stored in settings/UI state and resolved to a concrete model at runtime.
 */
export const PROVIDER_DEFAULT_MODEL_SELECTION = 'default';
export const DEFAULT_AGLIT_MODEL = 'gpt-5.5';
export const PROVIDER_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
export type ProviderReasoningEffort = (typeof PROVIDER_REASONING_EFFORTS)[number];

export function normalizeProviderReasoningEffort(
  value?: string | null
): ProviderReasoningEffort | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  return PROVIDER_REASONING_EFFORTS.includes(normalized as ProviderReasoningEffort)
    ? (normalized as ProviderReasoningEffort)
    : null;
}

export type AglitRouteTarget = Exclude<Provider, 'aglit' | 'mock' | 'custom'>;

export const AGLIT_ROUTABLE_PROVIDERS: AglitRouteTarget[] = [
  'claude',
  'codex',
  'gemini',
  'copilot',
  'qwen',
  'ollama',
];

export const DEFAULT_AGLIT_ROUTE_TARGETS: AglitRouteTarget[] = [
  'claude',
  'codex',
  'gemini',
  'copilot',
];

export function isAglitRouteTarget(
  provider: Provider | null | undefined
): provider is AglitRouteTarget {
  return Boolean(provider && AGLIT_ROUTABLE_PROVIDERS.includes(provider as AglitRouteTarget));
}

export function sanitizeAglitRouteTargets(
  value?: Iterable<Provider | string | null | undefined> | null
): AglitRouteTarget[] {
  if (!value) {
    return [...DEFAULT_AGLIT_ROUTE_TARGETS];
  }

  const normalized: AglitRouteTarget[] = [];
  const seen = new Set<AglitRouteTarget>();
  for (const entry of value) {
    const provider = normalizeProviderInput(typeof entry === 'string' ? entry : (entry ?? null));
    if (!isAglitRouteTarget(provider) || seen.has(provider)) {
      continue;
    }
    seen.add(provider);
    normalized.push(provider);
  }

  return normalized.length > 0 ? normalized : [...DEFAULT_AGLIT_ROUTE_TARGETS];
}

export function getAglitRouteTargets(
  settings?: Pick<ProviderModelSettings, 'aglitRouteTargets'> | null
): AglitRouteTarget[] {
  return sanitizeAglitRouteTargets(settings?.aglitRouteTargets ?? null);
}

/**
 * Supported models for each provider.
 * Models marked with supportsVision: true can be used for vision tasks.
 */
export const PROVIDER_MODELS: Record<Provider, ProviderModelInfo[]> = {
  aglit: [
    {
      id: 'smart-auto',
      name: 'Smart Auto',
      supportsVision: true,
    },
    { id: 'claude-opus-4-6', name: 'claude-opus-4-6', supportsVision: true },
    { id: 'claude-sonnet-4-6', name: 'claude-sonnet-4-6', supportsVision: true },
    { id: 'claude-haiku-4-6', name: 'claude-haiku-4-6', supportsVision: true },
    {
      id: DEFAULT_AGLIT_MODEL,
      name: DEFAULT_AGLIT_MODEL,
      supportsVision: true,
      isDefault: true,
      isDefaultVision: true,
    },
    { id: 'gpt-5.4', name: 'gpt-5.4', supportsVision: true },
    { id: 'gpt-5.3-codex', name: 'gpt-5.3-codex', supportsVision: true },
    { id: 'gpt-5.3-codex-spark', name: 'gpt-5.3-codex-spark', supportsVision: true },
    { id: 'gpt-5.1-codex-max', name: 'gpt-5.1-codex-max', supportsVision: true },
    { id: 'gpt-5.1-codex', name: 'gpt-5.1-codex', supportsVision: true },
    { id: 'gpt-5.1-codex-mini', name: 'gpt-5.1-codex-mini', supportsVision: true },
    { id: 'gpt-5.1', name: 'gpt-5.1', supportsVision: true },
    { id: 'gpt-5.2', name: 'gpt-5.2', supportsVision: false },
    { id: 'gpt-4.1', name: 'gpt-4.1', supportsVision: false },
    { id: 'gemini-3-flash-preview', name: 'gemini-3-flash-preview', supportsVision: true },
    { id: 'gemini-3-pro-preview', name: 'gemini-3-pro-preview', supportsVision: true },
    { id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', supportsVision: true },
    { id: 'gemini-2.5-flash', name: 'gemini-2.5-flash', supportsVision: true },
    { id: 'gemini-2.5-flash-lite', name: 'gemini-2.5-flash-lite', supportsVision: true },
    { id: 'claude-sonnet-4.5', name: 'claude-sonnet-4.5', supportsVision: false },
    { id: 'claude-sonnet-4.6', name: 'claude-sonnet-4.6', supportsVision: false },
    { id: 'claude-haiku-4.5', name: 'claude-haiku-4.5', supportsVision: false },
    { id: 'claude-opus-4.6', name: 'claude-opus-4.6', supportsVision: false },
    { id: 'coder-model', name: 'coder-model', supportsVision: false },
    { id: 'vision-model', name: 'vision-model', supportsVision: true },
    { id: 'qwen3.5:9b', name: 'Qwen3.5 9B', supportsVision: false },
    { id: 'qwen3:14b', name: 'Qwen3 14B', supportsVision: false },
    { id: 'qwen3:4b-instruct', name: 'Qwen3 4B Instruct', supportsVision: false },
    { id: 'llama3.3:latest', name: 'Llama 3.3', supportsVision: false },
    { id: 'llama3.2-vision:11b', name: 'Llama 3.2 Vision 11B', supportsVision: true },
    { id: 'mistral:latest', name: 'Mistral', supportsVision: false },
  ],
  claude: [
    { id: 'claude-opus-4-6', name: 'claude-opus-4-6', supportsVision: true },
    { id: 'claude-sonnet-4-6', name: 'claude-sonnet-4-6', supportsVision: true, isDefault: true },
    { id: 'claude-haiku-4-6', name: 'claude-haiku-4-6', supportsVision: true },
  ],
  codex: [
    {
      id: 'gpt-5.5',
      name: 'gpt-5.5',
      supportsVision: true,
      isDefault: true,
      isDefaultVision: true,
    },
    {
      id: 'gpt-5.4',
      name: 'gpt-5.4',
      supportsVision: true,
    },
    {
      id: 'gpt-5.3-codex',
      name: 'gpt-5.3-codex',
      supportsVision: true,
    },
    {
      id: 'gpt-5.3-codex-spark',
      name: 'gpt-5.3-codex-spark',
      supportsVision: true,
    },
    { id: 'gpt-5.1-codex-max', name: 'gpt-5.1-codex-max', supportsVision: true },
    { id: 'gpt-5.1-codex', name: 'gpt-5.1-codex', supportsVision: true },
    { id: 'gpt-5.1-codex-mini', name: 'gpt-5.1-codex-mini', supportsVision: true },
    { id: 'gpt-5.1', name: 'gpt-5.1', supportsVision: true },
  ],
  gemini: [
    {
      id: 'gemini-3-flash-preview',
      name: 'gemini-3-flash-preview',
      supportsVision: true,
      isDefault: true,
      isDefaultVision: true,
    },
    { id: 'gemini-3-pro-preview', name: 'gemini-3-pro-preview', supportsVision: true },
    { id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', supportsVision: true },
    {
      id: 'gemini-2.5-flash',
      name: 'gemini-2.5-flash',
      supportsVision: true,
    },
    { id: 'gemini-2.5-flash-lite', name: 'gemini-2.5-flash-lite', supportsVision: true },
  ],
  qwen: [
    { id: 'coder-model', name: 'coder-model', supportsVision: false, isDefault: true },
    { id: 'vision-model', name: 'vision-model', supportsVision: true },
  ],
  copilot: [
    {
      id: 'claude-sonnet-4.5',
      name: 'claude-sonnet-4.5',
      supportsVision: false,
      isDefault: true,
    },
    { id: 'claude-sonnet-4.6', name: 'claude-sonnet-4.6', supportsVision: false },
    { id: 'claude-haiku-4.5', name: 'claude-haiku-4.5', supportsVision: false },
    { id: 'claude-opus-4.6', name: 'claude-opus-4.6', supportsVision: false },
    { id: 'gemini-3-pro-preview', name: 'gemini-3-pro-preview', supportsVision: false },
    { id: 'gpt-5.4', name: 'gpt-5.4', supportsVision: false },
    { id: 'gpt-5.3-codex', name: 'gpt-5.3-codex', supportsVision: false },
    { id: 'gpt-5.2', name: 'gpt-5.2', supportsVision: false },
    { id: 'gpt-4.1', name: 'gpt-4.1', supportsVision: false },
  ],
  ollama: [
    { id: 'qwen3.5:9b', name: 'Qwen3.5 9B', supportsVision: false },
    { id: 'qwen3:14b', name: 'Qwen3 14B', supportsVision: false },
    { id: 'qwen3:4b-instruct', name: 'Qwen3 4B Instruct', supportsVision: false, isDefault: true },
    { id: 'llama3.3:latest', name: 'Llama 3.3', supportsVision: false },
    { id: 'llama3.2-vision:11b', name: 'Llama 3.2 Vision 11B', supportsVision: true },
    { id: 'mistral:latest', name: 'Mistral', supportsVision: false },
  ],
  mock: [{ id: 'mock-model', name: 'mock-model', supportsVision: true, isDefault: true }],
  custom: [], // Custom endpoints define their own models
};

// =============================================================================
// Custom Model Provider Endpoint Configuration
// =============================================================================

/**
 * Transport configuration for custom model providers
 */
export type ModelProviderTransport =
  | { type: 'http'; baseUrl: string; headers?: { name: string; value: string }[]; timeout?: number }
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string };

/**
 * Authentication configuration for custom providers
 */
export interface ModelProviderAuth {
  type: 'none' | 'api_key' | 'oauth' | 'custom';
  apiKey?: string;
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  customFields?: Record<string, string>;
}

/**
 * Voice configuration for TTS providers
 */
export interface VoiceInfo {
  id: string;
  displayName?: string;
  gender?: 'male' | 'female' | 'neutral';
  languages?: string[];
  styles?: string[];
  previewUrl?: string;
  isDefault?: boolean;
}

/**
 * Base interface for custom model provider registration
 */
export interface CustomModelProvider {
  providerId: string;
  displayName: string;
  description?: string;
  iconUrl?: string;
  transport: ModelProviderTransport;
  auth?: ModelProviderAuth;
  isCustom: true;
}

/**
 * Custom TTS provider configuration
 */
export interface CustomTTSProvider extends CustomModelProvider {
  capability: 'tts';
  models: CustomTTSModelInfo[];
}

/**
 * Custom STT provider configuration
 */
export interface CustomSTTProvider extends CustomModelProvider {
  capability: 'stt';
  models: CustomSTTModelInfo[];
}

/**
 * Custom Vision provider configuration
 */
export interface CustomVisionProvider extends CustomModelProvider {
  capability: 'vision';
  models: CustomVisionModelInfo[];
}

/**
 * Custom Embedding provider configuration
 */
export interface CustomEmbeddingProvider extends CustomModelProvider {
  capability: 'embedding';
  models: CustomEmbeddingModelInfo[];
}

/**
 * Union of all custom provider types
 */
export type CustomProvider =
  | CustomTTSProvider
  | CustomSTTProvider
  | CustomVisionProvider
  | CustomEmbeddingProvider;

/**
 * Custom TTS model info
 */
export interface CustomTTSModelInfo {
  id: string;
  displayName?: string;
  voices?: VoiceInfo[];
  supportedFormats?: ('wav' | 'mp3' | 'ogg' | 'flac' | 'pcm')[];
  supportedSampleRates?: number[];
  supportsSSML?: boolean;
  supportsStreaming?: boolean;
  maxTextLength?: number;
  isDefault?: boolean;
}

/**
 * Custom STT model info
 */
export interface CustomSTTModelInfo {
  id: string;
  displayName?: string;
  languages?: string[];
  supportsDiarization?: boolean;
  supportsTimestamps?: boolean;
  supportsStreaming?: boolean;
  supportedFormats?: ('wav' | 'mp3' | 'webm' | 'ogg' | 'flac' | 'm4a')[];
  maxDurationSeconds?: number;
  isDefault?: boolean;
}

/**
 * Custom Vision model info
 */
export interface CustomVisionModelInfo {
  id: string;
  displayName?: string;
  supportedTasks?: ('describe' | 'ocr' | 'detect' | 'classify' | 'segment' | 'custom')[];
  supportedFormats?: ('jpeg' | 'png' | 'gif' | 'webp' | 'bmp')[];
  maxImageSize?: number;
  maxImages?: number;
  supportsBase64?: boolean;
  supportsUrl?: boolean;
  isDefault?: boolean;
}

/**
 * Custom Embedding model info
 */
export interface CustomEmbeddingModelInfo {
  id: string;
  displayName?: string;
  dimensions: number;
  inputTypes?: ('text' | 'image' | 'audio')[];
  maxInputLength?: number;
  isDefault?: boolean;
}

// =============================================================================
// TTS (Text-to-Speech) Provider Types
// =============================================================================

/**
 * Built-in TTS providers + custom
 */
export type TTSProvider = 'cartesia' | 'custom';

export interface TTSModelInfo {
  id: string;
  name: string;
  voices?: string[];
  isDefault?: boolean;
}

/** Cartesia voice-agent presets recommended for stable conversational assistants. */
export const CARTESIA_VOICE_AGENT_VOICE_IDS = {
  feminine: 'f786b574-daa5-4673-aa0c-cbe3e8534c02',
  masculine: '228fca29-3a0a-435c-8728-5cb483251068',
} as const;

export const TTS_MODELS: Record<Exclude<TTSProvider, 'custom'>, TTSModelInfo[]> = {
  cartesia: [
    {
      id: 'sonic-3.5',
      name: 'Cartesia Sonic 3.5',
      voices: [
        CARTESIA_VOICE_AGENT_VOICE_IDS.feminine,
        CARTESIA_VOICE_AGENT_VOICE_IDS.masculine,
      ],
      isDefault: true,
    },
  ],
};

export function getTTSModels(provider: TTSProvider): TTSModelInfo[] {
  if (provider === 'custom') return [];
  return TTS_MODELS[provider] ?? [];
}

export function getDefaultTTSModel(provider: TTSProvider): TTSModelInfo | undefined {
  const models = getTTSModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}

// =============================================================================
// STT (Speech-to-Text) Provider Types
// =============================================================================

/**
 * Built-in STT providers + custom
 */
export type STTProvider = 'cartesia' | 'custom';

export interface STTModelInfo {
  id: string;
  name: string;
  isDefault?: boolean;
}

export const STT_MODELS: Record<Exclude<STTProvider, 'custom'>, STTModelInfo[]> = {
  cartesia: [
    { id: 'ink-whisper', name: 'Cartesia Ink Whisper', isDefault: true },
  ],
};

export function getSTTModels(provider: STTProvider): STTModelInfo[] {
  if (provider === 'custom') return [];
  return STT_MODELS[provider] ?? [];
}

export function getDefaultSTTModel(provider: STTProvider): STTModelInfo | undefined {
  const models = getSTTModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}

// =============================================================================
// Custom Endpoint Registry Types
// =============================================================================

/**
 * Capabilities supported by custom model endpoints
 */
export type EndpointCapability = 'chat' | 'vision' | 'tts' | 'stt' | 'embedding';

/**
 * A registered custom model endpoint
 */
export interface RegisteredEndpoint {
  /** Unique identifier for this endpoint registration */
  id: string;
  /** User-friendly name for this endpoint */
  name: string;
  /** Base URL of the endpoint (e.g., https://api.example.com) */
  endpointUrl: string;
  /** Capabilities this endpoint supports */
  capabilities: EndpointCapability[];
  /** Custom headers for authentication */
  headers: Array<{
    name: string;
    value: string;
    isSecret?: boolean;
  }>;
  /** Provider name returned from /v1/models */
  providerName?: string;
  /** Available models from this endpoint, keyed by capability */
  models?: {
    tts?: Array<{
      id: string;
      displayName?: string;
      voices?: Array<{ id: string; displayName?: string; gender?: string }>;
    }>;
    stt?: Array<{
      id: string;
      displayName?: string;
      languages?: string[];
    }>;
    vision?: Array<{
      id: string;
      displayName?: string;
    }>;
    chat?: Array<{
      id: string;
      displayName?: string;
    }>;
    embedding?: Array<{
      id: string;
      displayName?: string;
      dimensions?: number;
    }>;
  };
  /** Timestamp when this endpoint was added */
  createdAt: string;
  /** Timestamp when this endpoint was last verified */
  lastVerifiedAt?: string;
  /** Whether this endpoint is currently reachable */
  isHealthy?: boolean;
}

/**
 * Selected endpoint configuration for a capability
 */
export interface SelectedEndpointConfig {
  /** Type of provider: built-in or custom */
  type: 'builtin' | 'custom';
  /** For builtin: provider name (e.g., 'cartesia') */
  builtinProvider?: string;
  /** For custom: ID of the registered endpoint */
  endpointId?: string;
  /** Selected model ID */
  modelId?: string;
  /** Selected voice ID (TTS only) */
  voiceId?: string;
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
  /** Description of the avatar's appearance and personality */
  description?: string;
  /** Category of the avatar */
  category?: 'system' | 'user';
}

export interface AvatarSceneInfo {
  id: string;
  name: string;
  isDefault?: boolean;
}

// =============================================================================
// Avatar Constants
// =============================================================================

/** Avatar ID used by the root agent */
export const ROOT_AGENT_AVATAR_ID = 'aglit';
/** Default avatar ID for new agents */
export const DEFAULT_NEW_AGENT_AVATAR_ID = 'avatar-sample-a';
/** Default TTS voice ID for new agents */
export const DEFAULT_NEW_AGENT_VOICE_ID = CARTESIA_VOICE_AGENT_VOICE_IDS.feminine;

export const AVATAR_MODELS: AvatarModelInfo[] = [
  {
    id: 'aglit',
    name: 'Aglit',
    path: '/models/aglit.vrm',
    isDefault: false, // Root agent uses this, but not default for new agents
    description:
      'Primary Aglit assistant avatar with blue hair and white sweater. Professional and friendly appearance.',
    category: 'system',
  },
  // VRoid AvatarSample_A - CC0 licensed
  // Source: https://github.com/madjin/vrm-samples/tree/master/vroid/stable
  {
    id: 'avatar-sample-a',
    name: 'Assistant (Female)',
    path: '/models/AvatarSample_A.vrm',
    isDefault: true, // Default for new agents
    description:
      'A friendly female avatar with casual clothing. Clean anime style suitable for any assistant.',
    category: 'system',
  },
  // VRoid AvatarSample_C - CC0 licensed
  // Source: https://github.com/madjin/vrm-samples/tree/master/vroid/stable
  {
    id: 'avatar-sample-c',
    name: 'Assistant (Male)',
    path: '/models/AvatarSample_C.vrm',
    description:
      'A friendly male avatar with casual clothing. Clean anime style suitable for any assistant.',
    category: 'system',
  },
  // Modified AvatarSample_C with long hair - programmatically generated
  {
    id: 'avatar-sample-c-longhair',
    name: 'Assistant (Male, Long Hair)',
    path: '/models/AvatarSample_C_longhair.vrm',
    description:
      'Male avatar with long flowing hair extending to waist. Experimental LLM-generated modification.',
    category: 'system',
  },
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

/**
 * Get the avatar intended for new agents (not root agent)
 */
export function getAvatarForNewAgent(): AvatarModelInfo {
  return (
    AVATAR_MODELS.find(m => m.id === DEFAULT_NEW_AGENT_AVATAR_ID) ??
    AVATAR_MODELS.find(m => m.isDefault) ??
    AVATAR_MODELS[0]
  );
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

export function isProviderDefaultModelSelection(value?: string | null): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return value.trim().toLowerCase() === PROVIDER_DEFAULT_MODEL_SELECTION;
}

const GEMINI_MODEL_ALIAS_CANDIDATES: Record<string, string[]> = {
  'gemini-3-flash-preview': ['gemini-3-flash-preview', 'gemini-3-flash'],
  'gemini-3-flash': ['gemini-3-flash-preview', 'gemini-3-flash'],
  'gemini-3-pro-preview': ['gemini-3-pro-preview', 'gemini-3-pro'],
  'gemini-3-pro': ['gemini-3-pro-preview', 'gemini-3-pro'],
  'preview/gemini-3-flash': ['gemini-3-flash-preview', 'preview/gemini-3-flash', 'gemini-3-flash'],
  'preview/gemini-3-pro': ['gemini-3-pro-preview', 'preview/gemini-3-pro', 'gemini-3-pro'],
  'models/gemini-3-flash-preview': [
    'gemini-3-flash-preview',
    'gemini-3-flash',
    'models/gemini-3-flash-preview',
  ],
  'models/gemini-3-flash': ['gemini-3-flash-preview', 'gemini-3-flash', 'models/gemini-3-flash'],
  'models/gemini-3-pro-preview': [
    'gemini-3-pro-preview',
    'gemini-3-pro',
    'models/gemini-3-pro-preview',
  ],
  'models/gemini-3-pro': ['gemini-3-pro-preview', 'gemini-3-pro', 'models/gemini-3-pro'],
};

function getGeminiModelCandidates(value: string): string[] {
  const normalized = value.trim();
  const key = normalized.toLowerCase();
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate?: string | null) => {
    if (!candidate) {
      return;
    }
    const trimmed = candidate.trim();
    if (!trimmed) {
      return;
    }
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);
    candidates.push(trimmed);
  };

  for (const mapped of GEMINI_MODEL_ALIAS_CANDIDATES[key] ?? []) {
    add(mapped);
  }

  const withoutModelsPrefix = normalized.replace(/^models\//i, '');
  const withoutPreviewNamespace = withoutModelsPrefix.replace(/^preview\//i, '');
  const withoutPreviewSuffix = withoutPreviewNamespace.replace(/-preview$/i, '');

  // Keep non-preview aliases as fallback candidates.
  if (withoutPreviewSuffix.toLowerCase().startsWith('gemini-')) {
    add(withoutPreviewSuffix);
  }
  add(withoutPreviewNamespace);
  add(withoutModelsPrefix);
  add(normalized);

  return candidates.length > 0 ? candidates : [normalized];
}

/**
 * Return ordered model candidates for provider execution.
 * The first value is the preferred runtime model.
 */
export function getProviderModelCandidates(
  provider: Provider | null | undefined,
  selectedModel?: string | null
): string[] {
  const normalized = selectedModel?.trim();
  if (!provider) {
    return normalized ? [normalized] : [];
  }
  if (!normalized || isProviderDefaultModelSelection(normalized)) {
    const fallback = getDefaultModel(provider)?.id;
    return fallback ? [fallback] : [];
  }
  if (provider !== 'gemini') {
    return [normalized];
  }
  return getGeminiModelCandidates(normalized);
}

/**
 * Resolve a provider model selection ("default" or concrete model) to a concrete runtime model.
 */
export function resolveProviderModelSelection(
  provider: Provider | null | undefined,
  selectedModel?: string | null
): string | undefined {
  return getProviderModelCandidates(provider, selectedModel)[0];
}

/**
 * Resolve a provider vision model selection to a concrete vision-capable runtime model.
 */
export function resolveProviderVisionModelSelection(
  provider: Provider | null | undefined,
  selectedModel?: string | null
): string | undefined {
  if (!provider) {
    return undefined;
  }

  const visionModels = getVisionModels(provider);
  if (visionModels.length === 0) {
    return undefined;
  }

  if (!selectedModel?.trim() || isProviderDefaultModelSelection(selectedModel)) {
    return getDefaultVisionModel(provider)?.id;
  }

  const candidates = getProviderModelCandidates(provider, selectedModel);
  const visionIds = new Set(visionModels.map(model => model.id.toLowerCase()));
  for (const candidate of candidates) {
    if (visionIds.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return getDefaultVisionModel(provider)?.id;
}

/**
 * Map of provider to their logo asset filename.
 * Consuming apps should resolve these filenames using their own asset utilities.
 */
export const PROVIDER_LOGO_FILES: Record<Provider, string> = {
  aglit: 'logo.png',
  claude: 'anthropic.png',
  codex: 'chat-gpt.png',
  gemini: 'google.png',
  qwen: 'qwen.png',
  copilot: 'copilot.png',
  ollama: 'ollama.png',
  mock: 'logo.png',
  custom: 'logo.png', // Custom endpoints use default logo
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
  if (lower === 'aglit') {
    return 'aglit';
  }
  if (lower === 'codex' || lower === 'openai') {
    return 'codex';
  }
  if (lower === 'gemini') {
    return 'gemini';
  }
  if (lower === 'google') {
    return 'gemini';
  }
  if (lower === 'qwen' || lower === 'tongyi') {
    return 'qwen';
  }
  if (
    lower === 'copilot' ||
    lower === 'github' ||
    lower === 'githubcopilot' ||
    lower === 'github-copilot'
  ) {
    return 'copilot';
  }
  if (lower === 'ollama') {
    return 'ollama';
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
    case 'aglit':
      return 'Aglit';
    case 'codex':
      return 'OpenAI';
    case 'claude':
      return 'Anthropic';
    case 'gemini':
      return 'Google';
    case 'qwen':
      return 'Qwen';
    case 'copilot':
      return 'GitHub Copilot';
    case 'ollama':
      return 'Ollama';
    case 'mock':
      return 'Mock';
    case 'custom':
      return 'Custom';
    default:
      return 'Unknown';
  }
}

export function normalizeSessionProvider(value?: string | null): Provider {
  return normalizeProviderInput(value) ?? 'codex';
}
