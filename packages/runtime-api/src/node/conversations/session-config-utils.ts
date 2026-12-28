import { replaceJsonFileDurably, replaceJsonFileDurablySync } from '../approvals/native-mcp-durable-json';
import { createHash, randomUUID } from 'crypto';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { fenceToolUseWrite, fenceToolUseWriteSync } from '../approvals/native-mcp-approval-projection';
import { invalidateSessionConfigText } from './session-config-cache';

let registeredInstallationDeviceId: string | null = null;

export function assertLocalSessionDeviceId(deviceId: string): void {
  const installed = deviceId.trim();
  const configured = registeredInstallationDeviceId || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim();
  if (!installed || (configured && configured !== installed)) {
    throw new Error('Configured runtime device identity conflicts with this installation registration');
  }
}

/** Bind chat provenance to loaded installation settings without changing runtime mode. */
export function setLocalSessionDeviceId(deviceId: string): void {
  assertLocalSessionDeviceId(deviceId);
  registeredInstallationDeviceId = deviceId.trim();
}

export const getLocalSessionDeviceId = (): string =>
  registeredInstallationDeviceId || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
  createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join(':'))
    .digest('hex')
    .slice(0, 16);

export type StoredSquadCreationScope = Readonly<{
  companyId: string;
  teamId: string;
  deviceId: string;
  ownerUserId: string;
  ownerEmail: string;
  sessionId: string;
  proof: string;
}>;

export function readStoredSquadCreationScope(
  config: Record<string, unknown> | null | undefined,
  sessionId: string,
): StoredSquadCreationScope | undefined {
  const value = config?.squadCreationScope;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !sessionId) return;
  const { companyId, teamId, deviceId, ownerUserId, ownerEmail, sessionId: storedSessionId, proof } = value as Record<string, unknown>;
  if (storedSessionId !== sessionId || deviceId !== getLocalSessionDeviceId() ||
      typeof companyId !== 'string' || !companyId || typeof teamId !== 'string' || !teamId ||
      typeof ownerUserId !== 'string' || !ownerUserId || typeof ownerEmail !== 'string' || !ownerEmail ||
      typeof proof !== 'string' || !/^[A-Za-z0-9_-]{342,1024}$/.test(proof)) return;
  return { companyId, teamId, deviceId, ownerUserId, ownerEmail, sessionId, proof };
}

const sessionConfigWriteQueue = new Map<string, Promise<void>>();
const DURABLE_SESSION_LINK_FIELDS = [
  'invitationBootstrap',
  'deviceId',
  'taskId',
  'ticketId',
  'ticketNumber',
  'defaultStarred',
  'reassignedFrom',
  'taskReassignmentHistory',
] as const;
const DURABLE_SESSION_PROJECT_FIELDS = ['syncedProject', 'project', 'workingDirectory', 'workingDirectorySource'] as const;
const DURABLE_SESSION_TITLE_FIELDS = ['title', 'titleSource'] as const;

/** Only placeholder titles are eligible for automatic initial naming. */
export const isGenericSessionTitle = (title?: string | null): boolean => {
  const normalized = title?.trim() ?? '';
  const lower = normalized.toLowerCase();
  return (
    !normalized ||
    [
      'session',
      'untitled',
      'untitled task',
      'untitled chat',
      'chat',
      'new chat',
      'chat session task',
      'active session',
      'rejected by user',
    ].includes(lower) ||
    lower.startsWith('chat with ') ||
    /^(?:continue\b|resume on the\b|you are continuing\b|acknowledge this continuation\b|continuation-e2e-)/i.test(
      normalized
    ) ||
    /^session\s+[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i.test(normalized) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized)
  );
};

const enqueueSessionConfigWrite = (
  configPath: string,
  writer: () => Promise<void>
): Promise<void> => {
  const previous = sessionConfigWriteQueue.get(configPath) ?? Promise.resolve();
  const next = previous.then(writer, writer);
  sessionConfigWriteQueue.set(
    configPath,
    next.catch(() => {})
  );
  return next;
};

export const parseSessionConfigPayload = <T extends Record<string, unknown>>(
  raw: string
): { value: T | null; repaired: boolean } => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { value: null, repaired: false };
  }

  try {
    return { value: JSON.parse(trimmed) as T, repaired: false };
  } catch {
    // Fall through to recovery.
  }

  for (let i = trimmed.length; i > 0; i -= 1) {
    if (trimmed[i - 1] !== '}') {
      continue;
    }
    const candidate = trimmed.slice(0, i);
    try {
      return { value: JSON.parse(candidate) as T, repaired: true };
    } catch {
      // Try a shorter prefix.
    }
  }

  return { value: null, repaired: false };
};

const writeSessionConfigFileUnlocked = async (
  configPath: string,
  config: Record<string, unknown>,
  initialSquadScope?: StoredSquadCreationScope,
): Promise<void> => {
  await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
  let durableLinkage: Record<string, unknown> = {};
  let protectedTitle: Record<string, unknown> = {};
  let squadCreationScope: unknown;
  // Only the first fenced creation may draw a seed. Preserve even its absence
  // for legacy conversations, including config replacements and resumes.
  let poolChatSeed: unknown;
  let poolChatPolicy: unknown;
  try {
    const raw = await fs.promises.readFile(configPath, 'utf-8');
    const { value: currentConfig } = parseSessionConfigPayload<Record<string, unknown>>(raw);
    squadCreationScope = currentConfig?.squadCreationScope;
    poolChatSeed = currentConfig?.poolChatSeed;
    poolChatPolicy = currentConfig?.poolChatPolicy;
    if (currentConfig) {
      durableLinkage = Object.fromEntries(
        [...DURABLE_SESSION_LINK_FIELDS, ...DURABLE_SESSION_TITLE_FIELDS,
          ...(currentConfig.syncedProject ? DURABLE_SESSION_PROJECT_FIELDS : []),
        ].flatMap(field =>
          Object.prototype.hasOwnProperty.call(config, field) ||
          !Object.prototype.hasOwnProperty.call(currentConfig, field)
            ? []
            : [[field, currentConfig[field]]]
        )
      );
      if (
        typeof currentConfig.title === 'string' &&
        currentConfig.title.trim().length > 0 &&
        (currentConfig.titleSource === 'user' || !isGenericSessionTitle(currentConfig.title)) &&
        config.titleSource !== 'user'
      ) {
        protectedTitle = {
          title: currentConfig.title,
          titleSource: currentConfig.titleSource,
        };
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw error;
    }
    squadCreationScope = initialSquadScope;
    poolChatSeed = randomUUID();
    poolChatPolicy = 'recent-load-v1';
  }
  const { workspaceId: _retiredWorkspaceId, squadCreationScope: _incomingSquadScope, ...sessionConfig } = config;
  const payload = JSON.stringify(
    { deviceId: getLocalSessionDeviceId(), ...durableLinkage, ...sessionConfig, ...protectedTitle, squadCreationScope, poolChatSeed, poolChatPolicy },
    null,
    2
  );
  try {
    await replaceJsonFileDurably(configPath, payload);
  } finally {
    invalidateSessionConfigText(configPath);
  }
};

export const writeSessionConfigFile = async (
  configPath: string,
  config: Record<string, unknown>,
  initialSquadScope?: StoredSquadCreationScope,
): Promise<void> =>
  enqueueSessionConfigWrite(configPath, () =>
    fenceToolUseWrite(configPath, () => writeSessionConfigFileUnlocked(configPath, config, initialSquadScope))
  );

/** Initialize or merge under the same queue used by normal session config writes. */
export const ensureSessionConfigFile = async (
  configPath: string,
  initial: Record<string, unknown>,
  update: (current: Record<string, unknown>) => Record<string, unknown>
): Promise<boolean> => {
  let created = false;
  await enqueueSessionConfigWrite(configPath, async () => {
    const prepare = async () => {
      let current: Record<string, unknown> | null = null;
      try {
        current = JSON.parse(await fs.promises.readFile(configPath, 'utf-8'));
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
          throw new Error('Session config must be an object');
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const { workspaceId: _retiredWorkspaceId, ...next } = current ? { ...current, ...update(current) } : initial;
      return { current, next, changed: !current || JSON.stringify(current) !== JSON.stringify(next) };
    };
    // Already initialized reads need no approval mutation lease. Re-read any
    // actual write under the fence so another process's edits survive.
    if (!(await prepare()).changed) return;
    await fenceToolUseWrite(configPath, async () => {
      const prepared = await prepare();
      if (prepared.changed) await writeSessionConfigFileUnlocked(configPath, prepared.next);
      created = prepared.current === null;
    });
  });
  return created;
};

/** Patch only an existing config, reading its latest contents inside the shared write queue. */
export const patchSessionConfigFile = async (
  configPath: string,
  patch: (current: Record<string, unknown>) => Record<string, unknown> | null
): Promise<void> =>
  enqueueSessionConfigWrite(configPath, async () => {
    const prepare = async () => {
      let current: Record<string, unknown>;
      try {
        current = JSON.parse(await fs.promises.readFile(configPath, 'utf-8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        throw new Error('Session config must be an object');
      }
      const fields = patch(current);
      return fields ? { ...current, ...fields } : null;
    };
    if (!await prepare()) return;
    await fenceToolUseWrite(configPath, async () => {
      const next = await prepare();
      if (next) await writeSessionConfigFileUnlocked(configPath, next);
    });
  });

export const repairSessionConfigFileSync = (
  configPath: string,
  config: Record<string, unknown>
): void => {
  fenceToolUseWriteSync(configPath, () => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const { workspaceId: _retiredWorkspaceId, ...sessionConfig } = config;
  const payload = JSON.stringify(sessionConfig, null, 2);
  try {
    replaceJsonFileDurablySync(configPath, payload);
  } finally {
    invalidateSessionConfigText(configPath);
  }
  });
};
