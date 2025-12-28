/**
 * Text-to-Speech (TTS) SPI types
 */

import type { Voice, AudioFormat } from './types';

// =============================================================================
// TTS Request/Response Types
// =============================================================================

/**
 * TTS synthesis request (POST /v1/tts/synthesize)
 */
export interface TTSSynthesizeRequest {
  /** Text to synthesize (plain text or SSML) */
  text: string;
  /** TTS model to use */
  modelId?: string;
  /** Voice identifier */
  voiceId?: string;
  /** Language code (e.g., en-US, ja-JP) */
  language?: string;
  /** Output audio format */
  outputFormat?: AudioFormat;
  /** Output sample rate in Hz */
  sampleRate?: number;
  /** Speech rate multiplier (0.25 - 4.0) */
  speed?: number;
  /** Pitch adjustment in semitones (-20 to 20) */
  pitch?: number;
  /** Volume level (0 - 1) */
  volume?: number;
  /** Whether text contains SSML markup */
  ssml?: boolean;
  /** Voice style (if supported) */
  style?: string;
}

/**
 * TTS synthesis response (JSON format)
 */
export interface TTSSynthesizeResponse {
  /** Base64-encoded audio data */
  audio: string;
  /** Audio format */
  format?: string;
  /** Sample rate of output audio */
  sampleRate?: number;
  /** Audio duration in milliseconds */
  durationMs?: number;
  /** Number of characters synthesized */
  characterCount?: number;
}

/**
 * Voice list response (GET /v1/tts/voices)
 */
export interface VoiceListResponse {
  voices: Voice[];
}

// =============================================================================
// TTS Provider Interface
// =============================================================================

/**
 * Interface that TTS providers must implement
 */
export interface TTSProvider {
  /**
   * Synthesize speech from text
   * @param request - TTS synthesis request
   * @returns Audio data as Buffer or base64 string
   */
  synthesize(request: TTSSynthesizeRequest): Promise<TTSSynthesizeResponse | Buffer>;

  /**
   * List available voices
   * @param modelId - Optional model ID to filter voices
   * @returns List of available voices
   */
  listVoices(modelId?: string): Promise<VoiceListResponse>;

  /**
   * Stream synthesized speech (optional)
   * @param request - TTS synthesis request
   * @returns AsyncIterable of audio chunks
   */
  synthesizeStream?(request: TTSSynthesizeRequest): AsyncIterable<Buffer>;
}

// =============================================================================
// TTS Utility Types
// =============================================================================

/**
 * TTS stream event for SSE/WebSocket streaming
 */
export interface TTSStreamEvent {
  type: 'audio_chunk' | 'metadata' | 'end' | 'error';
  /** Base64-encoded audio chunk (for audio_chunk type) */
  audio?: string;
  /** Metadata about the synthesis (for metadata type) */
  metadata?: {
    format?: string;
    sampleRate?: number;
    durationMs?: number;
  };
  /** Error message (for error type) */
  error?: string;
}

/**
 * Common voice presets
 */
export const VOICE_PRESETS = {
  // Female voices
  FEMALE_NEUTRAL: { gender: 'female' as const, style: 'neutral' },
  FEMALE_CHEERFUL: { gender: 'female' as const, style: 'cheerful' },
  FEMALE_PROFESSIONAL: { gender: 'female' as const, style: 'professional' },

  // Male voices
  MALE_NEUTRAL: { gender: 'male' as const, style: 'neutral' },
  MALE_CHEERFUL: { gender: 'male' as const, style: 'cheerful' },
  MALE_PROFESSIONAL: { gender: 'male' as const, style: 'professional' },
};

/**
 * Default TTS configuration
 */
export const DEFAULT_TTS_CONFIG = {
  outputFormat: 'wav' as AudioFormat,
  sampleRate: 24000,
  speed: 1.0,
  pitch: 0,
  volume: 1.0,
};
