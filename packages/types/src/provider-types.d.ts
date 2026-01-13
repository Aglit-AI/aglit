import type { Provider, ProviderModelSettings } from './generated/tool-schemas';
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
export declare const PROVIDER_MODELS: Record<Provider, ProviderModelInfo[]>;
/**
 * Transport configuration for custom model providers
 */
export type ModelProviderTransport =
  | {
      type: 'http';
      baseUrl: string;
      headers?: {
        name: string;
        value: string;
      }[];
      timeout?: number;
    }
  | {
      type: 'stdio';
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
    };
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
/**
 * Built-in TTS providers + custom
 */
export type TTSProvider = 'kokoro' | 'custom';
export interface TTSModelInfo {
  id: string;
  name: string;
  voices?: string[];
  isDefault?: boolean;
}
export declare const TTS_MODELS: Record<Exclude<TTSProvider, 'custom'>, TTSModelInfo[]>;
export declare function getTTSModels(provider: TTSProvider): TTSModelInfo[];
export declare function getDefaultTTSModel(provider: TTSProvider): TTSModelInfo | undefined;
/**
 * Built-in STT providers + custom
 */
export type STTProvider = 'whisper' | 'custom';
export interface STTModelInfo {
  id: string;
  name: string;
  isDefault?: boolean;
}
export declare const STT_MODELS: Record<Exclude<STTProvider, 'custom'>, STTModelInfo[]>;
export declare function getSTTModels(provider: STTProvider): STTModelInfo[];
export declare function getDefaultSTTModel(provider: STTProvider): STTModelInfo | undefined;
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
      voices?: Array<{
        id: string;
        displayName?: string;
        gender?: string;
      }>;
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
  /** For builtin: provider name (e.g., 'kokoro', 'whisper') */
  builtinProvider?: string;
  /** For custom: ID of the registered endpoint */
  endpointId?: string;
  /** Selected model ID */
  modelId?: string;
  /** Selected voice ID (TTS only) */
  voiceId?: string;
}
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
/** Avatar ID used by the root agent */
export declare const ROOT_AGENT_AVATAR_ID = 'aglit';
/** Default avatar ID for new agents */
export declare const DEFAULT_NEW_AGENT_AVATAR_ID = 'avatar-sample-a';
/** Default TTS voice ID for new agents */
export declare const DEFAULT_NEW_AGENT_VOICE_ID = 'af_bella';
export declare const AVATAR_MODELS: AvatarModelInfo[];
export declare const AVATAR_SCENES: AvatarSceneInfo[];
export declare function getAvatarModel(id: string | null | undefined): AvatarModelInfo | undefined;
export declare function getDefaultAvatarModel(): AvatarModelInfo;
/**
 * Get the avatar intended for new agents (not root agent)
 */
export declare function getAvatarForNewAgent(): AvatarModelInfo;
export declare function getAvatarScene(id: string | null | undefined): AvatarSceneInfo | undefined;
export declare function getDefaultAvatarScene(): AvatarSceneInfo;
/**
 * Get the list of models for a provider
 */
export declare function getProviderModels(
  provider: Provider | null | undefined
): ProviderModelInfo[];
/**
 * Get the default model for a provider
 */
export declare function getDefaultModel(
  provider: Provider | null | undefined
): ProviderModelInfo | undefined;
/**
 * Get models that support vision for a provider
 */
export declare function getVisionModels(provider: Provider | null | undefined): ProviderModelInfo[];
/**
 * Get the default vision model for a provider
 */
export declare function getDefaultVisionModel(
  provider: Provider | null | undefined
): ProviderModelInfo | undefined;
/**
 * Map of provider to their logo asset filename.
 * Consuming apps should resolve these filenames using their own asset utilities.
 */
export declare const PROVIDER_LOGO_FILES: Record<Provider, string>;
/**
 * Get the logo filename for a provider
 */
export declare function getProviderLogoFile(provider: Provider | null | undefined): string;
export declare function normalizeProviderInput(value?: string | null): Provider | null;
export declare function providerDisplayLabel(provider: Provider | null | undefined): string;
export declare function normalizeSessionProvider(value?: string | null): Provider;
