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
import { createHash } from 'crypto';
import {
  getVoiceForLanguage,
  speakStreaming,
  synthesizeToFile,
  KokoroLangCode,
} from '../tool/first-party-providers/system/tools/kokoro-bridge';
import { ROOT_AGENT_FILLER_PHRASES } from '../agent/system/root-agent';
import { container } from 'tsyringe';

// ─── Logging ──────────────────────────────────────────────────────────────────

const VOICE_DEBUG_ENABLED = process.env.AGLIT_VOICE_DEBUG !== '0';
const VOICE_LOG_PATH = path.join(os.homedir(), '.aglit-ai-dev', 'logs', 'voice-tts.log');

function ttsLog(...args: unknown[]): void {
  if (!VOICE_DEBUG_ENABLED) return;
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] ${args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

// ─── TTS Cache ────────────────────────────────────────────────────────────────

const TTS_CACHE_DIR = path.join(
  os.homedir(),
  process.env.NODE_ENV === 'development' ? '.aglit-ai-dev' : '.aglit-ai',
  'cache',
  'tts'
);

// Ensure cache directory exists
try {
  if (!fs.existsSync(TTS_CACHE_DIR)) {
    fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
  }
} catch (e) {
  console.warn(`⚠️ [VoiceTTS] Failed to create cache directory: ${e}`);
}

/**
 * Generate a cache key for TTS audio based on text, voice, and speed.
 */
export function getTTSCacheKey(text: string, voice: string, speed: number): string {
  const normalized = `${text.trim().toLowerCase()}|${voice}|${speed.toFixed(2)}`;
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

/**
 * Get the path for a cached TTS audio file.
 */
export function getTTSCachePath(cacheKey: string): string {
  return path.join(TTS_CACHE_DIR, `${cacheKey}.wav`);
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

/** Priority levels for speech queue - lower number = higher priority */
export type SpeechPriority = 'filler' | 'tool_reason' | 'speech';

/** Item in the server-side speech queue */
export interface SpeechQueueItem {
  id: string;
  text: string;
  priority: SpeechPriority;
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
}

// ─── Session Queue State ──────────────────────────────────────────────────────

interface SessionQueueState {
  queue: SpeechQueueItem[];
  isProcessing: boolean;
  callbacks: TTSStreamCallbacks | null;
}

// ─── VoiceTTSService ──────────────────────────────────────────────────────────

class VoiceTTSService {
  private sessions = new Map<string, SessionQueueState>();

  /**
   * Initialize a TTS session with streaming callbacks.
   */
  initSession(chatSessionId: string, callbacks: TTSStreamCallbacks): void {
    this.sessions.set(chatSessionId, {
      queue: [],
      isProcessing: false,
      callbacks,
    });
  }

  /**
   * Update callbacks for a session (e.g., when WebSocket reconnects).
   */
  updateCallbacks(chatSessionId: string, callbacks: TTSStreamCallbacks): void {
    const state = this.sessions.get(chatSessionId);
    if (state) {
      state.callbacks = callbacks;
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
   * Queue speech for TTS playback.
   * Priority order: filler (0) > tool_reason (1) > speech (2)
   */
  queueSpeech(
    chatSessionId: string,
    text: string,
    priority: SpeechPriority,
    config: TTSConfig
  ): Promise<void> {
    const state = this.sessions.get(chatSessionId);
    if (!state || !state.callbacks) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const item: SpeechQueueItem = {
        id: `speech_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        text: text.trim(),
        priority,
        resolve,
        reject,
      };

      state.queue.push(item);
      ttsLog(`🗣️ [TTS] Queued (${priority}): "${text.slice(0, 50)}..."`);

      // Start processing if not already running
      void this.processQueue(chatSessionId, config);
    });
  }

  /**
   * Process the speech queue in priority order.
   */
  private async processQueue(chatSessionId: string, config: TTSConfig): Promise<void> {
    const state = this.sessions.get(chatSessionId);
    if (!state || state.isProcessing || state.queue.length === 0 || !state.callbacks) {
      return;
    }

    state.isProcessing = true;
    const callbacks = state.callbacks;

    // Resolve voice settings
    // Always use getVoiceForLanguage to normalize lang codes (e.g., 'en' -> 'en-us')
    const defaultVoice = getVoiceForLanguage(config.language || config.lang || 'en');
    const voice = config.ttsVoice || config.voice || defaultVoice.voice;
    const lang = defaultVoice.lang; // Always use normalized lang from getVoiceForLanguage
    const speed = config.ttsSpeed || config.speed || 1.3;

    // Priority order: filler first, then tool_reason, then speech
    const priorityOrder: Record<SpeechPriority, number> = {
      filler: 0,
      tool_reason: 1,
      speech: 2,
    };

    while (state.queue.length > 0) {
      // Sort by priority
      state.queue.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);

      const item = state.queue.shift();
      if (!item || !item.text) {
        item?.resolve();
        continue;
      }

      try {
        // Strip parentheticals before TTS
        const cleanedText = stripParentheticals(item.text);
        if (!cleanedText) {
          item.resolve();
          continue;
        }

        // Split speech items into sentences for lower UPL
        const chunks =
          item.priority === 'speech' ? splitIntoSentenceChunks(cleanedText) : [cleanedText];

        if (chunks.length === 0) {
          item.resolve();
          continue;
        }

        ttsLog(`🔊 [TTS] Processing (${item.priority}): ${chunks.length} chunk(s)`);

        for (const chunk of chunks) {
          if (!chunk) continue;

          // Check cache for fillers
          const cacheKey = getTTSCacheKey(chunk, voice, speed);
          const cachePath = getTTSCachePath(cacheKey);
          const hasCachedAudio = item.priority === 'filler' && fs.existsSync(cachePath);

          const started = callbacks.startStream('wav');
          if (!started) continue;

          if (hasCachedAudio) {
            // Use cached audio
            ttsLog(`📦 [TTS] Using cached: ${cacheKey}`);
            const wavData = fs.readFileSync(cachePath);
            const chunkSize = 4096;
            for (let offset = 0; offset < wavData.length; offset += chunkSize) {
              if (callbacks.isDisabled()) break;
              const audioChunk = wavData.subarray(
                offset,
                Math.min(offset + chunkSize, wavData.length)
              );
              callbacks.sendChunk(audioChunk);
            }
            callbacks.endStream('wav');
          } else {
            // Generate TTS via streaming
            const streamResult = await speakStreaming(
              { text: chunk, voice, lang, speed },
              {
                onChunk: audioChunk => {
                  if (!callbacks.isDisabled()) {
                    callbacks.sendChunk(audioChunk);
                  }
                },
              }
            );

            callbacks.endStream('wav');

            // Cache filler audio for future use
            if (item.priority === 'filler' && !streamResult.error) {
              try {
                void synthesizeToFile(chunk, cachePath, {
                  voice,
                  speed,
                  lang: lang as KokoroLangCode,
                });
              } catch {
                // Ignore cache errors
              }
            }

            if (streamResult.error) {
              ttsLog(`⚠️ [TTS] Error: ${streamResult.error}`);
            }
          }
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
   */
  async getFillerPhrases(agentId: string): Promise<string[]> {
    try {
      const AgentManagementService = container.resolve('AgentManagementService') as {
        getAgent: (id: string) => Promise<{ fillerPhrases?: string[] } | null>;
      };
      const agent = await AgentManagementService.getAgent(agentId);
      if (agent?.fillerPhrases && agent.fillerPhrases.length > 0) {
        return agent.fillerPhrases;
      }
    } catch (error) {
      ttsLog(`⚠️ [TTS] Failed to get agent filler phrases: ${error}`);
    }
    return ROOT_AGENT_FILLER_PHRASES;
  }

  /**
   * Speak a random filler phrase.
   */
  async speakFiller(chatSessionId: string, agentId: string, config: TTSConfig): Promise<void> {
    const phrases = await this.getFillerPhrases(agentId);
    const filler = phrases[Math.floor(Math.random() * phrases.length)];
    ttsLog(`🗣️ [TTS] Speaking filler: "${filler}"`);
    return this.queueSpeech(chatSessionId, filler, 'filler', config);
  }

  /**
   * Speak a specific filler/message.
   */
  async speakMessage(chatSessionId: string, text: string, config: TTSConfig): Promise<void> {
    return this.queueSpeech(chatSessionId, text, 'filler', config);
  }
}

// Singleton instance
export const voiceTTSService = new VoiceTTSService();
