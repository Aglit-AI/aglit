import * as fs from 'fs';
import * as path from 'path';

import type { FileStorageManager } from '../core/file-storage-manager';
import { hasSessionTimelineEntries } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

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

const hasSessionConversationState = (sessionPath: string): boolean =>
  fs.existsSync(path.join(sessionPath, 'session-config.json')) ||
  hasSessionTimelineEntries(sessionPath);

const getLegacySessionPath = (
  storageManager: FileStorageManager,
  sessionId: string,
  options?: { ensureDirectory?: boolean; ensureParent?: boolean }
): string => storageManager.getFullFilePath(['sessions', sessionId], options);

/** Compatibility entry point: canonical means the existing owned session, not a global directory. */
export const getCanonicalSessionPath = (
  storageManager: FileStorageManager,
  sessionId: string,
  options?: { agentId?: string; ensureDirectory?: boolean; ensureParent?: boolean }
): string => {
  const resolved = resolveSessionPath(storageManager, {
    sessionId,
    agentId: options?.agentId,
    ensureDirectory: options?.ensureDirectory,
  });
  if (options?.ensureParent) fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
};

export const getAgentSessionPath = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  options?: { ensureDirectory?: boolean; ensureParent?: boolean }
): string => storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId], options);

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

const resolveDevelopmentSiblingSessionPath = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string
): string | null => {
  const currentRoot = path.resolve(storageManager.userDataPath);
  if (path.basename(currentRoot) !== 'Aglit AI (Dev)') {
    return null;
  }

  const siblingRoot = path.join(path.dirname(currentRoot), 'Aglit AI');
  const candidate = path.join(siblingRoot, 'agents', agentId, 'sessions', sessionId);
  if (!fs.existsSync(candidate) || !hasSessionConversationState(candidate)) {
    return null;
  }

  // The production sibling is read-only fallback data for local product validation. Preserve
  // the explicit agent boundary and never let a guessed session id cross into another agent.
  return readSessionAgentIdFromPath(candidate) === agentId ? candidate : null;
};

const migrateLegacyCodexState = (legacySessionPath: string, ownedSessionPath: string): void => {
  const legacyCodexPath = path.join(legacySessionPath, '.codex-home', '.codex');
  if (!fs.existsSync(legacyCodexPath)) return;

  const ownedCodexPath = path.join(ownedSessionPath, '.codex-home', '.codex');
  for (const directory of ['sessions', 'archived_sessions', 'shell_snapshots']) {
    const source = path.join(legacyCodexPath, directory);
    if (!fs.existsSync(source)) continue;
    fs.cpSync(source, path.join(ownedCodexPath, directory), {
      recursive: true,
      force: true,
    });
  }
};

export const resolveSessionPath = (
  storageManager: FileStorageManager,
  params: { sessionId: string; agentId?: string; ensureDirectory?: boolean }
): string => {
  const normalizedAgentId = params.agentId?.trim();
  const ownedSessionPath = normalizedAgentId
    ? getAgentSessionPath(storageManager, normalizedAgentId, params.sessionId, {
        ensureParent: params.ensureDirectory,
      })
    : getLegacySessionPath(storageManager, params.sessionId, {
        ensureParent: params.ensureDirectory,
      });

  // Agent identity makes the location deterministic. Never redirect an owned session to the
  // legacy global tree: provider-native state (including Codex rollouts) lives with the agent
  // session, and splitting the transcript from that state makes exact native resume impossible.
  if (normalizedAgentId) {
    const recordedOwner = readJsonObject(
      path.join(ownedSessionPath, 'session-config.json')
    )?.agentId;
    if (
      typeof recordedOwner === 'string' &&
      recordedOwner.trim() &&
      recordedOwner.trim() !== normalizedAgentId
    ) {
      throw new Error('Session ownership conflicts with the requested agent');
    }
    if (!params.ensureDirectory && !fs.existsSync(ownedSessionPath)) {
      const developmentSiblingPath = resolveDevelopmentSiblingSessionPath(
        storageManager,
        normalizedAgentId,
        params.sessionId
      );
      if (developmentSiblingPath) {
        rememberSessionPath(params.sessionId, {
          path: developmentSiblingPath,
          found: true,
          expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
        });
        return developmentSiblingPath;
      }
    }
    if (params.ensureDirectory) {
      fs.mkdirSync(ownedSessionPath, { recursive: true });
      const legacySessionPath = getLegacySessionPath(storageManager, params.sessionId, {
        ensureParent: false,
      });
      const legacyAgentId = fs.existsSync(legacySessionPath)
        ? readSessionAgentIdFromPath(legacySessionPath)
        : null;
      if (
        legacySessionPath !== ownedSessionPath &&
        fs.existsSync(legacySessionPath) &&
        // The oldest global sessions predate persisted agent ownership. The explicit agent scope
        // is authoritative for those records; a conflicting recorded owner is still rejected.
        (!legacyAgentId || legacyAgentId === normalizedAgentId)
      ) {
        migrateLegacyCodexState(legacySessionPath, ownedSessionPath);
      }
      rememberSessionPath(params.sessionId, {
        path: ownedSessionPath,
        found: true,
        expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
      });
    }
    return ownedSessionPath;
  }

  // Asset and timeline writers can create an ownerless global shell beside the real
  // agent-owned transcript. Only a global session with a recorded owner may win before
  // exact agent-path discovery.
  if (
    fs.existsSync(ownedSessionPath) &&
    hasSessionConversationState(ownedSessionPath) &&
    readSessionAgentIdFromPath(ownedSessionPath)
  ) {
    rememberSessionPath(params.sessionId, {
      path: ownedSessionPath,
      found: true,
      expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
    });
    return ownedSessionPath;
  }

  const cached = sessionPathCache.get(params.sessionId);
  if (cached && cached.expiresAt > Date.now()) {
    if (!params.ensureDirectory && !cached.found && !fs.existsSync(ownedSessionPath)) {
      return cached.path;
    }
    if (
      cached.found &&
      fs.existsSync(cached.path) &&
      hasSessionConversationState(cached.path) &&
      readSessionAgentIdFromPath(cached.path)
    ) {
      return cached.path;
    }
    if (sessionPathCache.get(params.sessionId) === cached) {
      sessionPathCache.delete(params.sessionId);
    }
  }

  // Canonical URLs contain a session id, while native state lives with its
  // owner. Recover that index after a restart using exact local paths only.
  {
    const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
    const matches: string[] = [];
    if (fs.existsSync(agentsRoot)) {
      for (const entry of fs.readdirSync(agentsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = getAgentSessionPath(storageManager, entry.name, params.sessionId, {
          ensureParent: false,
        });
        if (
          fs.existsSync(candidate) &&
          hasSessionConversationState(candidate) &&
          readJsonObject(path.join(candidate, 'session-config.json'))?.agentId === entry.name
        ) {
          matches.push(candidate);
          if (matches.length > 1) break;
        }
      }
    }
    if (matches.length > 1) throw new Error('Ambiguous session ownership; specify agentId');
    if (matches.length === 1) {
      rememberSessionPath(params.sessionId, {
        path: matches[0],
        found: true,
        expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
      });
      return matches[0];
    }
  }

  // Preserve legacy global sessions when no agent-owned transcript is present.
  if (fs.existsSync(ownedSessionPath) && hasSessionConversationState(ownedSessionPath)) {
    rememberSessionPath(params.sessionId, {
      path: ownedSessionPath,
      found: true,
      expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
    });
    return ownedSessionPath;
  }

  if (params.ensureDirectory) {
    fs.mkdirSync(ownedSessionPath, { recursive: true });
    rememberSessionPath(params.sessionId, {
      path: ownedSessionPath,
      found: true,
      expiresAt: Date.now() + FOUND_SESSION_TTL_MS,
    });
  } else {
    rememberSessionPath(params.sessionId, {
      path: ownedSessionPath,
      found: false,
      expiresAt: Date.now() + MISSING_SESSION_TTL_MS,
    });
  }
  return ownedSessionPath;
};

export const discoverCanonicalSessionAgentIds = (
  storageManager: FileStorageManager,
  sessionId: string
): string[] => {
  const sessionPath = getLegacySessionPath(storageManager, sessionId, { ensureParent: false });
  if (!fs.existsSync(sessionPath)) {
    return [];
  }
  const agentId = readSessionAgentIdFromPath(sessionPath);
  return agentId ? [agentId] : [];
};
