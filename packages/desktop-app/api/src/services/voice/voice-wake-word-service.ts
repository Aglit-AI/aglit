/**
 * Voice Wake Word Service
 *
 * Handles wake word detection, pattern matching, and barge-in keyword detection.
 * This service provides the core detection logic while the WebSocket service
 * handles audio capture and session orchestration.
 */

import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from '../../utils/path-manager';
import { normalizeLanguageCode, type PrimaryLanguageCode } from '@aglit-ai/types';
import { sttCorrectionsService } from './stt-corrections-service';
import { calculateEnergy, transcribeAudioBuffer } from './voice-stt-service';

// ─── Logging ──────────────────────────────────────────────────────────────────

const VOICE_DEBUG_ENABLED = false;
const VOICE_LOG_PATH = path.join(PathManager.getUserDataPath(), 'logs', 'voice-wake-word.log');

function wakeWordLog(...args: unknown[]): void {
  if (!VOICE_DEBUG_ENABLED) return;
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] ${args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** Sample rate for audio */
const SAMPLE_RATE = 16000;
/** Bytes per sample (16-bit PCM) */
const BYTES_PER_SAMPLE = 2;

/** Common Whisper mistranscriptions of "Lucas" */
export const LUCAS_FUZZY_PATTERNS = [
  'lucas',
  'lukas',
  'luke',
  'luca',
  'hey lucas',
  'hey lukas',
  'hey luke',
  'brian',
  'bryan',
  'brien',
  'brion',
  'brain',
  'look us',
  'look as',
  'lucas,',
  'can you kiss',
  'dukka',
  'duka',
  'nuka',
  'ducas',
  'lookas',
] as const;

const LUCAS_LOCALIZED_VARIANTS: Record<PrimaryLanguageCode, string[]> = {
  en: [],
  zh: ['卢卡斯', '盧卡斯', '路卡斯'],
  ja: ['ルーカス', 'ルカス', 'ルーカスー'],
  ko: ['루카스'],
  hi: ['लुकास'],
  es: ['lucas'],
  fr: ['lucas'],
  de: ['lukas', 'lucas'],
  it: ['lucas'],
  pt: ['lucas'],
  ru: ['лукас'],
  pl: ['lukas', 'lucas'],
  nl: ['lucas'],
  yue: ['盧卡斯', '羅卡斯', '盧卡士'],
};

const CJK_SCRIPT_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

// ─── Types ────────────────────────────────────────────────────────────────────

/** Wake word detection result */
export interface WakeWordDetectionResult {
  detected: boolean;
  matchedWord?: string;
  fullText: string;
  matchIndex?: number;
  isFuzzyMatch?: boolean;
}

/** Barge-in detection result */
export interface BargeInDetectionResult {
  shouldBargeIn: boolean;
  reason?: 'wake_word';
  matchedKeyword?: string;
  fullText: string;
}

/** Normalized wake word result for rendering */
export interface WakeWordNormalizationResult {
  text: string;
  replaced: boolean;
  canonicalWord?: string;
  matchedWord?: string;
  matchIndex?: number;
  isFuzzyMatch?: boolean;
}

/** Wake word session state */
export interface WakeWordState {
  /** Wake words to listen for */
  wakeWords: string[];
  /** Rolling text buffer for context */
  rollingTextBuffer: string;
  /** Whether wake word has been detected */
  wakeWordDetected: boolean;
  /** Context after wake word */
  wakeWordContext: string | null;
  /** Audio buffer for wake word detection */
  wakeWordAudioBuffer: Buffer[];
  /** Last time speech was detected */
  lastSpeechTime: number;
  /** Whether currently speaking (VAD) */
  wakeWordIsSpeaking: boolean;
  /** Time speech started */
  wakeWordSpeechStartTime: number | null;
  /** Pre-speech audio buffer */
  wakeWordPreSpeechBuffer: Buffer[];
  /** Transcription interval */
  wakeWordTranscribeInterval: NodeJS.Timeout | null;
}

/** Options for transcribing wake word audio */
export interface TranscribeWakeWordOptions {
  /** STT model to use */
  model?: 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo';
  /** Language code */
  language?: string;
}

// ─── VoiceWakeWordService ─────────────────────────────────────────────────────

class VoiceWakeWordService {
  /**
   * Build default wake words from agent name.
   * Uses the first word of the name as fallback when no wakeWords configured.
   */
  buildDefaultWakeWords(agentName?: string, language?: string): string[] {
    if (!agentName) {
      return [];
    }
    // Use first word of agent name (e.g., "Aglit" from "Lucas")
    const firstName = agentName.split(/\s+/)[0];
    return this.expandWakeWordsForLocale([firstName], agentName, language);
  }

  expandWakeWordsForLocale(wakeWords: string[], agentName?: string, language?: string): string[] {
    const normalized = wakeWords.map(word => word.trim()).filter(Boolean);
    const baseName = agentName?.trim() || '';
    const isLucas =
      normalized.some(word => word.toLowerCase().includes('lucas')) ||
      baseName.toLowerCase().includes('lucas');
    const dedupeCaseInsensitive = (values: string[]): string[] => {
      const unique = new Map<string, string>();
      for (const value of values) {
        const trimmed = value.trim();
        if (!trimmed) continue;
        const key = trimmed.toLocaleLowerCase();
        if (!unique.has(key)) {
          unique.set(key, trimmed);
        }
      }
      return Array.from(unique.values());
    };

    if (!isLucas) {
      return dedupeCaseInsensitive(normalized);
    }
    const lang = normalizeLanguageCode(language);
    const localized = LUCAS_LOCALIZED_VARIANTS[lang] ?? [];
    const combined = [...normalized, ...localized];
    return dedupeCaseInsensitive(combined);
  }

  /**
   * Initialize wake word state for a session.
   */
  initializeState(wakeWords: string[]): WakeWordState {
    return {
      wakeWords,
      rollingTextBuffer: '',
      wakeWordDetected: false,
      wakeWordContext: null,
      wakeWordAudioBuffer: [],
      lastSpeechTime: Date.now(),
      wakeWordIsSpeaking: false,
      wakeWordSpeechStartTime: null,
      wakeWordPreSpeechBuffer: [],
      wakeWordTranscribeInterval: null,
    };
  }

  /**
   * Reset wake word state (e.g., when starting to listen again).
   */
  resetState(state: WakeWordState): void {
    state.rollingTextBuffer = '';
    state.wakeWordDetected = false;
    state.wakeWordContext = null;
    state.wakeWordAudioBuffer = [];
    state.lastSpeechTime = Date.now();
    state.wakeWordIsSpeaking = false;
    state.wakeWordSpeechStartTime = null;
    state.wakeWordPreSpeechBuffer = [];

    if (state.wakeWordTranscribeInterval) {
      clearInterval(state.wakeWordTranscribeInterval);
      state.wakeWordTranscribeInterval = null;
    }

    wakeWordLog(`👂 [WakeWord] State reset for: ${state.wakeWords.join(', ')}`);
  }

  /**
   * Clear wake word state and stop listening.
   */
  clearState(state: WakeWordState): void {
    if (state.wakeWordTranscribeInterval) {
      clearInterval(state.wakeWordTranscribeInterval);
      state.wakeWordTranscribeInterval = null;
    }
    state.wakeWordAudioBuffer = [];
    state.wakeWordDetected = false;
    state.wakeWordContext = null;
    state.wakeWordIsSpeaking = false;
    state.wakeWordSpeechStartTime = null;
    state.wakeWordPreSpeechBuffer = [];
    wakeWordLog(`👂 [WakeWord] State cleared`);
  }

  /**
   * Update rolling text buffer, keeping last ~500 characters.
   */
  updateRollingTextBuffer(state: WakeWordState, newText: string): void {
    state.rollingTextBuffer += ' ' + newText;
    // Keep last 500 characters
    if (state.rollingTextBuffer.length > 500) {
      state.rollingTextBuffer = state.rollingTextBuffer.slice(-500);
    }
  }

  /**
   * Check if any wake word appears in transcribed text.
   * Uses case-insensitive match with fuzzy phonetic matching for common mistranscriptions.
   * Only matches whole words (not substrings within larger words).
   */
  checkForWakeWord(wakeWords: string[], text: string): WakeWordDetectionResult {
    const normalizedWakeWords = this.normalizeWakeWordsForMatch(wakeWords);
    if (!normalizedWakeWords.length) {
      return { detected: false, fullText: text };
    }

    const searchText = text.toLowerCase();

    // Check each wake word variation (exact match first)
    for (const wakeWord of normalizedWakeWords) {
      const matchResult = this.findWholeWordMatch(searchText, wakeWord);

      if (matchResult !== -1) {
        wakeWordLog(`👂 [WakeWord] Exact match: "${wakeWord}" in "${text}"`);
        return {
          detected: true,
          matchedWord: wakeWord,
          fullText: text,
          matchIndex: matchResult,
          isFuzzyMatch: false,
        };
      }
    }

    // Fuzzy match for Lucas variations if any wake word contains "lucas"
    const hasLucasWakeWord = normalizedWakeWords.some(w => w.includes('lucas'));
    if (hasLucasWakeWord) {
      for (const pattern of LUCAS_FUZZY_PATTERNS) {
        const matchResult = this.findWholeWordMatch(searchText, pattern);
        if (matchResult !== -1) {
          wakeWordLog(`👂 [WakeWord] Fuzzy match: "${pattern}" in "${text}"`);
          return {
            detected: true,
            matchedWord: pattern,
            fullText: text,
            matchIndex: matchResult,
            isFuzzyMatch: true,
          };
        }
      }
    }

    return { detected: false, fullText: text };
  }

  /**
   * Find a whole word match in text (not a substring within a larger word).
   * Returns the index of the match, or -1 if not found.
   */
  private findWholeWordMatch(text: string, word: string): number {
    // Escape special regex characters in the word
    const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isAsciiWord = /^[a-z0-9_]+$/i.test(word);
    if (isAsciiWord) {
      // Use word boundary \b to match whole words only
      const regex = new RegExp(`\\b${escapedWord}\\b`, 'i');
      const match = regex.exec(text);
      return match ? match.index : -1;
    }

    // For CJK scripts, fall back to substring match (no word boundaries)
    if (CJK_SCRIPT_PATTERN.test(word)) {
      return text.indexOf(word);
    }

    // Unicode-aware boundary match for non-ASCII alphabetic scripts
    const regex = new RegExp(`(^|[^\\p{L}\\p{N}_])(${escapedWord})(?![\\p{L}\\p{N}_])`, 'iu');
    const match = regex.exec(text);
    if (!match) {
      return -1;
    }
    return match.index + (match[1] ? match[1].length : 0);
  }

  /**
   * Normalize a wake word match in text to the agent's canonical name for display.
   */
  normalizeWakeWordTranscription(
    text: string,
    wakeWords: string[],
    agentName?: string
  ): WakeWordNormalizationResult {
    const result = this.checkForWakeWord(wakeWords, text);
    if (!result.detected || result.matchIndex === undefined || !result.matchedWord) {
      return { text, replaced: false };
    }

    const canonicalWord = this.getCanonicalWakeWord(wakeWords, agentName);
    if (!canonicalWord) {
      return { text, replaced: false };
    }

    const start = result.matchIndex;
    const end = start + result.matchedWord.length;
    const normalizedText = text.slice(0, start) + canonicalWord + text.slice(end);

    return {
      text: normalizedText,
      replaced: true,
      canonicalWord,
      matchedWord: result.matchedWord,
      matchIndex: result.matchIndex,
      isFuzzyMatch: result.isFuzzyMatch,
    };
  }

  /**
   * Strip the wake word prefix from transcription text for UI display.
   * Removes the wake word and any common prefixes like "hey", "hi", "hello", etc.
   * along with trailing punctuation/whitespace after the wake word.
   *
   * Examples:
   * - "Lucas, turn on the lights" → "turn on the lights"
   * - "Hey Lucas what time is it" → "what time is it"
   * - "Lucas" → ""
   */
  stripWakeWordPrefix(text: string, wakeWords: string[], agentName?: string): string {
    const trimmed = text.trim();
    if (!trimmed) {
      return '';
    }

    // Get the canonical wake word to match against
    const canonicalWord = this.getCanonicalWakeWord(wakeWords, agentName);
    if (!canonicalWord) {
      return trimmed;
    }

    // Also check for fuzzy patterns if this is a Lucas-like wake word
    const wordsToStrip: string[] = [canonicalWord.toLowerCase()];
    if (canonicalWord.toLowerCase().includes('lucas')) {
      for (const pattern of LUCAS_FUZZY_PATTERNS) {
        wordsToStrip.push(pattern.toLowerCase());
      }
    }

    // Also add all configured wake words
    for (const word of wakeWords) {
      const normalized = word.trim().toLowerCase();
      if (normalized && !wordsToStrip.includes(normalized)) {
        wordsToStrip.push(normalized);
      }
    }

    // Sort by length descending to match longest first
    wordsToStrip.sort((a, b) => b.length - a.length);

    // Build a regex pattern that matches:
    // - Optional prefix: "hey", "hi", "hello", "okay", "ok", "yo"
    // - The wake word
    // - Trailing punctuation and whitespace
    for (const wakeWord of wordsToStrip) {
      const escapedWakeWord = wakeWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const prefixPattern = new RegExp(
        `^(?:\\s*(?:hey|hi|hello|okay|ok|yo)\\s+)?${escapedWakeWord}\\b[\\s,!.?]*`,
        'i'
      );
      let result = trimmed.replace(prefixPattern, '').trim();
      if (result === trimmed) {
        const fallbackPattern = new RegExp(
          `^(?:\\s*(?:hey|hi|hello|okay|ok|yo)\\s+)?${escapedWakeWord}[\\s,!.?，。！？、]*`,
          'i'
        );
        result = trimmed.replace(fallbackPattern, '').trim();
      }
      if (result !== trimmed) {
        return result;
      }
    }

    return trimmed;
  }

  /**
   * Check for barge-in keywords (stop commands or wake words).
   */
  checkForBargeIn(wakeWords: string[], text: string): BargeInDetectionResult {
    // Check wake words
    const wakeWordResult = this.checkForWakeWord(wakeWords, text);
    if (wakeWordResult.detected) {
      wakeWordLog(`🛑 [BargeIn] Wake word detected: "${wakeWordResult.matchedWord}"`);
      return {
        shouldBargeIn: true,
        reason: 'wake_word',
        matchedKeyword: wakeWordResult.matchedWord,
        fullText: text,
      };
    }

    return { shouldBargeIn: false, fullText: text };
  }

  /**
   * Transcribe audio buffer for wake word detection.
   * Uses quick transcription settings optimized for short utterances.
   */
  async transcribeForWakeWord(
    audioBuffer: Buffer,
    options: TranscribeWakeWordOptions = {}
  ): Promise<{ text: string; error?: string }> {
    const { model = 'small', language = 'en' } = options;

    // Skip if audio is too short (less than 200ms)
    const minBytes = 0.2 * SAMPLE_RATE * BYTES_PER_SAMPLE;
    if (audioBuffer.length < minBytes) {
      wakeWordLog(`👂 [WakeWord] Audio too short (${audioBuffer.length} bytes), skipping`);
      return { text: '', error: 'audio_too_short' };
    }

    // Calculate audio duration for logging
    const audioDurationMs = (audioBuffer.length / BYTES_PER_SAMPLE / SAMPLE_RATE) * 1000;
    const energy = calculateEnergy(audioBuffer);

    wakeWordLog(
      `👂 [WakeWord] Transcribing: ${audioDurationMs.toFixed(0)}ms, energy: ${energy.toFixed(4)}`
    );

    try {
      const result = await transcribeAudioBuffer(audioBuffer, {
        model,
        language,
        skipConfidenceFilter: true, // Short phrases often have higher no_speech_prob
      });

      if (result.error) {
        wakeWordLog(`⚠️ [WakeWord] Transcription error: ${result.error}`);
        return { text: '', error: result.error };
      }

      const text = result.data?.text?.trim() || '';
      if (text) {
        wakeWordLog(`👂 [WakeWord] Transcribed: "${text}"`);
      }

      return { text };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      wakeWordLog(`❌ [WakeWord] Transcription exception: ${errorMsg}`);
      return { text: '', error: errorMsg };
    }
  }

  /**
   * Check if audio buffer has enough energy for valid speech.
   */
  isAudioValidForTranscription(audioBuffer: Buffer, minEnergy: number = 0.002): boolean {
    if (audioBuffer.length < 0.2 * SAMPLE_RATE * BYTES_PER_SAMPLE) {
      return false;
    }
    const energy = calculateEnergy(audioBuffer);
    return energy >= minEnergy;
  }

  /**
   * Get the STT model to use for wake word detection.
   */
  getSTTModel(): 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo' {
    const allowed = ['tiny', 'base', 'small', 'medium', 'large', 'turbo'] as const;
    const model = process.env.AGLIT_STT_MODEL;
    if (model && allowed.includes(model as any)) {
      return model as (typeof allowed)[number];
    }
    return 'small';
  }

  private getCanonicalWakeWord(wakeWords: string[], agentName?: string): string {
    const fromAgent = agentName?.trim();
    if (fromAgent) {
      const first = fromAgent.split(/\s+/)[0];
      if (first) {
        return first;
      }
    }
    return wakeWords[0] ?? '';
  }

  private normalizeWakeWordsForMatch(wakeWords: string[]): string[] {
    if (!wakeWords || wakeWords.length === 0) {
      return [];
    }
    const normalized = wakeWords
      .map(word => word.trim().toLowerCase())
      .filter(word => word.length > 0);
    return Array.from(new Set(normalized));
  }

  /**
   * Process a transcription for wake word detection.
   * CONSOLIDATED: Called by the main STT path after transcription.
   * Does NOT call STT - only processes the transcription text.
   *
   * @returns Action to take: 'wake_word' if detected, 'approval' if pending, 'ignore' otherwise
   */
  processTranscriptionForWakeWord(
    text: string,
    wakeWords: string[],
    awaitingWakeWord: boolean
  ): {
    action: 'wake_word' | 'approval_check' | 'ignore';
    matchedWord?: string;
    matchIndex?: number;
  } {
    if (!text || text.trim().length === 0) {
      return { action: 'ignore' };
    }

    const cleanText = text.trim();
    wakeWordLog(
      `👂 [WakeWord] Processing transcription: "${cleanText}" (awaiting=${awaitingWakeWord}, wakeWords=${wakeWords.join(', ')})`
    );

    // Check for wake word if awaiting
    if (awaitingWakeWord && wakeWords.length > 0) {
      const result = this.checkForWakeWord(wakeWords, cleanText);
      if (result.detected) {
        wakeWordLog(`👂 [WakeWord] Detected "${result.matchedWord}" in transcription`);
        return {
          action: 'wake_word',
          matchedWord: result.matchedWord,
          matchIndex: result.matchIndex,
        };
      }
    }

    return { action: 'ignore' };
  }

  /**
   * Apply STT corrections to transcribed text before wake word detection.
   * Uses agent-specific corrections from the global stt-corrections.json file.
   *
   * @param text The transcribed text to correct
   * @param agentId The agent ID to get corrections for
   * @returns The corrected text and metadata about applied corrections
   */
  async applySttCorrections(
    text: string,
    agentId: string
  ): Promise<{
    text: string;
    corrected: boolean;
    corrections: Array<{ from: string; to: string }>;
  }> {
    const result = await sttCorrectionsService.applyCorrections(text, agentId);
    if (result.corrected) {
      wakeWordLog(
        `🔧 [WakeWord] Applied STT corrections for agent "${agentId}": "${text}" -> "${result.text}"`,
        result.corrections
      );
    }
    return result;
  }

  /**
   * Check for wake word with STT corrections applied.
   * This is the preferred method when you have an agent ID available.
   *
   * @param wakeWords Wake words to detect
   * @param text The transcribed text
   * @param agentId The agent ID for loading corrections
   * @returns Detection result after applying corrections
   */
  async checkForWakeWordWithCorrections(
    wakeWords: string[],
    text: string,
    agentId: string
  ): Promise<WakeWordDetectionResult> {
    // Apply STT corrections first
    const corrected = await this.applySttCorrections(text, agentId);
    // Then check for wake word in the corrected text
    return this.checkForWakeWord(wakeWords, corrected.text);
  }

  /**
   * Process a transcription for wake word detection with STT corrections.
   * Async version that applies agent-specific corrections before detection.
   *
   * @returns Action to take: 'wake_word' if detected, 'approval_check' if pending, 'ignore' otherwise
   */
  async processTranscriptionForWakeWordWithCorrections(
    text: string,
    wakeWords: string[],
    awaitingWakeWord: boolean,
    agentId: string
  ): Promise<{
    action: 'wake_word' | 'approval_check' | 'ignore';
    matchedWord?: string;
    matchIndex?: number;
    correctedText?: string;
  }> {
    if (!text || text.trim().length === 0) {
      return { action: 'ignore' };
    }

    // Apply STT corrections
    const corrected = await this.applySttCorrections(text.trim(), agentId);
    const cleanText = corrected.text;

    wakeWordLog(
      `👂 [WakeWord] Processing transcription with corrections: "${text}" -> "${cleanText}" (awaiting=${awaitingWakeWord}, wakeWords=${wakeWords.join(', ')})`
    );

    // Check for wake word if awaiting
    if (awaitingWakeWord && wakeWords.length > 0) {
      const result = this.checkForWakeWord(wakeWords, cleanText);
      if (result.detected) {
        wakeWordLog(`👂 [WakeWord] Detected "${result.matchedWord}" in corrected transcription`);
        return {
          action: 'wake_word',
          matchedWord: result.matchedWord,
          matchIndex: result.matchIndex,
          correctedText: cleanText,
        };
      }
    }

    return { action: 'ignore', correctedText: cleanText };
  }
}

// Singleton instance
export const voiceWakeWordService = new VoiceWakeWordService();
