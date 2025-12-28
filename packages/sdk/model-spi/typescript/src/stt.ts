/**
 * Speech-to-Text (STT) SPI types
 */

import type { STTAudioFormat } from './types';

// =============================================================================
// STT Request/Response Types
// =============================================================================

/**
 * STT transcription request (POST /v1/stt/transcribe)
 */
export interface STTTranscribeRequest {
  /** Base64-encoded audio data */
  audio?: string;
  /** URL to audio file */
  audioUrl?: string;
  /** Audio format */
  audioFormat?: STTAudioFormat;
  /** STT model to use */
  modelId?: string;
  /** Language hint (auto-detect if not specified) */
  language?: string;
  /** Enable speaker diarization */
  diarize?: boolean;
  /** Expected number of speakers (for diarization) */
  numSpeakers?: number;
  /** Timestamp granularity */
  timestamps?: 'none' | 'segment' | 'word';
  /** Optional prompt to guide transcription */
  prompt?: string;
  /** Words to boost recognition */
  hotwords?: string[];
}

/**
 * STT transcription response
 */
export interface STTTranscribeResponse {
  /** Full transcription text */
  text: string;
  /** Detected or specified language */
  language?: string;
  /** Language detection confidence (0-1) */
  languageConfidence?: number;
  /** Audio duration in seconds */
  durationSeconds?: number;
  /** Transcription segments with timestamps */
  segments?: TranscriptionSegment[];
  /** Detected speaker labels */
  speakers?: string[];
  /** Number of speakers detected */
  speakerCount?: number;
}

/**
 * Transcription segment with timing
 */
export interface TranscriptionSegment {
  /** Segment text */
  text: string;
  /** Start time in seconds */
  start: number;
  /** End time in seconds */
  end: number;
  /** Speaker label (if diarization enabled) */
  speaker?: string;
  /** Confidence score (0-1) */
  confidence?: number;
  /** Word-level timestamps */
  words?: WordTimestamp[];
}

/**
 * Word-level timestamp
 */
export interface WordTimestamp {
  word: string;
  start: number;
  end: number;
  confidence?: number;
}

// =============================================================================
// STT Streaming Types
// =============================================================================

/**
 * STT stream configuration (POST /v1/stt/stream)
 */
export interface STTStreamConfig {
  modelId?: string;
  language?: string;
  sampleRate?: number;
  encoding?: 'pcm_s16le' | 'pcm_f32le';
  interimResults?: boolean;
}

/**
 * STT stream event
 */
export interface STTStreamEvent {
  type: 'partial' | 'final' | 'speaker_change' | 'error';
  /** Transcribed text */
  text?: string;
  /** Whether this is the final result for a segment */
  isFinal?: boolean;
  /** Confidence score */
  confidence?: number;
  /** Speaker label */
  speaker?: string;
  /** Timestamp in seconds */
  timestamp?: number;
  /** Error message */
  error?: string;
}

// =============================================================================
// STT Provider Interface
// =============================================================================

/**
 * Interface that STT providers must implement
 */
export interface STTProvider {
  /**
   * Transcribe audio to text
   * @param request - Transcription request (with audio data or URL)
   * @returns Transcription result
   */
  transcribe(request: STTTranscribeRequest): Promise<STTTranscribeResponse>;

  /**
   * Transcribe audio from buffer
   * @param audio - Audio buffer
   * @param options - Transcription options
   * @returns Transcription result
   */
  transcribeBuffer(audio: Buffer, options?: Partial<STTTranscribeRequest>): Promise<STTTranscribeResponse>;

  /**
   * Stream transcription (optional, for real-time STT)
   * @param config - Stream configuration
   * @returns Object with methods to send audio and receive events
   */
  createStream?(config: STTStreamConfig): STTStream;
}

/**
 * STT streaming interface
 */
export interface STTStream {
  /** Send audio chunk */
  send(chunk: Buffer): void;
  /** End the stream */
  end(): void;
  /** Listen for transcription events */
  on(event: 'transcript', listener: (event: STTStreamEvent) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'close', listener: () => void): void;
}

// =============================================================================
// STT Utility Types
// =============================================================================

/**
 * Common language codes
 */
export const LANGUAGE_CODES = {
  ENGLISH: 'en',
  ENGLISH_US: 'en-US',
  ENGLISH_GB: 'en-GB',
  SPANISH: 'es',
  FRENCH: 'fr',
  GERMAN: 'de',
  ITALIAN: 'it',
  PORTUGUESE: 'pt',
  RUSSIAN: 'ru',
  JAPANESE: 'ja',
  KOREAN: 'ko',
  CHINESE: 'zh',
  CHINESE_SIMPLIFIED: 'zh-CN',
  CHINESE_TRADITIONAL: 'zh-TW',
  ARABIC: 'ar',
  HINDI: 'hi',
} as const;

/**
 * Default STT configuration
 */
export const DEFAULT_STT_CONFIG = {
  timestamps: 'segment' as const,
  diarize: false,
  sampleRate: 16000,
  encoding: 'pcm_s16le' as const,
};
