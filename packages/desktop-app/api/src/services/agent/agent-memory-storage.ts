import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';

const MEMORY_DIR_NAME = 'agents';
const MEMORY_FILE_NAME = 'memories.json';
export const MEMORY_BYTE_LIMIT = 5 * 1024;

export interface AgentMemoriesData {
  text: string | null;
  updatedAt: string | null;
  sizeBytes: number;
}

function getAgentMemoryDir(agentId: string): string {
  const agentDir = path.join(PathManager.getUserDataPath(), MEMORY_DIR_NAME, agentId);
  try {
    if (!fs.existsSync(agentDir)) {
      fs.mkdirSync(agentDir, { recursive: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to ensure directory for ${agentId}:`, error);
  }
  return agentDir;
}

function getMemoryFilePath(agentId: string): string {
  return path.join(getAgentMemoryDir(agentId), MEMORY_FILE_NAME);
}

export async function readAgentMemories(agentId: string): Promise<string | null> {
  try {
    const filePath = getMemoryFilePath(agentId);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = await fsPromises.readFile(filePath, 'utf-8');
    const data = JSON.parse(raw);
    if (typeof data === 'object' && data !== null && typeof data.text === 'string') {
      return data.text || null;
    }
    return null;
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to read memories for ${agentId}:`, error);
    return null;
  }
}

export async function readAgentMemoriesWithMetadata(
  agentId: string
): Promise<AgentMemoriesData | null> {
  try {
    const filePath = getMemoryFilePath(agentId);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = await fsPromises.readFile(filePath, 'utf-8');
    const data = JSON.parse(raw);
    const text = typeof data?.text === 'string' ? data.text : null;
    const updatedAt = typeof data?.updatedAt === 'string' ? data.updatedAt : null;
    return {
      text,
      updatedAt,
      sizeBytes: Buffer.byteLength(text ?? '', 'utf8'),
    };
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to read memories metadata for ${agentId}:`, error);
    return null;
  }
}

export async function writeAgentMemories(agentId: string, text: string): Promise<void> {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MEMORY_BYTE_LIMIT) {
    throw new Error(`Memories must be no more than ${MEMORY_BYTE_LIMIT} bytes`);
  }

  const payload = {
    text,
    updatedAt: new Date().toISOString(),
  };

  const filePath = getMemoryFilePath(agentId);
  await fsPromises.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');
}

export async function clearAgentMemories(agentId: string): Promise<void> {
  try {
    const filePath = getMemoryFilePath(agentId);
    if (fs.existsSync(filePath)) {
      await fsPromises.rm(filePath, { force: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to clear memories for ${agentId}:`, error);
  }
}
