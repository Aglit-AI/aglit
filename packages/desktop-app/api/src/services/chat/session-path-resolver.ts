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

export const migrateAgentSessionFoldersToCanonicalSessions = (
  storageManager: FileStorageManager
): { migrated: number; skipped: number; failed: number } => {
  const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
  const sessionsRoot = storageManager.getFullFilePath(['sessions'], { ensureDirectory: true });
  let migrated = 0;
  let skipped = 0;
  let failed = 0;

  if (!fs.existsSync(agentsRoot)) {
    return { migrated, skipped, failed };
  }

  const agentEntries = fs
    .readdirSync(agentsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name && !entry.name.startsWith('.'));

  for (const agentEntry of agentEntries) {
    const agentId = agentEntry.name;
    const legacySessionsRoot = path.join(agentsRoot, agentId, 'sessions');
    if (!fs.existsSync(legacySessionsRoot)) {
      continue;
    }
    const sessionEntries = fs
      .readdirSync(legacySessionsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name && !entry.name.startsWith('.'));

    for (const sessionEntry of sessionEntries) {
      const sessionId = sessionEntry.name;
      const sourcePath = path.join(legacySessionsRoot, sessionId);
      const targetPath = path.join(sessionsRoot, sessionId);
      try {
        if (fs.existsSync(targetPath)) {
          skipped += 1;
          continue;
        }
        fs.cpSync(sourcePath, targetPath, { recursive: true, force: false, errorOnExist: true });
        const configPath = path.join(targetPath, 'session-config.json');
        const config = readJsonObject(configPath) ?? {};
        const configuredAgentId =
          typeof config.agentId === 'string' && config.agentId.trim().length > 0
            ? config.agentId.trim()
            : agentId;
        fs.writeFileSync(
          configPath,
          JSON.stringify(
            {
              ...config,
              agentId: configuredAgentId,
              migratedFromAgentSessionPath: sourcePath,
              migratedAt: new Date().toISOString(),
            },
            null,
            2
          ),
          'utf-8'
        );
        migrated += 1;
      } catch (error) {
        failed += 1;
        console.warn(
          `[SessionPathResolver] Failed to migrate ${sourcePath} to ${targetPath}:`,
          error
        );
      }
    }
  }

  return { migrated, skipped, failed };
};
