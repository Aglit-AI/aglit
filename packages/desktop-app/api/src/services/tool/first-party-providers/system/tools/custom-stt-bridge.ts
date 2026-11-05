/**
 * Custom STT Bridge - Model SPI endpoint integration
 *
 * Implements STT transcription via custom endpoints following the Model SPI specification.
 * See: packages/desktop-app/docs/model-spi.md
 *
 * Endpoint: POST /v1/stt/transcribe
 * Request: { audio: base64, modelId, language, format }
 * Response: { text, language, durationMs, segments? }
 */

import { RegisteredEndpoint } from '@aglit-ai/types';

export interface CustomSTTRequest {
  /** Base64-encoded audio data */
  audio: string;
  /** Model ID to use */
  modelId?: string;
  /** Language code (e.g., 'en', 'ja') - auto-detect if not specified */
  language?: string;
  /** Audio format */
  format?: 'wav' | 'mp3' | 'ogg' | 'flac' | 'webm';
  /** Sample rate in Hz */
  sampleRate?: number;
}

export interface CustomSTTSegment {
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

export interface CustomSTTResponse {
  /** Transcribed text */
  text: string;
  /** Detected language code */
  language?: string;
  /** Audio duration in milliseconds */
  durationMs?: number;
  /** Segments with timing (optional) */
  segments?: CustomSTTSegment[];
  /** Speaker count if diarization enabled */
  speakerCount?: number;
}

export interface TranscribeWithCustomEndpointResult {
  text: string;
  language?: string;
  durationMs?: number;
  segments?: CustomSTTSegment[];
  speakerCount?: number;
  error?: string;
}

/**
 * Transcribe audio using a custom Model SPI endpoint
 */
export async function transcribeWithCustomEndpoint(
  endpoint: RegisteredEndpoint,
  audioBuffer: Buffer,
  options: {
    modelId?: string;
    language?: string;
    format?: 'wav' | 'mp3' | 'ogg' | 'flac' | 'webm';
    sampleRate?: number;
  } = {}
): Promise<TranscribeWithCustomEndpointResult> {
  const transcribeUrl = `${endpoint.endpointUrl.replace(/\/$/, '')}/v1/stt/transcribe`;

  // Build request body
  const requestBody: CustomSTTRequest = {
    audio: audioBuffer.toString('base64'),
    format: options.format || 'wav',
  };

  if (options.modelId) {
    requestBody.modelId = options.modelId;
  } else if (endpoint.models?.stt?.[0]?.id) {
    // Use first available model if not specified
    requestBody.modelId = endpoint.models.stt[0].id;
  }

  if (options.language) {
    requestBody.language = options.language;
  }

  if (options.sampleRate) {
    requestBody.sampleRate = options.sampleRate;
  }

  // Build headers
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  // Add custom headers from endpoint configuration
  if (endpoint.headers && endpoint.headers.length > 0) {
    for (const header of endpoint.headers) {
      if (header.name && header.value) {
        headers[header.name] = header.value;
      }
    }
  }

  const audioDurationMs = (audioBuffer.length / 2 / 16000) * 1000; // Rough estimate for 16kHz 16-bit
  console.log(
    `🎤 [Custom STT] Transcribing via ${endpoint.name}: ${audioDurationMs.toFixed(0)}ms audio`
  );
  console.log(`🎤 [Custom STT] URL: ${transcribeUrl}`);

  try {
    const response = await fetch(transcribeUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`❌ [Custom STT] Endpoint returned ${response.status}: ${errorText}`);
      return {
        text: '',
        error: `Custom STT endpoint returned ${response.status}: ${errorText}`,
      };
    }

    const data: CustomSTTResponse = await response.json();

    console.log(
      `🎤 [Custom STT] Transcribed: "${data.text?.slice(0, 50)}..."${data.language ? ` (${data.language})` : ''}`
    );

    return {
      text: data.text || '',
      language: data.language,
      durationMs: data.durationMs,
      segments: data.segments,
      speakerCount: data.speakerCount,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error(`❌ [Custom STT] Error:`, error);
    return {
      text: '',
      error: errorMsg,
    };
  }
}

/**
 * Look up a custom endpoint by ID from the list of registered endpoints
 */
export function findCustomEndpoint(
  endpoints: RegisteredEndpoint[] | undefined,
  endpointId: string
): RegisteredEndpoint | undefined {
  if (!endpoints || !Array.isArray(endpoints)) {
    return undefined;
  }

  return endpoints.find(ep => ep.id === endpointId);
}

/**
 * Check if an endpoint supports STT
 */
export function endpointSupportsSTT(endpoint: RegisteredEndpoint): boolean {
  return Array.isArray(endpoint.capabilities) && endpoint.capabilities.includes('stt');
}
