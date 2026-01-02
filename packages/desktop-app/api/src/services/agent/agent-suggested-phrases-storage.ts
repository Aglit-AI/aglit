import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';

const AGENTS_DIR_NAME = 'agents';
const SUGGESTED_PHRASES_FILE_NAME = 'suggested-phrases.json';

/**
 * Suggested phrases data stored separately from agent config.
 * These are dynamic phrases suggested by the agent based on the last session,
 * only stored when memoryEnabled is true for the agent.
 */
export interface SuggestedPhrasesData {
  /** Dynamic example phrases for the user to try (max 3) */
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  /** Personalized introduction phrase for voice mode */
  introductionPhrase?: string;
  /** Session ID that generated these suggestions (for context lookup) */
  sessionId?: string;
  /** When the phrases were last updated */
  updatedAt: string;
}

function getAgentDir(agentId: string): string {
  const agentDir = path.join(PathManager.getUserDataPath(), AGENTS_DIR_NAME, agentId);
  try {
    if (!fs.existsSync(agentDir)) {
      fs.mkdirSync(agentDir, { recursive: true });
    }
  } catch (error) {
    console.warn(`⚠️ [SuggestedPhrasesStorage] Failed to ensure directory for ${agentId}:`, error);
  }
  return agentDir;
}

function getSuggestedPhrasesFilePath(agentId: string): string {
  return path.join(getAgentDir(agentId), SUGGESTED_PHRASES_FILE_NAME);
}

/**
 * Read suggested phrases for an agent.
 */
export async function readSuggestedPhrases(agentId: string): Promise<SuggestedPhrasesData | null> {
  try {
    const filePath = getSuggestedPhrasesFilePath(agentId);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = await fsPromises.readFile(filePath, 'utf-8');
    const data = JSON.parse(raw);
    if (typeof data === 'object' && data !== null) {
      return {
        examplePhrases: Array.isArray(data.examplePhrases) ? data.examplePhrases : undefined,
        introductionPhrase:
          typeof data.introductionPhrase === 'string' ? data.introductionPhrase : undefined,
        sessionId: typeof data.sessionId === 'string' ? data.sessionId : undefined,
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
      };
    }
    return null;
  } catch (error) {
    console.warn(`⚠️ [SuggestedPhrasesStorage] Failed to read phrases for ${agentId}:`, error);
    return null;
  }
}

/**
 * Write suggested phrases for an agent.
 */
export async function writeSuggestedPhrases(
  agentId: string,
  data: Omit<SuggestedPhrasesData, 'updatedAt'>
): Promise<void> {
  const payload: SuggestedPhrasesData = {
    ...data,
    updatedAt: new Date().toISOString(),
  };

  const filePath = getSuggestedPhrasesFilePath(agentId);
  await fsPromises.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');
}

/**
 * Clear suggested phrases for an agent.
 */
export async function clearSuggestedPhrases(agentId: string): Promise<void> {
  try {
    const filePath = getSuggestedPhrasesFilePath(agentId);
    if (fs.existsSync(filePath)) {
      await fsPromises.rm(filePath, { force: true });
    }
  } catch (error) {
    console.warn(`⚠️ [SuggestedPhrasesStorage] Failed to clear phrases for ${agentId}:`, error);
  }
}
