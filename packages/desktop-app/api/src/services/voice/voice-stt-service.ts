/**
 * Voice STT Service
 *
 * Single source of truth for Speech-to-Text processing.
 * Reads STT settings from SystemSettingsService and routes to either:
 * - Local Whisper (default)
 * - Custom STT endpoint (when sttProvider === 'custom')
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import {
  transcribeAudio,
  transcribeAudioBuffer,
  transcribeAudioStreaming,
  transcribeAudioWithDiarization,
  TranscribeOptions,
  WhisperSpeakerSegment,
  prewarmWhisper,
} from '../stt-bridge';
import {
  createStreamingSession,
  prewarmStreamingSTT,
  isStreamingAvailable,
  StreamingSession,
  STTStreamEvent,
} from '../streaming-stt-bridge';
import {
  transcribeWithCustomEndpoint,
  findCustomEndpoint,
  endpointSupportsSTT,
} from '../tool/first-party-providers/system/tools/custom-stt-bridge';
import { filterGibberish, GibberishFilterResult } from './gibberish-filter';
import { checkCompleteness } from './voice-intent-classifier';
import {
  enhanceAudio,
  isNoiseSuppressionEnabled,
  prewarmNoiseSuppression,
  isNoiseSuppressionAvailable,
  stopNoiseSuppression,
} from '../noise-suppression-bridge';

// ─── Logging ──────────────────────────────────────────────────────────────────

const VOICE_DEBUG_ENABLED = process.env.AGLIT_VOICE_DEBUG !== '0';
const VOICE_LOG_PATH = path.join(os.homedir(), '.aglit-ai-dev', 'logs', 'voice-stt.log');

function sttLog(...args: unknown[]): void {
  if (!VOICE_DEBUG_ENABLED) return;
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] ${args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

// ─── VAD Configuration ────────────────────────────────────────────────────────

/** VAD thresholds - tunable via environment variables */
export const VAD_CONFIG = {
  /** Energy threshold below which audio is considered silence */
  silenceThreshold: Number(process.env.AGLIT_VAD_SILENCE_THRESHOLD) || 0.003,
  /** Energy threshold above which audio is considered speech */
  speechThreshold: Number(process.env.AGLIT_VAD_SPEECH_THRESHOLD) || 0.008,
  /** Duration of silence (ms) before processing speech */
  silenceDurationMs: Number(process.env.AGLIT_VAD_SILENCE_MS) || 800,
  /** Shorter pause after wake word detected */
  silenceAfterWakeWordMs: 400,
  /** Minimum speech duration (ms) to process */
  minSpeechDurationMs: Number(process.env.AGLIT_VAD_MIN_SPEECH_MS) || 250,
  /** Sample rate for audio */
  sampleRate: 16000,
  /** Bytes per sample (16-bit PCM) */
  bytesPerSample: 2,
} as const;

/**
 * Conservative VAD config with hysteresis for segment-based processing.
 * Key principles:
 * - VAD controls segment boundaries, NOT audio flow (no hard gating)
 * - Include pre-roll and post-roll with each segment
 * - Bias toward false positives (missed speech = worse than extra noise)
 * - Use hysteresis to prevent chatter (different on/off thresholds)
 */
export const VAD_SEGMENT_CONFIG = {
  /** Energy threshold to ENTER speech state (higher) */
  speechOnThreshold: Number(process.env.AGLIT_VAD_SPEECH_ON_THRESHOLD) || 0.006,
  /** Energy threshold to EXIT speech state (lower = hysteresis) */
  speechOffThreshold: Number(process.env.AGLIT_VAD_SPEECH_OFF_THRESHOLD) || 0.003,
  /** Hangover frames - continue buffering after energy drops below off threshold */
  hangoverFrames: Number(process.env.AGLIT_VAD_HANGOVER_FRAMES) || 10, // ~250ms at 4096 samples/frame
  /** Pre-roll duration (ms) - audio to include BEFORE speech detected */
  preRollMs: Number(process.env.AGLIT_VAD_PRE_ROLL_MS) || 200,
  /** Post-roll duration (ms) - audio to include AFTER speech ends */
  postRollMs: Number(process.env.AGLIT_VAD_POST_ROLL_MS) || 300,
  /** Minimum segment duration (ms) to emit */
  minSegmentMs: Number(process.env.AGLIT_VAD_MIN_SEGMENT_MS) || 300,
  /** Maximum segment duration (ms) before forced flush */
  maxSegmentMs: Number(process.env.AGLIT_VAD_MAX_SEGMENT_MS) || 15000,
  /** Pre-roll for wake word (seconds) - audio before wake word detected */
  wakeWordPreRollSeconds: Number(process.env.AGLIT_WAKE_WORD_PRE_ROLL_S) || 2,
} as const;

/** VAD timing configuration */
export const VAD_TIMING_CONFIG = {
  /** Max audio duration before forcing a flush (seconds) */
  maxAudioDurationSeconds: Number(process.env.AGLIT_VAD_MAX_DURATION_S) || 5,
  /** Utterance timeout between segments (ms) */
  utteranceTimeoutMs: Number(process.env.AGLIT_UTTERANCE_TIMEOUT_MS) || 2500,
  /** Force flush after this total duration (ms) */
  utteranceMaxDurationMs: Number(process.env.AGLIT_UTTERANCE_MAX_MS) || 15000,
} as const;

/** Max audio buffer size in bytes */
export const MAX_AUDIO_BUFFER_BYTES =
  VAD_TIMING_CONFIG.maxAudioDurationSeconds * VAD_CONFIG.sampleRate * VAD_CONFIG.bytesPerSample;

/** Whisper model selection - uses AGLIT_STT_MODEL to match Python server preload */
export const WHISPER_MODEL = (() => {
  const allowed = ['tiny', 'base', 'small', 'medium', 'large', 'turbo'] as const;
  // Check both env vars for backwards compatibility
  const raw = process.env.AGLIT_STT_MODEL || process.env.AGLIT_VOICE_WHISPER_MODEL;
  if (raw && allowed.includes(raw as (typeof allowed)[number])) {
    return raw as (typeof allowed)[number];
  }
  return 'small'; // Match Python server default
})();

export type WhisperModel = 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo';

/** Whether streaming STT (Moonshine) is enabled */
export const STREAMING_STT_ENABLED = process.env.AGLIT_VOICE_STREAMING_STT === '1';

// ─── Types ────────────────────────────────────────────────────────────────────

/** Result of VAD energy calculation */
export interface VADEnergyResult {
  energy: number;
  isSpeech: boolean;
  isSilence: boolean;
}

/** Speaker segment from diarization */
export interface SpeakerSegment {
  speaker: string;
  text: string;
  start: number;
  end: number;
}

/** Transcription result */
export interface TranscriptionResult {
  text: string;
  speakers?: SpeakerSegment[];
  speakerCount?: number;
  language?: string;
  languageProbability?: number;
  error?: string;
  isGibberish?: boolean;
  gibberishReason?: string;
}

/** Options for transcription */
export interface TranscribeAudioOptions {
  /** Language code (e.g., 'en', 'ja') - auto-detect if not specified */
  language?: string;
  /** Enable speaker diarization */
  diarize?: boolean;
  /** Whisper model to use */
  model?: WhisperModel;
  /** Enable streaming transcription (Moonshine) */
  streaming?: boolean;
  /** Callback for partial transcription results */
  onPartial?: (text: string) => void;
  /** Skip confidence filtering (for wake word detection) */
  skipConfidenceFilter?: boolean;
  /** Sample rate of audio */
  sampleRate?: number;
  /** Whether to filter gibberish */
  filterGibberish?: boolean;
  /** Whether to check completeness */
  checkCompleteness?: boolean;
}

// ─── Audio Processing ─────────────────────────────────────────────────────────

/**
 * Calculate RMS energy of audio buffer for VAD.
 */
export function calculateEnergy(audioBuffer: Buffer): number {
  if (audioBuffer.length < 2) return 0;

  let sum = 0;
  const samples = audioBuffer.length / VAD_CONFIG.bytesPerSample;

  for (let i = 0; i < audioBuffer.length - 1; i += VAD_CONFIG.bytesPerSample) {
    const sample = audioBuffer.readInt16LE(i);
    const normalized = sample / 32768;
    sum += normalized * normalized;
  }

  return Math.sqrt(sum / samples);
}

/**
 * Calculate VAD energy result with speech/silence classification.
 */
export function calculateVADEnergy(audioBuffer: Buffer): VADEnergyResult {
  const energy = calculateEnergy(audioBuffer);
  return {
    energy,
    isSpeech: energy >= VAD_CONFIG.speechThreshold,
    isSilence: energy < VAD_CONFIG.silenceThreshold,
  };
}

// ─── VAD Segment Controller ──────────────────────────────────────────────────

/**
 * VAD Segment Controller with hysteresis.
 *
 * Key principles:
 * - Always buffer audio in a rolling window (no hard muting)
 * - VAD decides when to emit segments, not when to drop audio
 * - Include pre-roll and post-roll with each segment
 * - Use hysteresis (different on/off thresholds) to prevent chatter
 * - Bias toward false positives (missed speech = worse than extra noise)
 */
export type VADState = 'idle' | 'speech' | 'post_speech';

export interface VADSegmentResult {
  /** Complete audio segment with pre-roll and post-roll */
  segment: Buffer;
  /** Duration of segment in ms */
  durationMs: number;
  /** Was this a forced flush (max duration) */
  forcedFlush: boolean;
}

export class VADSegmentController {
  private state: VADState = 'idle';
  private rollingBuffer: Buffer[] = [];
  private speechBuffer: Buffer[] = [];
  private preRollBuffer: Buffer[] = [];
  private speechStartTime: number | null = null;
  private hangoverCounter = 0;
  private postRollCounter = 0;

  // Frame timing constants (assuming 4096 samples/frame at 16kHz = 256ms/frame)
  private readonly frameDurationMs: number;
  private readonly preRollFrames: number;
  private readonly postRollFrames: number;
  private readonly hangoverFrames: number;
  private readonly minSegmentFrames: number;
  private readonly maxSegmentFrames: number;

  constructor(private readonly sampleRate: number = 16000, private readonly samplesPerFrame: number = 4096) {
    this.frameDurationMs = (this.samplesPerFrame / this.sampleRate) * 1000;
    this.preRollFrames = Math.ceil(VAD_SEGMENT_CONFIG.preRollMs / this.frameDurationMs);
    this.postRollFrames = Math.ceil(VAD_SEGMENT_CONFIG.postRollMs / this.frameDurationMs);
    this.hangoverFrames = VAD_SEGMENT_CONFIG.hangoverFrames;
    this.minSegmentFrames = Math.ceil(VAD_SEGMENT_CONFIG.minSegmentMs / this.frameDurationMs);
    this.maxSegmentFrames = Math.ceil(VAD_SEGMENT_CONFIG.maxSegmentMs / this.frameDurationMs);
  }

  /**
   * Process an audio frame with hysteresis-based VAD.
   * Returns a segment when speech ends (with pre-roll and post-roll).
   */
  processFrame(frame: Buffer, energy: number): VADSegmentResult | null {
    // Always maintain pre-roll buffer (rolling window)
    this.preRollBuffer.push(frame);
    if (this.preRollBuffer.length > this.preRollFrames) {
      this.preRollBuffer.shift();
    }

    const isAboveOnThreshold = energy >= VAD_SEGMENT_CONFIG.speechOnThreshold;
    const isAboveOffThreshold = energy >= VAD_SEGMENT_CONFIG.speechOffThreshold;

    switch (this.state) {
      case 'idle':
        if (isAboveOnThreshold) {
          // Speech started - transition to speech state
          this.state = 'speech';
          this.speechStartTime = Date.now();
          // Include pre-roll buffer at start of speech
          this.speechBuffer = [...this.preRollBuffer];
          this.speechBuffer.push(frame);
          this.hangoverCounter = 0;
          sttLog(`[VADSegment] Speech started, energy=${energy.toFixed(4)}`);
        }
        break;

      case 'speech':
        this.speechBuffer.push(frame);

        if (isAboveOffThreshold) {
          // Still speaking - reset hangover
          this.hangoverCounter = 0;
        } else {
          // Energy dropped below off threshold - start hangover
          this.hangoverCounter++;
          if (this.hangoverCounter >= this.hangoverFrames) {
            // Hangover expired - transition to post_speech
            this.state = 'post_speech';
            this.postRollCounter = 0;
            sttLog(`[VADSegment] Hangover expired, entering post_speech`);
          }
        }

        // Check for forced flush (max duration)
        if (this.speechBuffer.length >= this.maxSegmentFrames) {
          sttLog(`[VADSegment] Max duration reached, forced flush`);
          return this.emitSegment(true);
        }
        break;

      case 'post_speech':
        // Continue capturing post-roll
        this.speechBuffer.push(frame);
        this.postRollCounter++;

        if (isAboveOnThreshold) {
          // Speech resumed during post-roll - go back to speech
          this.state = 'speech';
          this.hangoverCounter = 0;
          sttLog(`[VADSegment] Speech resumed during post-roll`);
        } else if (this.postRollCounter >= this.postRollFrames) {
          // Post-roll complete - emit segment
          return this.emitSegment(false);
        }
        break;
    }

    return null;
  }

  /**
   * Emit the current segment and reset state.
   */
  private emitSegment(forcedFlush: boolean): VADSegmentResult | null {
    if (this.speechBuffer.length < this.minSegmentFrames) {
      // Segment too short - discard
      sttLog(`[VADSegment] Segment too short (${this.speechBuffer.length} frames), discarding`);
      this.reset();
      return null;
    }

    const segment = Buffer.concat(this.speechBuffer);
    const durationMs = (segment.length / 2 / this.sampleRate) * 1000;

    sttLog(`[VADSegment] Emitting segment: ${durationMs.toFixed(0)}ms, forcedFlush=${forcedFlush}`);

    this.reset();

    return {
      segment,
      durationMs,
      forcedFlush,
    };
  }

  /**
   * Force emit current segment (for external triggers like wake word detection).
   */
  forceEmit(): VADSegmentResult | null {
    if (this.speechBuffer.length === 0) return null;
    return this.emitSegment(true);
  }

  /**
   * Reset the controller state.
   */
  reset(): void {
    this.state = 'idle';
    this.speechBuffer = [];
    this.speechStartTime = null;
    this.hangoverCounter = 0;
    this.postRollCounter = 0;
    // Keep pre-roll buffer for next segment
  }

  /**
   * Check if currently in speech state.
   */
  isSpeaking(): boolean {
    return this.state === 'speech' || this.state === 'post_speech';
  }

  /**
   * Get current state.
   */
  getState(): VADState {
    return this.state;
  }

  /**
   * Get current speech duration in ms.
   */
  getSpeechDurationMs(): number {
    if (!this.speechStartTime) return 0;
    return Date.now() - this.speechStartTime;
  }
}

/**
 * Detect and remove clipped regions (mic pops, artifacts) from audio.
 * Clipping appears as many consecutive samples at or near max amplitude.
 */
export function removeClipping(pcmData: Buffer): Buffer {
  const samples = pcmData.length / 2;
  const CLIP_THRESHOLD = 32000;
  const MIN_CLIP_RUN = 10;
  const FADE_SAMPLES = 50;

  // Find clipped regions
  const clippedRegions: Array<{ start: number; end: number }> = [];
  let clipStart = -1;

  for (let i = 0; i < samples; i++) {
    const sample = Math.abs(pcmData.readInt16LE(i * 2));
    const isClipped = sample >= CLIP_THRESHOLD;

    if (isClipped && clipStart === -1) {
      clipStart = i;
    } else if (!isClipped && clipStart !== -1) {
      const runLength = i - clipStart;
      if (runLength >= MIN_CLIP_RUN) {
        clippedRegions.push({ start: clipStart, end: i });
      }
      clipStart = -1;
    }
  }

  if (clipStart !== -1 && samples - clipStart >= MIN_CLIP_RUN) {
    clippedRegions.push({ start: clipStart, end: samples });
  }

  if (clippedRegions.length === 0) {
    return pcmData;
  }

  sttLog(`🔊 [STT] Detected ${clippedRegions.length} clipped region(s), removing artifacts`);

  const outputBuffer = Buffer.from(pcmData);
  for (const region of clippedRegions) {
    const expandedStart = Math.max(0, region.start - FADE_SAMPLES);
    const expandedEnd = Math.min(samples, region.end + FADE_SAMPLES);

    for (let i = expandedStart; i < expandedEnd; i++) {
      outputBuffer.writeInt16LE(0, i * 2);
    }

    const fadeEnd = Math.min(samples, expandedEnd + FADE_SAMPLES);
    for (let i = expandedEnd; i < fadeEnd; i++) {
      const fadeRatio = (i - expandedEnd) / FADE_SAMPLES;
      const sample = pcmData.readInt16LE(i * 2);
      outputBuffer.writeInt16LE(Math.round(sample * fadeRatio), i * 2);
    }

    const fadeStart = Math.max(0, expandedStart - FADE_SAMPLES);
    for (let i = fadeStart; i < expandedStart; i++) {
      const fadeRatio = (expandedStart - i) / FADE_SAMPLES;
      const sample = pcmData.readInt16LE(i * 2);
      outputBuffer.writeInt16LE(Math.round(sample * (1 - fadeRatio)), i * 2);
    }
  }

  return outputBuffer;
}

/**
 * Normalize audio PCM data to target peak level for better transcription.
 * Target: -3dB (about 23000 out of 32767 max for 16-bit audio)
 */
export function normalizeAudio(pcmData: Buffer): Buffer {
  const declippedData = removeClipping(pcmData);

  const samples = declippedData.length / 2;
  const TARGET_PEAK = 23000;
  const MIN_PEAK = 50;
  const MAX_GAIN = 50;

  let maxAbsSample = 0;
  for (let i = 0; i < samples; i++) {
    const sample = declippedData.readInt16LE(i * 2);
    maxAbsSample = Math.max(maxAbsSample, Math.abs(sample));
  }

  sttLog(`🔊 [STT] Audio peak: ${maxAbsSample} (${(20 * Math.log10(maxAbsSample / 32767)) | 0}dB)`);

  if (maxAbsSample >= TARGET_PEAK) {
    return declippedData;
  }
  if (maxAbsSample < MIN_PEAK) {
    sttLog(`🔊 [STT] Audio is silence (peak=${maxAbsSample}), skipping normalization`);
    return declippedData;
  }

  let gain = TARGET_PEAK / maxAbsSample;
  if (gain > MAX_GAIN) {
    sttLog(`🔊 [STT] Capping gain from ${gain.toFixed(1)}x to ${MAX_GAIN}x`);
    gain = MAX_GAIN;
  }
  sttLog(`🔊 [STT] Normalizing audio: peak=${maxAbsSample}, gain=${gain.toFixed(2)}x`);

  const normalizedBuffer = Buffer.alloc(declippedData.length);
  for (let i = 0; i < samples; i++) {
    const sample = declippedData.readInt16LE(i * 2);
    let amplified = Math.round(sample * gain);
    amplified = Math.max(-32768, Math.min(32767, amplified));
    normalizedBuffer.writeInt16LE(amplified, i * 2);
  }

  return normalizedBuffer;
}

/**
 * Trim leading and trailing silence from audio.
 */
export function trimSilence(
  audioBuffer: Buffer,
  options: {
    silenceThreshold?: number;
    chunkSizeMs?: number;
    minDurationMs?: number;
  } = {}
): Buffer {
  const { silenceThreshold = 0.01, chunkSizeMs = 250, minDurationMs = 500 } = options;

  const chunkSize = Math.floor(
    (VAD_CONFIG.sampleRate * VAD_CONFIG.bytesPerSample * chunkSizeMs) / 1000
  );
  const minBytes = Math.floor(
    (VAD_CONFIG.sampleRate * VAD_CONFIG.bytesPerSample * minDurationMs) / 1000
  );

  // Find first chunk with speech
  let trimStart = 0;
  for (let i = 0; i < audioBuffer.length - chunkSize; i += chunkSize) {
    const chunk = audioBuffer.subarray(i, i + chunkSize);
    const chunkEnergy = calculateEnergy(chunk);
    if (chunkEnergy > silenceThreshold) {
      trimStart = Math.max(0, i - chunkSize);
      break;
    }
  }

  // Find last chunk with speech
  let trimEnd = audioBuffer.length;
  for (let i = audioBuffer.length - chunkSize; i >= trimStart; i -= chunkSize) {
    const chunk = audioBuffer.subarray(i, Math.min(i + chunkSize, audioBuffer.length));
    const chunkEnergy = calculateEnergy(chunk);
    if (chunkEnergy > silenceThreshold) {
      trimEnd = Math.min(audioBuffer.length, i + chunkSize * 2);
      break;
    }
  }

  const trimmed = audioBuffer.subarray(trimStart, trimEnd);

  // Don't trim if it would leave less than minimum duration
  if (trimmed.length < minBytes && audioBuffer.length >= minBytes) {
    return audioBuffer;
  }

  if (trimStart > 0 || trimEnd < audioBuffer.length) {
    const leadingMs = (trimStart / (VAD_CONFIG.sampleRate * VAD_CONFIG.bytesPerSample)) * 1000;
    const trailingMs =
      ((audioBuffer.length - trimEnd) / (VAD_CONFIG.sampleRate * VAD_CONFIG.bytesPerSample)) * 1000;
    sttLog(
      `🔊 [STT] Trimmed ${leadingMs.toFixed(0)}ms leading + ${trailingMs.toFixed(0)}ms trailing silence`
    );
  }

  return trimmed;
}

/**
 * Write PCM audio to WAV file.
 */
export function writeWavFile(
  filePath: string,
  pcmData: Buffer,
  sampleRate: number = VAD_CONFIG.sampleRate
): void {
  const normalizedData = normalizeAudio(pcmData);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + normalizedData.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(normalizedData.length, 40);

  fs.writeFileSync(filePath, Buffer.concat([header, normalizedData]));
}

// ─── VoiceSTTService ──────────────────────────────────────────────────────────

class VoiceSTTService {
  private streamingSessions = new Map<string, StreamingSession>();

  /**
   * Get STT settings from SystemSettingsService.
   * Returns provider, model, and endpoint info.
   */
  private async getSTTSettings(): Promise<{
    provider: 'whisper' | 'custom';
    model: string;
    endpointId?: string;
    customEndpoints?: any[];
  }> {
    try {
      const SystemSettingsService = container.resolve('SystemSettingsService') as any;
      const settings = await SystemSettingsService.getSettings();
      const ps = settings?.providerSettings;

      return {
        provider: ps?.sttProvider || 'whisper',
        model: ps?.sttModel || WHISPER_MODEL,
        endpointId: ps?.sttEndpointId,
        customEndpoints: ps?.customEndpoints,
      };
    } catch (error) {
      sttLog(`⚠️ [STT] Failed to get settings, using defaults: ${error}`);
      return { provider: 'whisper', model: WHISPER_MODEL };
    }
  }

  /**
   * Transcribe audio buffer to text.
   * Automatically routes to custom endpoint or local Whisper based on settings.
   */
  async transcribe(
    audioBuffer: Buffer,
    options: TranscribeAudioOptions = {}
  ): Promise<TranscriptionResult> {
    // Check audio quality first
    const audioEnergy = calculateEnergy(audioBuffer);
    const MIN_AUDIO_ENERGY = 0.002;
    if (audioEnergy < MIN_AUDIO_ENERGY) {
      sttLog(`🎤 [STT] Audio energy too low (${audioEnergy.toFixed(6)}), skipping`);
      return { text: '', error: 'audio_too_quiet' };
    }

    // Apply noise suppression if enabled (DeepFilterNet)
    let processedAudio = audioBuffer;
    if (isNoiseSuppressionEnabled()) {
      try {
        const { audio: enhancedAudio, timeMs } = await enhanceAudio(audioBuffer);
        processedAudio = enhancedAudio;
        sttLog(`🔇 [STT] Noise suppression applied in ${timeMs.toFixed(0)}ms`);
      } catch (error) {
        sttLog(`⚠️ [STT] Noise suppression failed, using original audio: ${error}`);
        // Continue with original audio
      }
    }

    // Trim silence
    const trimmedAudio = trimSilence(processedAudio);

    // Get settings to determine routing
    const settings = await this.getSTTSettings();

    // Check if we should use a custom endpoint
    if (settings.provider === 'custom' && settings.endpointId) {
      const endpoint = findCustomEndpoint(settings.customEndpoints, settings.endpointId);

      if (endpoint && endpointSupportsSTT(endpoint)) {
        sttLog(`🎤 [STT] Using custom endpoint: ${endpoint.name}`);
        return this.transcribeWithCustom(trimmedAudio, endpoint, options);
      } else {
        sttLog(
          `⚠️ [STT] Custom endpoint not found or doesn't support STT, falling back to Whisper`
        );
      }
    }

    // Use local Whisper
    const model = (options.model || settings.model || WHISPER_MODEL) as WhisperModel;
    return this.transcribeWithWhisper(trimmedAudio, { ...options, model });
  }

  /**
   * Transcribe using a custom STT endpoint.
   */
  private async transcribeWithCustom(
    audioBuffer: Buffer,
    endpoint: any,
    options: TranscribeAudioOptions
  ): Promise<TranscriptionResult> {
    const {
      language,
      sampleRate = VAD_CONFIG.sampleRate,
      filterGibberish: doFilterGibberish = true,
    } = options;

    try {
      const result = await transcribeWithCustomEndpoint(endpoint, audioBuffer, {
        language,
        sampleRate,
        format: 'wav',
      });

      if (result.error) {
        sttLog(`⚠️ [STT] Custom endpoint error, falling back to Whisper: ${result.error}`);
        // Fall back to local Whisper
        return this.transcribeWithWhisper(audioBuffer, options);
      }

      const transcription = result.text || '';

      // Filter gibberish if enabled
      if (doFilterGibberish && transcription) {
        const gibberishResult = filterGibberish(transcription);
        if (gibberishResult.isGibberish && gibberishResult.confidence === 'high') {
          sttLog(`🎤 [STT] Gibberish filtered (${gibberishResult.reason}): "${transcription}"`);
          return {
            text: transcription,
            isGibberish: true,
            gibberishReason: gibberishResult.reason,
          };
        }
      }

      return {
        text: transcription,
        language: result.language,
        speakers: result.segments?.map(s => ({
          speaker: s.speaker || 'SPEAKER_00',
          text: s.text,
          start: s.start,
          end: s.end,
        })),
        speakerCount: result.speakerCount,
      };
    } catch (error) {
      sttLog(`❌ [STT] Custom endpoint exception, falling back to Whisper: ${error}`);
      return this.transcribeWithWhisper(audioBuffer, options);
    }
  }

  /**
   * Transcribe using local Whisper.
   */
  private async transcribeWithWhisper(
    audioBuffer: Buffer,
    options: TranscribeAudioOptions
  ): Promise<TranscriptionResult> {
    const {
      language,
      diarize = false,
      model = WHISPER_MODEL,
      streaming = STREAMING_STT_ENABLED,
      onPartial,
      skipConfidenceFilter = false,
      sampleRate = VAD_CONFIG.sampleRate,
      filterGibberish: doFilterGibberish = true,
    } = options;

    // Check if we need file I/O (for diarization or streaming)
    const needsFileIO = diarize || streaming;

    const transcribeOptions: TranscribeOptions = {
      model,
      language,
      skipConfidenceFilter,
    };

    let transcription = '';
    let speakerSegments: SpeakerSegment[] = [];
    let speakerCount = 0;

    try {
      if (needsFileIO) {
        // Write to temp file
        const tempDir = os.tmpdir();
        const timestamp = Date.now();
        const audioPath = path.join(tempDir, `voice-stt-${timestamp}.wav`);
        writeWavFile(audioPath, audioBuffer, sampleRate);

        try {
          if (streaming && !diarize) {
            // Streaming transcription
            const collectedSegments: string[] = [];
            const streamResult = await transcribeAudioStreaming(audioPath, transcribeOptions, {
              onSegment: segment => {
                if (segment.text && typeof segment.text === 'string') {
                  collectedSegments.push(segment.text.trim());
                  const partialText = collectedSegments.join(' ').trim();
                  if (partialText.length > 0 && onPartial) {
                    onPartial(partialText);
                  }
                }
              },
            });

            if (streamResult.error) {
              return { text: '', error: streamResult.error };
            }

            transcription = collectedSegments.join(' ').trim();

            // Fallback to batch if no result
            if (!transcription) {
              const batchResult = await transcribeAudio(audioPath, transcribeOptions);
              if (batchResult.data?.text) {
                transcription = batchResult.data.text.trim();
              }
            }
          } else if (diarize) {
            // Diarized transcription
            const result = await transcribeAudioWithDiarization(audioPath, transcribeOptions);

            if (result.error) {
              // Fallback to basic transcription
              sttLog(`⚠️ [STT] Diarization failed, falling back: ${result.error}`);
              const fallbackResult = await transcribeAudio(audioPath, transcribeOptions);
              if (fallbackResult.data?.text) {
                transcription = fallbackResult.data.text.trim();
              }
            } else if (result.data) {
              transcription = result.data.text?.trim() || '';
              speakerCount = result.data.speaker_count || 0;
              speakerSegments = (result.data.segments || []).map((seg: WhisperSpeakerSegment) => ({
                speaker: seg.speaker,
                text: seg.text,
                start: seg.start,
                end: seg.end,
              }));
            }
          }
        } finally {
          // Clean up temp file
          try {
            fs.unlinkSync(audioPath);
          } catch {
            // Ignore
          }
        }
      } else {
        // Direct buffer transcription (fastest)
        const normalizedAudio = normalizeAudio(audioBuffer);
        const result = await transcribeAudioBuffer(normalizedAudio, transcribeOptions);

        if (result.data?.text) {
          transcription = result.data.text.trim();
        } else if (result.error) {
          return { text: '', error: result.error };
        }
      }

      // Filter gibberish if enabled
      if (doFilterGibberish && transcription) {
        const gibberishResult = filterGibberish(transcription);
        if (gibberishResult.isGibberish && gibberishResult.confidence === 'high') {
          sttLog(`🎤 [STT] Gibberish filtered (${gibberishResult.reason}): "${transcription}"`);
          return {
            text: transcription,
            isGibberish: true,
            gibberishReason: gibberishResult.reason,
          };
        }
      }

      return {
        text: transcription,
        speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
        speakerCount: speakerCount > 0 ? speakerCount : undefined,
      };
    } catch (error) {
      sttLog(`❌ [STT] Transcription error: ${error}`);
      return {
        text: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Quick transcription for wake word detection.
   * Uses smaller model and English-only for speed.
   */
  async transcribeForWakeWord(audioBuffer: Buffer): Promise<TranscriptionResult> {
    const model = (process.env.AGLIT_STT_MODEL as WhisperModel) || 'small';
    return this.transcribe(audioBuffer, {
      model,
      language: 'en',
      skipConfidenceFilter: true,
      filterGibberish: false,
    });
  }

  /**
   * Check if transcription appears complete.
   */
  checkCompleteness(text: string): 'complete' | 'incomplete' | 'uncertain' {
    return checkCompleteness(text);
  }

  /**
   * Filter gibberish from transcription.
   */
  filterGibberish(text: string): GibberishFilterResult {
    return filterGibberish(text);
  }

  /**
   * Prewarm STT models for faster first transcription.
   */
  async prewarm(): Promise<void> {
    try {
      await prewarmWhisper();
      sttLog('✅ [STT] Whisper prewarmed');

      if (STREAMING_STT_ENABLED) {
        await prewarmStreamingSTT();
        sttLog('✅ [STT] Streaming STT prewarmed');
      }

      if (isNoiseSuppressionEnabled()) {
        await prewarmNoiseSuppression();
        sttLog('✅ [STT] Noise suppression prewarmed');
      }
    } catch (error) {
      sttLog(`⚠️ [STT] Prewarm error: ${error}`);
    }
  }

  /**
   * Check if streaming STT is available.
   */
  isStreamingAvailable(): boolean {
    return STREAMING_STT_ENABLED && isStreamingAvailable();
  }

  /**
   * Create a streaming STT session.
   */
  async createStreamingSessionWithCallbacks(
    sessionId: string,
    callbacks: {
      onPartial?: (text: string) => void;
      onFinal?: (text: string) => void;
      onError?: (error: string) => void;
    },
    options?: { language?: string }
  ): Promise<StreamingSession | null> {
    if (!this.isStreamingAvailable()) {
      return null;
    }

    try {
      const session = createStreamingSession(sessionId, options);

      session.on('partial', (event: STTStreamEvent) => {
        if (event.text && callbacks.onPartial) {
          callbacks.onPartial(event.text);
        }
      });

      session.on('final', (event: STTStreamEvent) => {
        if (event.text && callbacks.onFinal) {
          callbacks.onFinal(event.text);
        }
      });

      session.on('error', (event: STTStreamEvent) => {
        if (event.error && callbacks.onError) {
          callbacks.onError(event.error);
        }
      });

      this.streamingSessions.set(sessionId, session);
      return session;
    } catch (error) {
      sttLog(`⚠️ [STT] Failed to create streaming session: ${error}`);
      return null;
    }
  }

  /**
   * Close a streaming STT session.
   */
  closeStreamingSession(sessionId: string): void {
    const session = this.streamingSessions.get(sessionId);
    if (session) {
      try {
        if (typeof session.destroy === 'function') {
          session.destroy();
        }
      } catch {
        // Ignore cleanup errors
      }
      this.streamingSessions.delete(sessionId);
    }
  }

  /**
   * Get streaming session by ID.
   */
  getStreamingSession(sessionId: string): StreamingSession | undefined {
    return this.streamingSessions.get(sessionId);
  }
}

// Singleton instance
export const voiceSTTService = new VoiceSTTService();

// Re-export types and functions from stt-bridge for centralized imports
export type { TranscribeOptions, WhisperSpeakerSegment } from '../stt-bridge';
export type { GibberishFilterResult };
export { filterGibberish };
export {
  transcribeAudio,
  transcribeAudioBuffer,
  transcribeAudioStreaming,
  transcribeAudioWithDiarization,
  prewarmWhisper,
} from '../stt-bridge';

// Re-export streaming STT functions
export {
  createStreamingSession,
  prewarmStreamingSTT,
  isStreamingAvailable,
} from '../streaming-stt-bridge';
export type { StreamingSession, STTStreamEvent } from '../streaming-stt-bridge';

// Re-export noise suppression functions
export {
  enhanceAudio,
  isNoiseSuppressionEnabled,
  prewarmNoiseSuppression,
  isNoiseSuppressionAvailable,
  stopNoiseSuppression,
} from '../noise-suppression-bridge';
