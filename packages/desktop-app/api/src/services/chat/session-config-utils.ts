import { createHash } from 'crypto';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';

export const getLocalSessionDeviceId = (): string =>
  process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
  createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join(':'))
    .digest('hex')
    .slice(0, 16);

const sessionConfigWriteQueue = new Map<string, Promise<void>>();
const RENAME_RETRY_LIMIT = 5;
const RENAME_RETRY_DELAY_MS = 25;
const RETRYABLE_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOENT']);
const DURABLE_SESSION_LINK_FIELDS = [
  'invitationBootstrap',
  'deviceId',
  'taskId',
  'ticketId',
  'ticketNumber',
  'defaultStarred',
] as const;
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

const isRetryableRenameError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && RETRYABLE_RENAME_ERRORS.has(code);
};

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

const renameWithRetry = async (tempPath: string, configPath: string): Promise<void> => {
  let lastError: unknown;
  for (let attempt = 0; attempt <= RENAME_RETRY_LIMIT; attempt += 1) {
    try {
      await fs.promises.rename(tempPath, configPath);
      return;
    } catch (error) {
      lastError = error;
      if (!isRetryableRenameError(error) || attempt === RENAME_RETRY_LIMIT) {
        break;
      }
      await delay(RENAME_RETRY_DELAY_MS * (attempt + 1));
    }
  }
  throw lastError ?? new Error('Failed to replace session config file');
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
  config: Record<string, unknown>
): Promise<void> => {
  await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
  let durableLinkage: Record<string, unknown> = {};
  let protectedTitle: Record<string, unknown> = {};
  try {
    const raw = await fs.promises.readFile(configPath, 'utf-8');
    const { value: currentConfig } = parseSessionConfigPayload<Record<string, unknown>>(raw);
    if (currentConfig) {
      durableLinkage = Object.fromEntries(
        [...DURABLE_SESSION_LINK_FIELDS, ...DURABLE_SESSION_TITLE_FIELDS].flatMap(field =>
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
  }
  const { workspaceId: _retiredWorkspaceId, ...sessionConfig } = config;
  const payload = JSON.stringify(
    { deviceId: getLocalSessionDeviceId(), ...durableLinkage, ...sessionConfig, ...protectedTitle },
    null,
    2
  );
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tempPath, payload, 'utf-8');
  try {
    await renameWithRetry(tempPath, configPath);
  } catch (error) {
    try {
      await fs.promises.writeFile(configPath, payload, 'utf-8');
    } finally {
      fs.promises.unlink(tempPath).catch(() => {});
    }
  }
};

export const writeSessionConfigFile = async (
  configPath: string,
  config: Record<string, unknown>
): Promise<void> =>
  enqueueSessionConfigWrite(configPath, () => writeSessionConfigFileUnlocked(configPath, config));

/** Initialize or merge under the same queue used by normal session config writes. */
export const ensureSessionConfigFile = async (
  configPath: string,
  initial: Record<string, unknown>,
  update: (current: Record<string, unknown>) => Record<string, unknown>
): Promise<boolean> => {
  let created = false;
  await enqueueSessionConfigWrite(configPath, async () => {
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
    if (!current || JSON.stringify(current) !== JSON.stringify(next)) {
      await writeSessionConfigFileUnlocked(configPath, next);
    }
    created = current === null;
  });
  return created;
};

/** Patch only an existing config, reading its latest contents inside the shared write queue. */
export const patchSessionConfigFile = async (
  configPath: string,
  patch: (current: Record<string, unknown>) => Record<string, unknown> | null
): Promise<void> =>
  enqueueSessionConfigWrite(configPath, async () => {
    let current: Record<string, unknown>;
    try {
      current = JSON.parse(await fs.promises.readFile(configPath, 'utf-8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      throw new Error('Session config must be an object');
    }
    const fields = patch(current);
    if (fields) await writeSessionConfigFileUnlocked(configPath, { ...current, ...fields });
  });

export const repairSessionConfigFileSync = (
  configPath: string,
  config: Record<string, unknown>
): void => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const { workspaceId: _retiredWorkspaceId, ...sessionConfig } = config;
  const payload = JSON.stringify(sessionConfig, null, 2);
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, payload, 'utf-8');
  try {
    fs.renameSync(tempPath, configPath);
  } catch {
    try {
      fs.writeFileSync(configPath, payload, 'utf-8');
    } finally {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Best-effort cleanup
      }
    }
  }
};
