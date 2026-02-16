/**
 * Voice TTS Service
 *
 * Single source of truth for Text-to-Speech queue management.
 * Handles queue processing, caching, sentence chunking, and text preprocessing.
 * Uses callbacks for actual audio streaming (provided by VoiceWebSocketService).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import {
  getVoiceForLanguage,
  resolveVoiceAndLanguage,
  synthesizeToFile,
  KokoroLangCode,
} from '../tool/first-party-providers/system/tools/kokoro-bridge';
import {
  substituteVariables,
  stripNamespaceMarkers,
} from '../tool/first-party-providers/system/tools/avatar-tool';
import { ROOT_AGENT_FILLER_PHRASES } from '../agent/system/root-agent';
import { container } from 'tsyringe';
import { PathManager } from '../../utils/path-manager';
import { normalizeSpeechTextForTts } from './speech-text-normalizer';

// ─── Logging ──────────────────────────────────────────────────────────────────

const VOICE_DEBUG_ENABLED = process.env.AGLIT_VOICE_DEBUG !== '0';
const TTS_DEBUG_ENABLED = process.env.AGLIT_SAVE_TTS_DEBUG === '1';
const VOICE_LOG_PATH = path.join(PathManager.getUserDataPath(), 'logs', 'voice-tts.log');
const TTS_DEBUG_DIR = path.join(PathManager.getUserDataPath(), 'logs', 'voice-tts-debug');

function ttsLog(...args: unknown[]): void {
  if (!VOICE_DEBUG_ENABLED) return;
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] ${args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

// ─── TTS Cache ────────────────────────────────────────────────────────────────

const TTS_CACHE_DIR = path.join(PathManager.getUserDataPath(), 'cache', 'tts');
const TTS_CACHE_ENABLED = false;

if (TTS_CACHE_ENABLED) {
  // Ensure cache directory exists
  try {
    if (!fs.existsSync(TTS_CACHE_DIR)) {
      fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
    }
  } catch (e) {
    console.warn(`⚠️ [VoiceTTS] Failed to create cache directory: ${e}`);
  }
}

/**
 * Generate a cache key for TTS audio based on config + text.
 * Uses the configured voice settings (not resolved/blended) for consistency.
 */
export function getTTSCacheKey(
  text: string,
  config: { provider?: string; voice: string; speed: number; lang: string }
): string {
  const normalized = [
    config.provider || 'kokoro',
    config.voice,
    config.speed.toFixed(2),
    config.lang,
    text.trim().toLowerCase(),
  ].join('|');
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

/**
 * Get the path for a cached TTS audio file.
 */
export function getTTSCachePath(cacheKey: string): string {
  return path.join(TTS_CACHE_DIR, `${cacheKey}.wav`);
}

function getTtsOutputPath(cacheKey?: string): string {
  if (TTS_CACHE_ENABLED && cacheKey) {
    return getTTSCachePath(cacheKey);
  }
  return path.join(os.tmpdir(), `aglit-tts-${randomUUID()}.wav`);
}

function cleanupTempTtsPath(filePath: string): void {
  if (TTS_CACHE_ENABLED) {
    return;
  }
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (error) {
    ttsLog(`⚠️ [TTS] Failed to remove temp audio: ${error}`);
  }
}

// ─── Text Processing ──────────────────────────────────────────────────────────

/**
 * Strip parenthetical content from text before TTS.
 * Removes: (text), [text], and their contents.
 */
export function stripParentheticals(text: string): string {
  return text
    .replace(/\([^)]*\)/g, '') // Remove (parentheses)
    .replace(/\[[^\]]*\]/g, '') // Remove [brackets]
    .replace(/\s{2,}/g, ' ') // Collapse multiple spaces
    .trim();
}

function normalizeTtsTextForDedupe(text: string): string {
  const cleaned = stripNamespaceMarkers(text);
  return cleaned.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Split text into sentence-sized chunks for low-latency TTS streaming.
 * First sentence starts playing while remaining sentences are generated.
 */
export function splitIntoSentenceChunks(text: string): string[] {
  if (!text || !text.trim()) return [];

  const lines = text
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean);
  const chunks: string[] = [];

  for (const line of lines) {
    const isBullet = /^[\*\-•]\s+/.test(line) || /^\d+\.\s+/.test(line);

    if (isBullet) {
      const cleaned = line
        .replace(/^[\*\-•]\s+/, '')
        .replace(/^\d+\.\s+/, '')
        .trim();
      if (cleaned) chunks.push(cleaned);
    } else {
      const sentences = line.split(/(?<=[.!?。！？])\s+/).filter(Boolean);
      for (const sentence of sentences) {
        const trimmed = sentence.trim();
        if (trimmed) chunks.push(trimmed);
      }
    }
  }

  return chunks;
}

/**
 * Extract a speakable chunk from streaming text (sentence boundary detection).
 */
export function extractSpeakableChunk(text: string): { chunk?: string; rest: string } {
  if (!text) return { rest: '' };

  // Look for sentence boundaries
  const match = text.match(/^(.+?[.!?。！？])\s*(.*)$/s);
  if (match) {
    return { chunk: match[1].trim(), rest: match[2] };
  }

  // If text is long enough without punctuation, force a break at comma or space
  if (text.length > 200) {
    const commaIdx = text.lastIndexOf(',', 150);
    if (commaIdx > 50) {
      return { chunk: text.slice(0, commaIdx + 1).trim(), rest: text.slice(commaIdx + 1).trim() };
    }
    const spaceIdx = text.lastIndexOf(' ', 150);
    if (spaceIdx > 50) {
      return { chunk: text.slice(0, spaceIdx).trim(), rest: text.slice(spaceIdx + 1).trim() };
    }
  }

  return { rest: text };
}

// ─── Types ────────────────────────────────────────────────────────────────────

/** Item in the server-side speech queue */
export interface SpeechQueueItem {
  id: string;
  text: string;
  queuedAt: number;
  resolve: () => void;
  reject: (error: Error) => void;
}

/** TTS configuration for a session */
export interface TTSConfig {
  voice: string;
  lang: string;
  speed: number;
  language?: string;
  ttsVoice?: string;
  ttsSpeed?: number;
}

/** Callbacks for TTS streaming (provided by VoiceWebSocketService) */
export interface TTSStreamCallbacks {
  startStream: (format: string) => boolean;
  sendChunk: (chunk: Buffer) => void;
  endStream: (format: string) => void;
  isDisabled: () => boolean;
  /** Send the text being spoken to sync UI display with TTS (1:1 text/speech) */
  sendText?: (text: string) => void;
}

// ─── Session Queue State ──────────────────────────────────────────────────────

interface SessionQueueState {
  queue: SpeechQueueItem[];
  isProcessing: boolean;
  callbacks: TTSStreamCallbacks | null;
  config: TTSConfig; // Store config per session for consistent voice settings
  lastQueuedText?: string;
  lastQueuedAt?: number;
}

// ─── VoiceTTSService ──────────────────────────────────────────────────────────

class VoiceTTSService {
  private sessions = new Map<string, SessionQueueState>();

  /**
   * Initialize a TTS session with streaming callbacks and voice config.
   */
  initSession(chatSessionId: string, callbacks: TTSStreamCallbacks, config: TTSConfig): void {
    const existing = this.sessions.get(chatSessionId);
    if (existing) {
      existing.callbacks = callbacks;
      existing.config = config;
      if (existing.queue.length > 0 && !existing.isProcessing) {
        void this.processQueue(chatSessionId, existing.config);
      }
      return;
    }

    this.sessions.set(chatSessionId, {
      queue: [],
      isProcessing: false,
      callbacks,
      config,
    });
  }

  /**
   * Update callbacks for a session (e.g., when WebSocket reconnects).
   */
  updateCallbacks(chatSessionId: string, callbacks: TTSStreamCallbacks): void {
    const state = this.sessions.get(chatSessionId);
    if (state) {
      state.callbacks = callbacks;
      if (state.queue.length > 0 && !state.isProcessing) {
        void this.processQueue(chatSessionId, state.config);
      }
    }
  }

  /**
   * Update config for a session (e.g., when voice settings change).
   */
  updateConfig(chatSessionId: string, config: TTSConfig): void {
    const state = this.sessions.get(chatSessionId);
    if (state) {
      state.config = config;
    }
  }

  /**
   * Remove a TTS session and clear its queue.
   */
  removeSession(chatSessionId: string): void {
    const state = this.sessions.get(chatSessionId);
    if (state) {
      state.queue.forEach(item => item.resolve());
      state.queue = [];
      this.sessions.delete(chatSessionId);
    }
  }

  /**
   * Check if a session exists.
   */
  hasSession(chatSessionId: string): boolean {
    return this.sessions.has(chatSessionId);
  }

  /**
   * Check if a session exists AND has callbacks ready for TTS.
   * Use this to check if queueSpeech will actually process audio.
   */
  canSpeak(chatSessionId: string): boolean {
    const state = this.sessions.get(chatSessionId);
    return Boolean(state?.callbacks);
  }

  /**
   * Queue speech for TTS playback (FIFO).
   * Config is optional - uses stored session config if not provided.
   */
  queueSpeech(chatSessionId: string, text: string, config?: TTSConfig): Promise<void> {
    let state = this.sessions.get(chatSessionId);
    if (!state) {
      const fallbackConfig: TTSConfig = config || {
        voice: '',
        lang: 'en',
        speed: 1.3,
        language: 'en',
        ttsVoice: '',
        ttsSpeed: 1.3,
      };
      state = {
        queue: [],
        isProcessing: false,
        callbacks: null,
        config: fallbackConfig,
      };
      this.sessions.set(chatSessionId, state);
    }

    // Use provided config or fall back to stored session config
    const effectiveConfig = config || state.config;
    state.config = effectiveConfig;

    const normalized = normalizeTtsTextForDedupe(text);
    const now = Date.now();
    if (
      normalized &&
      state.lastQueuedText === normalized &&
      state.lastQueuedAt &&
      now - state.lastQueuedAt < 1500
    ) {
      ttsLog(`Dedupe: skipping duplicate speech within 1.5s: "${text.slice(0, 50)}..."`);
      return Promise.resolve();
    }
    state.lastQueuedText = normalized || state.lastQueuedText;
    state.lastQueuedAt = now;

    console.log(
      `[VoiceTTS] queueSpeech: chatSessionId=${chatSessionId}, text="${text.slice(0, 50)}..."`
    );

    // Ensure avatar uses typing animation for thinking/tool-reason speech unless
    // the text already carries an action marker.
    const needsTypingAnimation = !/^\s*\{\s*\$?action:/i.test(text);
    const textWithAnimation = needsTypingAnimation ? `\${action:typing} ${text}` : text;

    // Capture state to ensure it's defined for the closure
    const sessionState = state;
    return new Promise<void>((resolve, reject) => {
      const item: SpeechQueueItem = {
        id: `speech_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        text: textWithAnimation.trim(),
        queuedAt: Date.now(),
        resolve,
        reject,
      };

      sessionState.queue.push(item);
      ttsLog(`🗣️ [TTS] Queued: "${text.slice(0, 50)}..."`);

      // Start processing if not already running and callbacks are ready
      if (sessionState.callbacks) {
        void this.processQueue(chatSessionId, effectiveConfig);
      }
    });
  }

  /**
   * Process the speech queue (FIFO).
   */
  private async processQueue(chatSessionId: string, config: TTSConfig): Promise<void> {
    const state = this.sessions.get(chatSessionId);
    if (!state || state.isProcessing || state.queue.length === 0 || !state.callbacks) {
      return;
    }

    state.isProcessing = true;
    const callbacks = state.callbacks;

    // Speed from config (voice/lang resolved per-item for language detection)
    const speed = config.ttsSpeed || config.speed || 1.2;
    const requestedVoice = config.ttsVoice || config.voice;
    const requestedLang = config.language || config.lang || 'en';

    // Debug: log voice config to trace why it might be empty
    console.log(
      `🔊 [TTS:DEBUG] processQueue config: ttsVoice="${config.ttsVoice}", voice="${config.voice}", resolved="${requestedVoice}"`
    );

    while (state.queue.length > 0) {
      const item = state.queue.shift();
      if (!item || !item.text) {
        item?.resolve();
        continue;
      }

      try {
        const dequeuedAt = Date.now();
        const queuedAt = item.queuedAt || dequeuedAt;
        const queueWaitMs = dequeuedAt - queuedAt;
        let firstChunkSentAt: number | null = null;
        const markFirstChunk = () => {
          if (firstChunkSentAt) return;
          firstChunkSentAt = Date.now();
          ttsLog(
            `⏱️ [TTS] First audio chunk after ${firstChunkSentAt - queuedAt}ms (queueWait=${queueWaitMs}ms, processing=${firstChunkSentAt - dequeuedAt}ms)`
          );
        };

        let processedText = item.text;
        try {
          processedText = await substituteVariables(item.text);
        } catch (error) {
          ttsLog(`⚠️ [TTS] Failed to substitute variables: ${error}`);
        }

        // Strip action/emotion markers (e.g., ${action:typing}) - these control animations, not speech
        processedText = stripNamespaceMarkers(processedText);

        // Keep visible text aligned with bot text in voice chat.
        const cleanedText = processedText.replace(/\s+/g, ' ').trim();
        if (!cleanedText) {
          item.resolve();
          continue;
        }

        // Normalize technical strings specifically for speech synthesis.
        const normalizedSpeechText = normalizeSpeechTextForTts(cleanedText);
        if (!normalizedSpeechText) {
          item.resolve();
          continue;
        }

        // Split speech items into sentences for lower UPL
        const chunks = splitIntoSentenceChunks(normalizedSpeechText);

        if (chunks.length === 0) {
          item.resolve();
          continue;
        }

        ttsLog(
          `⏱️ [TTS] Dequeued: queueWait=${queueWaitMs}ms text="${cleanedText.slice(0, 50)}..."`
        );
        ttsLog(`🔊 [TTS] Processing: ${chunks.length} chunk(s)`);

        // Send the text being spoken to sync UI (1:1 text/speech)
        if (callbacks.sendText) {
          callbacks.sendText(cleanedText);
        }

        // Start TTS stream ONCE for all chunks (not per-chunk)
        const streamStarted = callbacks.startStream('wav');
        if (!streamStarted) {
          ttsLog(`⚠️ [TTS] startStream returned false - skipping speech`);
          item.resolve();
          continue;
        }

        // Pipeline: pre-generate next chunk while streaming current one
        // pendingAudio holds pre-generated audio for the CURRENT chunk (generated in previous iteration)
        let pendingAudio: { audio: Buffer; cachePath: string; voice: string; lang: string } | null =
          null;
        let nextGenPromise: Promise<{
          audio: Buffer | null;
          error?: string;
          cachePath: string;
          voice: string;
          lang: string;
        }> | null = null;
        let anyChunkSent = false;
        const debugChunks: Buffer[] | null = TTS_DEBUG_ENABLED ? [] : null;

        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i];
          if (!chunk) continue;

          // Resolve voice and language per chunk
          const resolved = resolveVoiceAndLanguage(requestedVoice, requestedLang, chunk);
          const voice = resolved.voice;
          const lang = resolved.lang;

          // Check cache
          const cacheKey = TTS_CACHE_ENABLED
            ? getTTSCacheKey(chunk, {
                voice: requestedVoice || 'am_adam:0.5+af_nicole:0.5',
                speed,
                lang: requestedLang,
              })
            : undefined;
          const cachePath = getTtsOutputPath(cacheKey);
          const hasCachedAudio = TTS_CACHE_ENABLED && fs.existsSync(cachePath);

          // Wait for any pending pre-generation from previous iteration
          if (nextGenPromise) {
            const result = await nextGenPromise;
            nextGenPromise = null;
            if (result.audio && !result.error) {
              pendingAudio = {
                audio: result.audio,
                cachePath: result.cachePath,
                voice: result.voice,
                lang: result.lang,
              };
            }
          }

          // Determine audio source and start streaming
          let audioToStream: Buffer | null = null;
          let streamingNow = false;

          if (hasCachedAudio) {
            ttsLog(`📦 [TTS] Using cached: ${cacheKey}`);
            audioToStream = fs.readFileSync(cachePath);
          } else if (pendingAudio) {
            ttsLog(`⚡ [TTS] Using pre-generated audio`);
            audioToStream = pendingAudio.audio;
            // Cache it in background
            if (TTS_CACHE_ENABLED) {
              void synthesizeToFile(chunk, pendingAudio.cachePath, {
                voice: pendingAudio.voice,
                speed,
                lang: pendingAudio.lang as KokoroLangCode,
                preprocessText: false,
              }).catch(() => {});
            } else {
              cleanupTempTtsPath(pendingAudio.cachePath);
            }
            pendingAudio = null;
          } else {
            streamingNow = true;
          }

          // Start pre-generating NEXT chunk while we stream/send current
          const nextChunk = chunks[i + 1];
          if (nextChunk) {
            const nextResolved = resolveVoiceAndLanguage(requestedVoice, requestedLang, nextChunk);
            const nextCacheKey = TTS_CACHE_ENABLED
              ? getTTSCacheKey(nextChunk, {
                  voice: requestedVoice || 'am_adam:0.5+af_nicole:0.5',
                  speed,
                  lang: requestedLang,
                })
              : undefined;
            const nextCachePath = getTtsOutputPath(nextCacheKey);
            if (!TTS_CACHE_ENABLED || !fs.existsSync(nextCachePath)) {
              ttsLog(`🔄 [TTS] Pre-generating chunk ${i + 1}...`);
              // Pre-generate to cache file, then read it when needed
              nextGenPromise = synthesizeToFile(nextChunk, nextCachePath, {
                voice: nextResolved.voice,
                speed,
                lang: nextResolved.lang as KokoroLangCode,
                preprocessText: false,
              }).then(result => {
                const audio =
                  result.success && fs.existsSync(nextCachePath)
                    ? fs.readFileSync(nextCachePath)
                    : null;
                if (!TTS_CACHE_ENABLED) {
                  cleanupTempTtsPath(nextCachePath);
                }
                return {
                  audio,
                  error: result.error,
                  cachePath: nextCachePath,
                  voice: nextResolved.voice,
                  lang: nextResolved.lang,
                };
              });
            }
          }

          // Now stream the audio - send complete WAV file (frontend needs complete file for decodeAudioData)
          if (audioToStream) {
            ttsLog(`📤 [TTS] Sending ${audioToStream.length} bytes`);
            markFirstChunk();
            callbacks.sendChunk(audioToStream);
            debugChunks?.push(audioToStream);
            anyChunkSent = true;
          } else if (streamingNow) {
            ttsLog(`🎤 [TTS] Generating: voice=${voice}, speed=${speed}, lang=${lang}`);
            // Generate complete WAV file and send it (frontend needs complete WAV for decodeAudioData)
            const synthStart = Date.now();
            const result = await synthesizeToFile(chunk, cachePath, {
              voice,
              speed,
              lang: lang as KokoroLangCode,
              preprocessText: false,
            });
            ttsLog(`⏱️ [TTS] synthesizeToFile ${Date.now() - synthStart}ms (voice=${voice})`);
            if (result.success && fs.existsSync(cachePath)) {
              const audioData = fs.readFileSync(cachePath);
              ttsLog(`📤 [TTS] Sending generated ${audioData.length} bytes`);
              markFirstChunk();
              callbacks.sendChunk(audioData);
              debugChunks?.push(audioData);
              anyChunkSent = true;
              if (!TTS_CACHE_ENABLED) {
                cleanupTempTtsPath(cachePath);
              }
            } else if (result.error) {
              ttsLog(`⚠️ [TTS] Error: ${result.error}`);
            }
          }
        }

        // End TTS stream ONCE after all chunks are sent
        if (anyChunkSent) {
          callbacks.endStream('wav');
        }

        if (TTS_DEBUG_ENABLED && debugChunks && debugChunks.length > 0) {
          try {
            fs.mkdirSync(TTS_DEBUG_DIR, { recursive: true });
            const debugPath = path.join(TTS_DEBUG_DIR, `tts-${chatSessionId}-${item.id}.wav`);
            await concatenateWavBuffers(debugChunks, debugPath);
            ttsLog(`🎧 [TTS] Saved debug audio: ${debugPath}`);
          } catch (error) {
            ttsLog(`⚠️ [TTS] Failed to save debug audio: ${error}`);
          }
        }

        // Clean up any remaining pre-gen promise
        if (nextGenPromise) {
          await nextGenPromise.catch(() => {});
        }

        item.resolve();
      } catch (error) {
        ttsLog(`⚠️ [TTS] Queue error: ${error}`);
        item.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }

    state.isProcessing = false;
  }

  /**
   * Clear the speech queue (e.g., on barge-in).
   */
  clearQueue(chatSessionId: string): void {
    const state = this.sessions.get(chatSessionId);
    if (state) {
      state.queue.forEach(item => item.resolve());
      state.queue = [];
      state.isProcessing = false;
    }
  }

  /**
   * Get queue length for a session.
   */
  getQueueLength(chatSessionId: string): number {
    return this.sessions.get(chatSessionId)?.queue.length ?? 0;
  }

  /**
   * Check if queue is currently processing.
   */
  isProcessing(chatSessionId: string): boolean {
    return this.sessions.get(chatSessionId)?.isProcessing ?? false;
  }

  /**
   * Get filler phrases for an agent.
   * Returns empty array if agent has no filler phrases configured.
   */
  async getFillerPhrases(agentId: string): Promise<string[]> {
    try {
      const AgentManagementService = container.resolve('AgentManagementService') as {
        getAgent: (id: string) => Promise<{ fillerPhrases?: string[] } | null>;
      };
      const agent = await AgentManagementService.getAgent(agentId);
      return agent?.fillerPhrases ?? [];
    } catch (error) {
      ttsLog(`⚠️ [TTS] Failed to get agent filler phrases: ${error}`);
    }
    return [];
  }

  /**
   * Speak a random filler phrase.
   * Does nothing if agent has no filler phrases configured.
   */
  async speakFiller(chatSessionId: string, agentId: string, config: TTSConfig): Promise<void> {
    const phrases = await this.getFillerPhrases(agentId);
    if (phrases.length === 0) {
      ttsLog(`🗣️ [TTS] No filler phrases configured, skipping`);
      return;
    }
    const filler = phrases[Math.floor(Math.random() * phrases.length)];
    ttsLog(`🗣️ [TTS] Speaking filler: "${filler}"`);
    return this.queueSpeech(chatSessionId, filler, config);
  }

  /**
   * Speak a specific filler/message.
   */
  async speakMessage(chatSessionId: string, text: string, config: TTSConfig): Promise<void> {
    return this.queueSpeech(chatSessionId, text, config);
  }
}

// Singleton instance
export const voiceTTSService = new VoiceTTSService();

// ─── TTS Cache Prewarming ─────────────────────────────────────────────────────

/**
 * Default TTS config for prewarming - matches default voice settings.
 * Uses the same config that will be used during actual TTS playback.
 */
const DEFAULT_PREWARM_CONFIG = {
  voice: 'af_nicole', // Simple voice for faster fallback
  speed: 1.2,
  lang: 'en-us' as const,
};

/**
 * Prewarm TTS cache by pre-generating audio for filler phrases.
 * Call this at startup after warmupKokoroEnvironment() to ensure
 * filler phrases play instantly when windowed chat opens.
 *
 * @param phrases - Phrases to prewarm (defaults to ROOT_AGENT_FILLER_PHRASES)
 * @param config - TTS config (defaults to standard voice settings)
 */
export async function prewarmTTSCache(
  phrases?: string[],
  config?: { voice?: string; speed?: number; lang?: string }
): Promise<void> {
  if (!TTS_CACHE_ENABLED) {
    return;
  }
  const phrasesToCache = phrases ?? ROOT_AGENT_FILLER_PHRASES;
  const voice = config?.voice ?? DEFAULT_PREWARM_CONFIG.voice;
  const speed = config?.speed ?? DEFAULT_PREWARM_CONFIG.speed;
  const lang = config?.lang ?? DEFAULT_PREWARM_CONFIG.lang;

  ttsLog(`🔥 [TTS] Prewarming ${phrasesToCache.length} phrases...`);

  let cached = 0;
  let generated = 0;

  for (const phrase of phrasesToCache) {
    // Strip action markers for caching consistency.
    const strippedMarkers = stripNamespaceMarkers(phrase);
    const cleanedPhrase = strippedMarkers.replace(/\s+/g, ' ').trim();
    if (!cleanedPhrase) continue;

    const cacheKey = getTTSCacheKey(cleanedPhrase, { voice, speed, lang });
    const cachePath = getTTSCachePath(cacheKey);

    // Skip if already cached
    if (fs.existsSync(cachePath)) {
      cached++;
      continue;
    }

    try {
      // Generate and cache the audio
      const result = await synthesizeToFile(cleanedPhrase, cachePath, {
        voice,
        speed,
        lang: lang as KokoroLangCode,
        preprocessText: false,
      });

      if (result.success) {
        generated++;
        ttsLog(`📦 [TTS] Cached: "${cleanedPhrase.slice(0, 30)}..."`);
      } else {
        ttsLog(`⚠️ [TTS] Failed to cache "${cleanedPhrase.slice(0, 30)}...": ${result.error}`);
      }
    } catch (error) {
      ttsLog(`⚠️ [TTS] Error caching "${cleanedPhrase.slice(0, 30)}...": ${error}`);
    }
  }

  ttsLog(`✅ [TTS] Prewarm complete: ${generated} generated, ${cached} already cached`);
  console.log(`🔥 [TTS] Prewarm complete: ${generated} new, ${cached} cached`);
}

// ─── Sentence-Split TTS for File Output ───────────────────────────────────────

/**
 * Generate speech with sentence splitting and pipelining, outputting to a single file.
 * Uses the same approach as the TTS queue: generate first sentence, pre-generate next
 * while processing current, concatenate all into final output.
 *
 * This reduces total generation time by parallelizing sentence generation.
 */
export async function generateSpeechWithSentenceSplitting(
  text: string,
  outputPath: string,
  config: { voice: string; speed: number; lang: string }
): Promise<{ success: boolean; error?: string }> {
  const { voice, speed, lang } = config;

  // Strip action markers only so spoken output stays aligned with visible text.
  const cleanedText = stripNamespaceMarkers(text).replace(/\s+/g, ' ').trim();
  const sentences = splitIntoSentenceChunks(cleanedText);

  if (sentences.length === 0) {
    return { success: false, error: 'No speakable text after processing' };
  }

  ttsLog(`🔊 [TTS:File] Generating ${sentences.length} sentence(s) with pipelining`);

  if (sentences.length === 1) {
    // Single sentence - generate directly to output
    const result = await synthesizeToFile(sentences[0], outputPath, {
      voice,
      speed,
      lang: lang as KokoroLangCode,
      preprocessText: false,
    });
    return { success: result.success, error: result.error };
  }

  // Multiple sentences - pipeline generation
  const tempDir = os.tmpdir();
  const tempPaths: string[] = [];
  const audioChunks: Buffer[] = [];

  let nextGenPromise: Promise<{ success: boolean; error?: string; tempPath: string }> | null = null;

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    const tempPath = path.join(tempDir, `aglit-tts-sent-${Date.now()}-${i}.wav`);
    tempPaths.push(tempPath);

    // Wait for any pending pre-generation from previous iteration
    if (nextGenPromise) {
      const result = await nextGenPromise;
      nextGenPromise = null;
      if (result.success && fs.existsSync(result.tempPath)) {
        audioChunks.push(fs.readFileSync(result.tempPath));
        ttsLog(`⚡ [TTS:File] Got pre-generated chunk ${i - 1}`);
      } else if (result.error) {
        ttsLog(`⚠️ [TTS:File] Pre-gen error: ${result.error}`);
      }
    }

    // Start pre-generating NEXT sentence while we generate current
    const nextSentence = sentences[i + 1];
    if (nextSentence) {
      const nextTempPath = path.join(tempDir, `aglit-tts-sent-${Date.now()}-${i + 1}.wav`);
      tempPaths.push(nextTempPath);
      ttsLog(`🔄 [TTS:File] Pre-generating sentence ${i + 1}...`);
      nextGenPromise = synthesizeToFile(nextSentence, nextTempPath, {
        voice,
        speed,
        lang: lang as KokoroLangCode,
        preprocessText: false,
      }).then(result => ({ ...result, tempPath: nextTempPath }));
    }

    // Generate current sentence (or use pre-generated if this is not the first)
    if (i === 0 || !audioChunks[i]) {
      ttsLog(`🎤 [TTS:File] Generating sentence ${i}: "${sentence.slice(0, 30)}..."`);
      const result = await synthesizeToFile(sentence, tempPath, {
        voice,
        speed,
        lang: lang as KokoroLangCode,
        preprocessText: false,
      });
      if (result.success && fs.existsSync(tempPath)) {
        audioChunks.push(fs.readFileSync(tempPath));
      } else {
        // Clean up and return error
        for (const p of tempPaths) {
          try {
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {
            /* ignore */
          }
        }
        return { success: false, error: result.error || 'Failed to generate sentence' };
      }
    }
  }

  // Wait for final pre-generation if any
  if (nextGenPromise) {
    const result = await nextGenPromise;
    if (result.success && fs.existsSync(result.tempPath)) {
      audioChunks.push(fs.readFileSync(result.tempPath));
    }
  }

  // Concatenate all audio chunks into final output
  try {
    await concatenateWavBuffers(audioChunks, outputPath);
    ttsLog(`✅ [TTS:File] Concatenated ${audioChunks.length} chunks to ${outputPath}`);
  } catch (err) {
    return { success: false, error: `Concatenation failed: ${err}` };
  } finally {
    // Clean up temp files
    for (const p of tempPaths) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }

  return { success: true };
}

/**
 * Concatenate multiple WAV buffers into a single output file.
 */
async function concatenateWavBuffers(buffers: Buffer[], outputPath: string): Promise<void> {
  if (buffers.length === 0) {
    throw new Error('No buffers to concatenate');
  }

  if (buffers.length === 1) {
    fs.writeFileSync(outputPath, buffers[0]);
    return;
  }

  // Read format from first buffer
  const first = buffers[0];
  if (first.length < 44) throw new Error('Invalid WAV buffer');

  const numChannels = first.readUInt16LE(22);
  const sampleRate = first.readUInt32LE(24);
  const bitsPerSample = first.readUInt16LE(34);
  const byteRate = first.readUInt32LE(28);
  const blockAlign = first.readUInt16LE(32);

  // Extract audio data from all buffers
  const audioChunks: Buffer[] = [];
  let totalDataSize = 0;

  for (const buf of buffers) {
    let dataOffset = 12;
    while (dataOffset < buf.length - 8) {
      const chunkId = buf.toString('ascii', dataOffset, dataOffset + 4);
      const chunkSize = buf.readUInt32LE(dataOffset + 4);
      if (chunkId === 'data') {
        const audioData = buf.subarray(dataOffset + 8, dataOffset + 8 + chunkSize);
        audioChunks.push(audioData);
        totalDataSize += chunkSize;
        break;
      }
      dataOffset += 8 + chunkSize + (chunkSize % 2);
    }
  }

  // Build output WAV
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + totalDataSize, 4);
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
  header.writeUInt32LE(totalDataSize, 40);

  fs.writeFileSync(outputPath, Buffer.concat([header, ...audioChunks]));
}
