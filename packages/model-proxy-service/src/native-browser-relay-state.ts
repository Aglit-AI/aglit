import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NATIVE_BROWSER_CONTEXT_TTL_MS } from './native-browser-relay-contract.js';

export type NativeBrowserAccountPin = {
  accountId: string; codexHome: string; authIdentity: string; expiresAt: number;
};
const MAX_RECORDS = 10_000;
const lastCleanup = new Map<string, number>();
export const nativeBrowserStateKey = (parts: string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

const directory = (root: string, kind: 'pins' | 'nonces'): string => {
  const target = join(root, kind);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  for (const value of [root, target]) {
    const info = lstatSync(value);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
      throw new Error('Native browser state directory is not private.');
    }
  }
  const now = Date.now();
  if (now - (lastCleanup.get(target) ?? 0) > 60_000) {
    const files = readdirSync(target).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    for (const name of files) {
      const file = join(target, name);
      try {
        const info = lstatSync(file);
        if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
          throw new Error('Native browser state record is not private.');
        }
        // Timestamped runtime contexts expire independently of their pin. Removing
        // old records cannot rebind a still-valid native identity cache.
        const retention = kind === 'nonces' ? 11 * 60_000 : NATIVE_BROWSER_CONTEXT_TTL_MS + 300_000;
        if (now - info.mtimeMs > retention) unlinkSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    lastCleanup.set(target, now);
  }
  return target;
};

const requireCreationCapacity = (target: string): void => {
  // Apply admission to new contexts only; a full tombstone store must not revoke
  // active pinned contexts. Reads are bounded by the configured record limit.
  if (readdirSync(target).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).length >= MAX_RECORDS) {
    throw new Error('Native browser state capacity reached.');
  }
};

export const claimNativeBrowserNonce = (root: string, workerId: string, nonce: string): boolean => {
  const target = directory(root, 'nonces');
  const file = join(target, `${nativeBrowserStateKey([workerId, nonce])}.json`);
  try { lstatSync(file); return false; } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  requireCreationCapacity(target);
  try {
    writeFileSync(file, '{}', { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
};

export const pinNativeBrowserAccount = (
  root: string, key: string, deadline: number, choose: () => Omit<NativeBrowserAccountPin, 'expiresAt'>
): NativeBrowserAccountPin => {
  if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new Error('Native browser context expired.');
  const target = directory(root, 'pins');
  const file = join(target, `${key}.json`);
  let pin: NativeBrowserAccountPin;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
      throw new Error('Native browser account pin is not private.');
    }
    pin = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof pin.accountId !== 'string' || typeof pin.codexHome !== 'string' ||
        typeof pin.authIdentity !== 'string' || !/^[a-f0-9]{64}$/.test(pin.authIdentity) ||
        !Number.isFinite(pin.expiresAt) || pin.expiresAt !== deadline) {
      throw new Error('Native browser account pin is invalid.');
    }
    if (pin.expiresAt <= Date.now()) throw new Error('Native browser context has expired.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    requireCreationCapacity(target);
    pin = { ...choose(), expiresAt: deadline };
    try { writeFileSync(file, JSON.stringify(pin), { flag: 'wx', mode: 0o600 }); }
    catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code !== 'EEXIST') throw writeError;
      return pinNativeBrowserAccount(root, key, deadline, choose);
    }
  }
  // Refresh retention only after a verified dispatch; the fixed context deadline never extends.
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(pin), { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    try { unlinkSync(temporary); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return pin;
};
