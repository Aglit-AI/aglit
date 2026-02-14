/**
 * Custom TTS Bridge - Model SPI endpoint integration
 *
 * Implements TTS synthesis via custom endpoints following the Model SPI specification.
 * See: packages/desktop-app/docs/model-spi.md
 *
 * Endpoint: POST /v1/tts/synthesize
 * Request: { text, modelId, voiceId, language, outputFormat, speed }
 * Response: { audio: base64, format, sampleRate, durationMs, characterCount } or raw audio
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RegisteredEndpoint } from '@aglit-ai/types';
import { expandTechnicalSeparatorsForSpeech } from '../../../../voice/tts-speech-normalization';

const CUSTOM_TTS_TIMEOUT_MS = 7000;

export interface CustomTTSRequest {
  text: string;
  modelId?: string;
  voiceId?: string;
  language?: string;
  outputFormat?: 'wav' | 'mp3' | 'ogg' | 'flac';
  speed?: number;
}

export interface CustomTTSResponse {
  /** Base64-encoded audio data */
  audio: string;
  /** Audio format */
  format: string;
  /** Sample rate in Hz */
  sampleRate: number;
  /** Duration in milliseconds */
  durationMs: number;
  /** Character count of input text */
  characterCount: number;
}

export interface SpeakWithCustomEndpointResult {
  path: string;
  durationMs?: number;
  characterCount?: number;
}

/**
 * Synthesize speech using a custom Model SPI endpoint
 */
export async function speakWithCustomEndpoint(
  endpoint: RegisteredEndpoint,
  text: string,
  voiceId?: string,
  modelId?: string,
  speed?: number,
  language?: string,
  outputPath?: string
): Promise<SpeakWithCustomEndpointResult> {
  const synthesizeUrl = `${endpoint.endpointUrl.replace(/\/$/, '')}/v1/tts/synthesize`;
  const normalizedText = expandTechnicalSeparatorsForSpeech(text);

  // Build request body
  const requestBody: CustomTTSRequest = {
    text: normalizedText,
    outputFormat: 'wav',
  };

  if (voiceId) {
    requestBody.voiceId = voiceId;
  }
  if (modelId) {
    requestBody.modelId = modelId;
  } else if (endpoint.models?.tts?.[0]?.id) {
    // Use first available model if not specified
    requestBody.modelId = endpoint.models.tts[0].id;
  }
  if (speed && speed !== 1.0) {
    requestBody.speed = speed;
  }
  if (language) {
    requestBody.language = language;
  }

  // Build headers
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'audio/wav', // Request raw audio for direct file saving
  };

  // Add custom headers from endpoint configuration
  if (endpoint.headers && endpoint.headers.length > 0) {
    for (const header of endpoint.headers) {
      if (header.name && header.value) {
        headers[header.name] = header.value;
      }
    }
  }

  console.log(
    `🎤 [Custom TTS] Synthesizing via ${endpoint.name}: ${normalizedText.slice(0, 50)}...`
  );
  console.log(`🎤 [Custom TTS] URL: ${synthesizeUrl}`);

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), CUSTOM_TTS_TIMEOUT_MS);

    try {
      const response = await fetch(synthesizeUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Custom TTS endpoint returned ${response.status}: ${errorText}`);
      }

      const contentType = response.headers.get('Content-Type') || '';

      // Determine output path
      const finalOutputPath = outputPath || generateTempAudioPath();

      if (contentType.includes('audio/')) {
        // Raw audio response - save directly
        const audioBuffer = Buffer.from(await response.arrayBuffer());
        await fs.promises.writeFile(finalOutputPath, audioBuffer);

        console.log(
          `🎤 [Custom TTS] Saved raw audio: ${finalOutputPath} (${audioBuffer.length} bytes)`
        );

        return {
          path: finalOutputPath,
          durationMs: estimateDurationFromBuffer(audioBuffer),
          characterCount: normalizedText.length,
        };
      } else if (contentType.includes('application/json')) {
        // JSON response with base64 audio
        const data: CustomTTSResponse = await response.json();

        if (!data.audio) {
          throw new Error('Custom TTS response missing audio field');
        }

        const audioBuffer = Buffer.from(data.audio, 'base64');
        await fs.promises.writeFile(finalOutputPath, audioBuffer);

        console.log(
          `🎤 [Custom TTS] Saved audio: ${finalOutputPath} (${data.durationMs}ms, ${data.characterCount} chars)`
        );

        return {
          path: finalOutputPath,
          durationMs: data.durationMs,
          characterCount: data.characterCount,
        };
      } else {
        throw new Error(`Unexpected Content-Type from custom TTS: ${contentType}`);
      }
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      const timeoutError = new Error(
        `Custom TTS request timed out after ${CUSTOM_TTS_TIMEOUT_MS}ms`
      );
      console.error('❌ [Custom TTS] Error:', timeoutError);
      throw timeoutError;
    }
    console.error('❌ [Custom TTS] Error:', error);
    throw error;
  }
}

/**
 * Generate a temporary audio file path
 */
function generateTempAudioPath(): string {
  const tempDir = os.tmpdir();
  const filename = `custom-tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`;
  return path.join(tempDir, filename);
}

/**
 * Estimate audio duration from WAV buffer (rough estimate)
 */
function estimateDurationFromBuffer(buffer: Buffer): number | undefined {
  // For WAV files, try to parse the header
  if (buffer.length < 44) {
    return undefined;
  }

  const riff = buffer.slice(0, 4).toString();
  if (riff !== 'RIFF') {
    return undefined;
  }

  try {
    // WAV header structure: bytes 24-27 = sample rate, bytes 28-31 = byte rate
    const sampleRate = buffer.readUInt32LE(24);
    const byteRate = buffer.readUInt32LE(28);

    if (byteRate > 0) {
      const dataSize = buffer.length - 44; // Approximate data size
      return Math.round((dataSize / byteRate) * 1000);
    }
  } catch {
    // Ignore parsing errors
  }

  return undefined;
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
 * Check if an endpoint supports TTS
 */
export function endpointSupportsTTS(endpoint: RegisteredEndpoint): boolean {
  return Array.isArray(endpoint.capabilities) && endpoint.capabilities.includes('tts');
}
