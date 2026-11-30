import { canonicalStoredEmployeeId } from '../identity/installed-employee-identity';
import * as fs from 'fs';
import * as path from 'path';

import type { HistoryStorage } from './history-runtime-bindings';
type FileStorageManager = Pick<HistoryStorage, 'userDataPath' | 'getFullFilePath'>;
import { hasSessionTimelineEntries } from './session-timeline-log';
import { readSessionConfigText } from './session-config-cache';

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
    // Session configs come from the shared read model; other files are read directly.
    const raw = path.basename(filePath) === 'session-config.json'
      ? readSessionConfigText(filePath)
      : fs.readFileSync(filePath, 'utf-8');
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as unknown;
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
  options?: { employeeId?: string; ensureDirectory?: boolean; ensureParent?: boolean }
): string => {
  const resolved = resolveSessionPath(storageManager, {
    sessionId,
    employeeId: options?.employeeId,
    ensureDirectory: options?.ensureDirectory,
  });
  if (options?.ensureParent) fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
};

export const getAgentSessionPath = (
  storageManager: FileStorageManager,
  employeeId: string,
  sessionId: string,
  options?: { ensureDirectory?: boolean; ensureParent?: boolean }
): string => storageManager.getFullFilePath(['agents', employeeId, 'sessions', sessionId], options);

export const readSessionEmployeeIdFromPath = (sessionPath: string): string | null => {
  const config = readJsonObject(path.join(sessionPath, 'session-config.json'));
  const employeeId = config && typeof config.employeeId === 'string' ? config.employeeId.trim() : '';
  if (employeeId) {
    return employeeId;
  }

  const parts = sessionPath.split(path.sep);
  const sessionsIndex = parts.lastIndexOf('sessions');
  if (sessionsIndex > 1 && parts[sessionsIndex - 2] === 'agents') {
    const legacyEmployeeId = parts[sessionsIndex - 1]?.trim();
    return legacyEmployeeId
      ? canonicalStoredEmployeeId(path.resolve(sessionPath, '../../../..'), legacyEmployeeId)
      : null;
  }

  return null;
};

export const resolveSessionPath = (
  storageManager: FileStorageManager,
  params: { sessionId: string; employeeId?: string; ensureDirectory?: boolean },
  inspectConfig?: (filename: string) => Record<string, unknown> | undefined
): string => {
  const normalizedEmployeeId = params.employeeId?.trim();
  const ownedSessionPath = normalizedEmployeeId
    ? getAgentSessionPath(storageManager, normalizedEmployeeId, params.sessionId, {
        ensureParent: params.ensureDirectory,
      })
    : getLegacySessionPath(storageManager, params.sessionId, {
        ensureParent: params.ensureDirectory,
      });

  // Agent identity makes the location deterministic. Never redirect an owned session to the
  // legacy global tree: provider-native state (including Codex rollouts) lives with the agent
  // session, and splitting the transcript from that state makes exact native resume impossible.
  if (normalizedEmployeeId) {
    const configFile = path.join(ownedSessionPath, 'session-config.json');
    const recordedOwner = (inspectConfig?.(configFile) ?? readJsonObject(configFile))?.employeeId;
    if (
      typeof recordedOwner === 'string' &&
      recordedOwner.trim() &&
      recordedOwner.trim() !== normalizedEmployeeId
    ) {
      throw new Error('Session ownership conflicts with the requested agent');
    }
    if (params.ensureDirectory) {
      fs.mkdirSync(ownedSessionPath, { recursive: true });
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
    readSessionEmployeeIdFromPath(ownedSessionPath)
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
      readSessionEmployeeIdFromPath(cached.path)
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
        const ownerId = canonicalStoredEmployeeId(storageManager.userDataPath, entry.name);
        const candidate = getAgentSessionPath(storageManager, ownerId, params.sessionId, {
          ensureParent: false,
        });
        if (
          fs.existsSync(candidate) &&
          hasSessionConversationState(candidate) &&
          readJsonObject(path.join(candidate, 'session-config.json'))?.employeeId === ownerId
        ) {
          matches.push(candidate);
          if (matches.length > 1) break;
        }
      }
    }
    if (matches.length > 1) throw new Error('Ambiguous session ownership; specify employeeId');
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
