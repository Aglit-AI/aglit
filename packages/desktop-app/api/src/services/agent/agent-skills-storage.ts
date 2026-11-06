import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { randomUUID } from 'node:crypto';
import { backupSkills, restoreSkills } from '../skills/skills-backup';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';

const SKILLS_FILE_NAME = 'skills.json';
export const SKILLS_BYTE_LIMIT = 64 * 1024;

export interface AgentSkillsData {
  text: string | null;
  updatedAt: string | null;
  sizeBytes: number;
}

function getAgentDir(employeeId: string): string {
  const agentDir = employeeStoragePath(PathManager.getUserDataPath(), employeeId);
  try {
    if (!fs.existsSync(agentDir)) {
      fs.mkdirSync(agentDir, { recursive: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentSkillsStorage] Failed to ensure directory for ${employeeId}:`, error);
  }
  return agentDir;
}

function getSkillsFilePath(employeeId: string): string {
  return path.join(getAgentDir(employeeId), SKILLS_FILE_NAME);
}

export async function readAgentSkillsWithMetadata(
  employeeId: string
): Promise<AgentSkillsData | null> {
  try {
    const filePath = getSkillsFilePath(employeeId);
    let data: { text?: unknown; updatedAt?: unknown };
    try {
      data = JSON.parse(await fsPromises.readFile(filePath, 'utf-8'));
    } catch {
      const recovered = await restoreSkills<{ text?: unknown; updatedAt?: unknown }>(
        `agent:${path.basename(getAgentDir(employeeId))}`
      );
      if (!recovered) return null;
      data = recovered;
    }
    const text = typeof data?.text === 'string' ? data.text : null;
    const updatedAt = typeof data?.updatedAt === 'string' ? data.updatedAt : null;
    return {
      text,
      updatedAt,
      sizeBytes: Buffer.byteLength(text ?? '', 'utf8'),
    };
  } catch (error) {
    console.warn(`⚠️ [AgentSkillsStorage] Failed to read skills for ${employeeId}:`, error);
    return null;
  }
}

export async function writeAgentSkills(employeeId: string, text: string): Promise<void> {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > SKILLS_BYTE_LIMIT) {
    throw new Error(`Skills must be no more than ${SKILLS_BYTE_LIMIT} bytes`);
  }

  const payload = {
    text,
    updatedAt: new Date().toISOString(),
  };

  const filePath = getSkillsFilePath(employeeId);
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  await fsPromises.writeFile(temporary, JSON.stringify(payload, null, 2), {
    mode: 0o600,
    flag: 'wx',
  });
  await fsPromises.rename(temporary, filePath);
  await backupSkills(`agent:${path.basename(getAgentDir(employeeId))}`, payload).catch(error =>
    console.warn('[AgentSkillsStorage] Backup failed:', error.message)
  );
}

export async function clearAgentSkills(employeeId: string): Promise<void> {
  try {
    const filePath = getSkillsFilePath(employeeId);
    // A tombstone prevents recovery from resurrecting explicitly cleared recipes.
    await backupSkills(`agent:${path.basename(getAgentDir(employeeId))}`, { text: null, updatedAt: new Date().toISOString() });
    if (fs.existsSync(filePath)) {
      await fsPromises.rm(filePath, { force: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentSkillsStorage] Failed to clear skills for ${employeeId}:`, error);
  }
}
