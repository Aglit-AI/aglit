import * as fs from 'fs';
import * as path from 'path';

const sessionConfigWriteQueue = new Map<string, Promise<void>>();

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

export const writeSessionConfigFile = async (
  configPath: string,
  config: Record<string, unknown>
): Promise<void> =>
  enqueueSessionConfigWrite(configPath, async () => {
    await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
    const payload = JSON.stringify(config, null, 2);
    const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tempPath, payload, 'utf-8');
    await fs.promises.rename(tempPath, configPath);
  });

export const repairSessionConfigFileSync = (
  configPath: string,
  config: Record<string, unknown>
): void => {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const payload = JSON.stringify(config, null, 2);
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, payload, 'utf-8');
  fs.renameSync(tempPath, configPath);
};
