import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';

const AGENT_DIR_NAME = 'agents';
const SKILLS_FILE_NAME = 'skills.json';
export const SKILLS_BYTE_LIMIT = 64 * 1024;

export interface AgentSkillsData {
  text: string | null;
  updatedAt: string | null;
  sizeBytes: number;
}

function getAgentDir(agentId: string): string {
  const agentDir = path.join(PathManager.getUserDataPath(), AGENT_DIR_NAME, agentId);
  try {
    if (!fs.existsSync(agentDir)) {
      fs.mkdirSync(agentDir, { recursive: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentSkillsStorage] Failed to ensure directory for ${agentId}:`, error);
  }
  return agentDir;
}

function getSkillsFilePath(agentId: string): string {
  return path.join(getAgentDir(agentId), SKILLS_FILE_NAME);
}

export async function readAgentSkillsWithMetadata(
  agentId: string
): Promise<AgentSkillsData | null> {
  try {
    const filePath = getSkillsFilePath(agentId);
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
    console.warn(`⚠️ [AgentSkillsStorage] Failed to read skills for ${agentId}:`, error);
    return null;
  }
}

export async function writeAgentSkills(agentId: string, text: string): Promise<void> {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > SKILLS_BYTE_LIMIT) {
    throw new Error(`Skills must be no more than ${SKILLS_BYTE_LIMIT} bytes`);
  }

  const payload = {
    text,
    updatedAt: new Date().toISOString(),
  };

  const filePath = getSkillsFilePath(agentId);
  await fsPromises.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');
}

export async function clearAgentSkills(agentId: string): Promise<void> {
  try {
    const filePath = getSkillsFilePath(agentId);
    if (fs.existsSync(filePath)) {
      await fsPromises.rm(filePath, { force: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentSkillsStorage] Failed to clear skills for ${agentId}:`, error);
  }
}
