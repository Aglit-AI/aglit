import * as fs from 'fs';
import * as path from 'path';

import type { FileStorageManager } from '../core/file-storage-manager';

type SessionPathCacheEntry = { path: string; found: boolean; expiresAt: number };
const sessionPathCache = new Map<string, SessionPathCacheEntry>();
const FOUND_SESSION_TTL_MS = 5 * 60_000;
const MISSING_SESSION_TTL_MS = 5_000;
const SESSION_PATH_CACHE_MAX_SIZE = 2_048;

const rememberSessionPath = (sessionId: string, entry: SessionPathCacheEntry): void => {
  if (sessionPathCache.size >= SESSION_PATH_CACHE_MAX_SIZE) {
    const oldestKey = sessionPathCache.keys().next().value;
    if (oldestKey) sessionPathCache.delete(oldestKey);
  }
  sessionPathCache.delete(sessionId);
  sessionPathCache.set(sessionId, entry);
};

export const clearSessionPathResolverCache = (): void => sessionPathCache.clear();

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

export const getAgentSessionPath = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  options?: { ensureDirectory?: boolean; ensureParent?: boolean }
): string =>
  storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId], options);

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
  params: { sessionId: string; agentId?: string; ensureDirectory?: boolean }
): string => {
  const normalizedAgentId = params.agentId?.trim();
  const canonicalPath = normalizedAgentId
    ? getAgentSessionPath(storageManager, normalizedAgentId, params.sessionId, {
        ensureParent: params.ensureDirectory,
      })
    : getCanonicalSessionPath(storageManager, params.sessionId, {
        ensureParent: params.ensureDirectory,
      });
  if (fs.existsSync(canonicalPath)) {
    rememberSessionPath(params.sessionId, {
      path: canonicalPath,
      found: true,
      expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
    });
    return canonicalPath;
  }

  // Global session storage predates agent-scoped storage. When the owning agent is known, prefer
  // its direct path and use the global location only as a compatibility fallback. This keeps the
  // provider, MCP sidecar, tools, todos, and timeline on one tree instead of creating two live
  // histories for the same session ID.
  const legacyGlobalPath = getCanonicalSessionPath(storageManager, params.sessionId, {
    ensureParent: params.ensureDirectory,
  });
  if (normalizedAgentId && fs.existsSync(legacyGlobalPath)) {
    rememberSessionPath(params.sessionId, {
      path: legacyGlobalPath,
      found: true,
      expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
    });
    return legacyGlobalPath;
  }

  const cached = sessionPathCache.get(params.sessionId);
  if (cached && cached.expiresAt > Date.now()) {
    if (!cached.found || fs.existsSync(cached.path)) {
      if (params.ensureDirectory && !cached.found) {
        if (!normalizedAgentId) {
          fs.mkdirSync(canonicalPath, { recursive: true });
          rememberSessionPath(params.sessionId, {
            path: canonicalPath,
            found: true,
            expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
          });
          return canonicalPath;
        }
        // An earlier ownership-agnostic miss must not create or return global storage once the
        // caller supplies the owning agent. Continue to the direct agent path below.
        sessionPathCache.delete(params.sessionId);
      } else {
        return cached.path;
      }
    }
    if (sessionPathCache.get(params.sessionId) === cached) {
      sessionPathCache.delete(params.sessionId);
    }
  }

  try {
    const agentsPath = storageManager.getFullFilePath(['agents'], { ensureParent: false });
    const agentEntries = fs.readdirSync(agentsPath, { withFileTypes: true });
    for (const agentEntry of agentEntries) {
      if (!agentEntry.isDirectory() || agentEntry.name.startsWith('.')) {
        continue;
      }
      const legacyPath = getAgentSessionPath(
        storageManager,
        agentEntry.name,
        params.sessionId
      );
      if (fs.existsSync(legacyPath)) {
        rememberSessionPath(params.sessionId, {
          path: legacyPath,
          found: true,
          expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
        });
        return legacyPath;
      }
    }
  } catch {
    // Fall through to canonical path so callers keep their existing not-found behavior.
  }

  if (params.ensureDirectory) {
    fs.mkdirSync(canonicalPath, { recursive: true });
    rememberSessionPath(params.sessionId, {
      path: canonicalPath,
      found: true,
      expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
    });
  } else {
    rememberSessionPath(params.sessionId, {
      path: canonicalPath,
      found: false,
      expiresAt: Date.now() + MISSING_SESSION_TTL_MS,
    });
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
