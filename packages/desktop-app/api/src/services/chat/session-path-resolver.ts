import * as fs from 'fs';
import * as path from 'path';

import type { FileStorageManager } from '../core/file-storage-manager';

const readJsonObject = (filePath: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

export const getCanonicalSessionPath = (
  storageManager: FileStorageManager,
  sessionId: string,
  options?: { ensureDirectory?: boolean; ensureParent?: boolean }
): string => storageManager.getFullFilePath(['sessions', sessionId], options);

export const readSessionAgentIdFromPath = (sessionPath: string): string | null => {
  const config = readJsonObject(path.join(sessionPath, 'session-config.json'));
  const agentId = config && typeof config.agentId === 'string' ? config.agentId.trim() : '';
  return agentId || null;
};

export const resolveSessionPath = (
  storageManager: FileStorageManager,
  params: { sessionId: string; ensureDirectory?: boolean }
): string =>
  getCanonicalSessionPath(storageManager, params.sessionId, {
    ensureDirectory: params.ensureDirectory,
    ensureParent: params.ensureDirectory,
  });

export const discoverCanonicalSessionAgentIds = (
  storageManager: FileStorageManager,
  sessionId: string
): string[] => {
  const sessionPath = getCanonicalSessionPath(storageManager, sessionId, { ensureParent: false });
  if (!fs.existsSync(sessionPath)) {
    return [];
  }
  const agentId = readSessionAgentIdFromPath(sessionPath);
  return agentId ? [agentId] : [];
};
