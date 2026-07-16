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
  if (agentId) {
    return agentId;
  }

  const parts = sessionPath.split(path.sep);
  const sessionsIndex = parts.lastIndexOf('sessions');
  if (sessionsIndex > 1 && parts[sessionsIndex - 2] === 'agents') {
    const legacyAgentId = parts[sessionsIndex - 1]?.trim();
    return legacyAgentId || null;
  }

  return null;
};

export const resolveSessionPath = (
  storageManager: FileStorageManager,
  params: { sessionId: string; ensureDirectory?: boolean }
): string => {
  const canonicalPath = getCanonicalSessionPath(storageManager, params.sessionId, {
    ensureParent: params.ensureDirectory,
  });
  if (fs.existsSync(canonicalPath)) {
    return canonicalPath;
  }

  try {
    const agentsPath = storageManager.getFullFilePath(['agents'], { ensureParent: false });
    const agentEntries = fs.readdirSync(agentsPath, { withFileTypes: true });
    for (const agentEntry of agentEntries) {
      if (!agentEntry.isDirectory() || agentEntry.name.startsWith('.')) {
        continue;
      }
      const legacyPath = storageManager.getFullFilePath([
        'agents',
        agentEntry.name,
        'sessions',
        params.sessionId,
      ]);
      if (fs.existsSync(legacyPath)) {
        return legacyPath;
      }
    }
  } catch {
    // Fall through to canonical path so callers keep their existing not-found behavior.
  }

  if (params.ensureDirectory) {
    fs.mkdirSync(canonicalPath, { recursive: true });
  }
  return canonicalPath;
};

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
