/**
 * STT Corrections Service
 *
 * Manages speech-to-text corrections for commonly misheard strings during
 * transcription. Corrections are stored globally in a JSON file and keyed
 * by agent ID.
 *
 * File location: userData/stt-corrections.json
 * Structure:
 * {
 *   "root-agent": {
 *     "look us": "lucas",
 *     "can you kiss": "lucas",
 *     ...
 *   },
 *   "other-agent-id": { ... }
 * }
 */

import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

const DATABASE_NAME = 'stt-corrections';

/** STT corrections map: misheard string -> corrected string */
export type SttCorrectionsMap = Record<string, string>;

/** Global STT corrections keyed by agent ID */
export type GlobalSttCorrections = Record<string, SttCorrectionsMap>;

/**
 * Default STT corrections for the root agent (Lucas).
 * These are common Whisper mistranscriptions of "Lucas".
 */
export const DEFAULT_ROOT_AGENT_CORRECTIONS: SttCorrectionsMap = {
  // Phonetic variations
  'look us': 'lucas',
  'look as': 'lucas',
  lookas: 'lucas',
  lukas: 'lucas',
  luca: 'lucas',
  lupus: 'lucas',
  luke: 'lucas',
  ducas: 'lucas',
  dukka: 'lucas',
  duka: 'lucas',
  nuka: 'lucas',
  helucus: 'lucas',
  helucas: 'lucas',
  'he lucas': 'lucas',
  heliolukis: 'Hey Lucas',
  velikus: 'lucas',
  // Common mishearings
  'can you kiss': 'lucas',
  'you kiss': 'lucas',
  'bad kiss': 'lucas',
  lulu: 'lucas',
  'lu lu': 'lucas',
  'hey lulu': 'hey lucas',
  'luke is': 'lucas',
  helikus: 'lucas',
  tetelukis: 'lucas',
  'te te lukis': 'lucas',
  lulukis: 'lucas',
  lulukiss: 'lucas',
  lelukis: 'lucas',
  'little guest': 'lucas',
  'little guests': 'lucas',
  'do you guess': 'lucas',
  'so guess': 'lucas',
  'lillie guess': 'lucas',
  'lillie, guess': 'lucas',
  'look, guess': 'lucas',
  'look guess': 'lucas',
  // Aglit AI corrections
  aquadi: 'Aglit AI',
  accquadi: 'Aglit AI',
  acuadi: 'Aglit AI',
  'aqua di': 'Aglit AI',
  'accua di': 'Aglit AI',
  'acua di': 'Aglit AI',
  aquati: 'Aglit AI',
  aglitai: 'Aglit AI',
  'aglit a i': 'Aglit AI',
  'a glit ai': 'Aglit AI',
  aglet: 'Aglit',
  aglid: 'Aglit',
  aglit: 'Aglit',
  aglidai: 'Aglit AI',
};

class SttCorrectionsService {
  private storageManager: FileStorageManager;
  private cache: GlobalSttCorrections | null = null;

  constructor() {
    this.storageManager = container.resolve(FileStorageManager);
  }

  /**
   * Get STT corrections for a specific agent.
   * Returns an empty object if no corrections are configured.
   */
  async getCorrections(agentId: string): Promise<SttCorrectionsMap> {
    const all = await this.getAllCorrections();
    return all[agentId] || {};
  }

  /**
   * Set STT corrections for a specific agent.
   * Pass an empty object to clear corrections for the agent.
   */
  async setCorrections(agentId: string, corrections: SttCorrectionsMap): Promise<void> {
    await this.storageManager.put(DATABASE_NAME, agentId, corrections);
    // Invalidate cache
    this.cache = null;
  }

  /**
   * Add or update a single correction for an agent.
   */
  async addCorrection(agentId: string, misheard: string, corrected: string): Promise<void> {
    const current = await this.getCorrections(agentId);
    current[misheard.toLowerCase()] = corrected;
    await this.setCorrections(agentId, current);
  }

  /**
   * Remove a single correction for an agent.
   */
  async removeCorrection(agentId: string, misheard: string): Promise<void> {
    const current = await this.getCorrections(agentId);
    delete current[misheard.toLowerCase()];
    await this.setCorrections(agentId, current);
  }

  /**
   * Get all STT corrections for all agents.
   */
  async getAllCorrections(): Promise<GlobalSttCorrections> {
    if (this.cache) {
      return this.cache;
    }

    // Load all corrections from storage
    const result: GlobalSttCorrections = {};

    try {
      const fs = await import('fs/promises');
      const path = await import('path');
      const dbPath = path.join(this.storageManager.userDataPath, `${DATABASE_NAME}.json`);

      try {
        const data = await fs.readFile(dbPath, 'utf8');
        const parsed = JSON.parse(data);
        Object.assign(result, parsed);
      } catch {
        // File doesn't exist yet, return empty
      }
    } catch (error) {
      console.error('[SttCorrectionsService] Failed to load corrections:', error);
    }

    this.cache = result;
    return result;
  }

  /**
   * Apply STT corrections to transcribed text.
   * Performs case-insensitive whole-word replacement.
   *
   * @param text The transcribed text to correct
   * @param agentId The agent ID to get corrections for
   * @returns The corrected text and whether any corrections were applied
   */
  async applyCorrections(
    text: string,
    agentId: string
  ): Promise<{
    text: string;
    corrected: boolean;
    corrections: Array<{ from: string; to: string }>;
  }> {
    const corrections = await this.getCorrections(agentId);
    if (Object.keys(corrections).length === 0) {
      return { text, corrected: false, corrections: [] };
    }

    let result = text;
    const appliedCorrections: Array<{ from: string; to: string }> = [];

    // Sort by length descending to match longer phrases first
    const sortedMisheard = Object.keys(corrections).sort((a, b) => b.length - a.length);

    for (const misheard of sortedMisheard) {
      const corrected = corrections[misheard];
      // Escape special regex characters
      const escaped = misheard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Match whole words only (case-insensitive)
      const regex = new RegExp(`\\b${escaped}\\b`, 'gi');

      if (regex.test(result)) {
        result = result.replace(regex, corrected);
        appliedCorrections.push({ from: misheard, to: corrected });
      }
    }

    return {
      text: result,
      corrected: appliedCorrections.length > 0,
      corrections: appliedCorrections,
    };
  }

  /**
   * Initialize default corrections for built-in agents.
   * Called on startup to ensure defaults exist.
   * Merges new defaults with existing corrections (user corrections take precedence).
   */
  async initializeDefaults(): Promise<void> {
    const existing = await this.getCorrections('root-agent');

    // Merge defaults with existing: defaults first, then existing (so user overrides win)
    const merged = {
      ...DEFAULT_ROOT_AGENT_CORRECTIONS,
      ...existing,
    };

    // Only update if there are new corrections to add
    const hasNewCorrections = Object.keys(DEFAULT_ROOT_AGENT_CORRECTIONS).some(
      key => !(key in existing)
    );

    if (Object.keys(existing).length === 0) {
      await this.setCorrections('root-agent', DEFAULT_ROOT_AGENT_CORRECTIONS);
      console.log('[SttCorrectionsService] Initialized default corrections for root-agent');
    } else if (hasNewCorrections) {
      await this.setCorrections('root-agent', merged);
      console.log('[SttCorrectionsService] Merged new default corrections for root-agent');
    }
  }

  /**
   * Clear the in-memory cache. Useful for testing or after external edits.
   */
  clearCache(): void {
    this.cache = null;
  }
}

// Singleton instance
export const sttCorrectionsService = new SttCorrectionsService();
