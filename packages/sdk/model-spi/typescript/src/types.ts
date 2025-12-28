/**
 * Core types for the Aglit Model SPI
 */

// =============================================================================
// Transport Configuration
// =============================================================================

/**
 * HTTP transport configuration for remote model providers
 */
export interface HttpTransport {
  type: 'http';
  baseUrl: string;
  headers?: Header[];
  timeout?: number;
}

/**
 * Stdio transport configuration for local CLI-based providers
 */
export interface StdioTransport {
  type: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/**
 * Transport configuration union
 */
export type ModelProviderTransport = HttpTransport | StdioTransport;

/**
 * HTTP header for authentication or custom headers
 */
export interface Header {
  name: string;
  value: string;
}

// =============================================================================
// Authentication
// =============================================================================

/**
 * Authentication configuration for custom providers
 */
export interface AuthConfig {
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  oauthScopes?: string[];
  customFields?: CustomAuthField[];
}

/**
 * Custom authentication field definition
 */
export interface CustomAuthField {
  id: string;
  label: string;
  type: 'text' | 'password' | 'select';
  placeholder?: string;
  required?: boolean;
  options?: string[];
}

// =============================================================================
// Model Capability Types
// =============================================================================

/**
 * Model capability types
 */
export type ModelCapability = 'tts' | 'stt' | 'vision' | 'embedding';

// =============================================================================
// Model Catalog
// =============================================================================

/**
 * Model catalog returned by GET /v1/models
 */
export interface ModelCatalog {
  providerId: string;
  displayName: string;
  version?: string;
  description?: string;
  capabilities: ModelCapability[];
  models: ModelsByCapability;
  healthEndpoint?: string;
}

/**
 * Models organized by capability
 */
export interface ModelsByCapability {
  tts?: TTSModel[];
  stt?: STTModel[];
  vision?: VisionModel[];
  embedding?: EmbeddingModel[];
}

// =============================================================================
// TTS Model Types
// =============================================================================

/**
 * TTS model definition
 */
export interface TTSModel {
  id: string;
  displayName?: string;
  voices?: Voice[];
  supportedFormats?: AudioFormat[];
  supportedSampleRates?: number[];
  supportsSSML?: boolean;
  supportsStreaming?: boolean;
  maxTextLength?: number;
  isDefault?: boolean;
}

/**
 * Voice definition for TTS
 */
export interface Voice {
  id: string;
  displayName?: string;
  gender?: 'male' | 'female' | 'neutral';
  languages?: string[];
  styles?: string[];
  previewUrl?: string;
  isDefault?: boolean;
}

/**
 * Supported audio formats
 */
export type AudioFormat = 'wav' | 'mp3' | 'ogg' | 'flac' | 'pcm';

// =============================================================================
// STT Model Types
// =============================================================================

/**
 * STT model definition
 */
export interface STTModel {
  id: string;
  displayName?: string;
  languages?: string[];
  supportsDiarization?: boolean;
  supportsTimestamps?: boolean;
  supportsStreaming?: boolean;
  supportedFormats?: STTAudioFormat[];
  maxDurationSeconds?: number;
  isDefault?: boolean;
}

/**
 * Supported STT audio formats
 */
export type STTAudioFormat = 'wav' | 'mp3' | 'webm' | 'ogg' | 'flac' | 'm4a';

// =============================================================================
// Vision Model Types
// =============================================================================

/**
 * Vision model definition
 */
export interface VisionModel {
  id: string;
  displayName?: string;
  supportedTasks?: VisionTask[];
  supportedFormats?: ImageFormat[];
  maxImageSize?: number;
  maxImages?: number;
  supportsBase64?: boolean;
  supportsUrl?: boolean;
  isDefault?: boolean;
}

/**
 * Vision task types
 */
export type VisionTask = 'describe' | 'ocr' | 'detect' | 'classify' | 'segment' | 'custom';

/**
 * Supported image formats
 */
export type ImageFormat = 'jpeg' | 'png' | 'gif' | 'webp' | 'bmp';

// =============================================================================
// Embedding Model Types
// =============================================================================

/**
 * Embedding model definition
 */
export interface EmbeddingModel {
  id: string;
  displayName?: string;
  dimensions: number;
  inputTypes?: EmbeddingInputType[];
  maxInputLength?: number;
  isDefault?: boolean;
}

/**
 * Embedding input types
 */
export type EmbeddingInputType = 'text' | 'image' | 'audio';

// =============================================================================
// Provider Registration
// =============================================================================

/**
 * Model provider registration payload
 */
export interface ModelProviderRegistration {
  providerId: string;
  displayName: string;
  description?: string;
  iconUrl?: string;
  transport: ModelProviderTransport;
  capabilities: ModelCapability[];
  authType?: 'none' | 'api_key' | 'oauth' | 'custom';
  authConfig?: AuthConfig;
}

// =============================================================================
// Image Input Types
// =============================================================================

/**
 * Image input options
 */
export interface ImageInput {
  url?: string;
  base64?: string;
  path?: string;
  mimeType?: string;
}
