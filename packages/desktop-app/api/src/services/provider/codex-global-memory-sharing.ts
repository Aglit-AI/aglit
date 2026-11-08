import { getPublicApiBaseUrl } from '../../config/remote-config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from './user-model-connections';

interface Binding { version: 1; ownerId: string; accountOrigin: string; codexHome: string }
export const codexMemoryAccountOrigin = () => new URL(getPublicApiBaseUrl()).origin;
const originalHome = () => path.join(os.homedir(), '.codex');
const bindingFile = () => path.join(os.homedir(), '.aglit-ai', 'native-global-codex-memory-sharing.json');
async function readBinding(): Promise<Binding | null> {
  const file = bindingFile();
  let handle: fs.promises.FileHandle;
  try { handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 ||
        process.platform !== 'win32' && (stat.mode & 0o077 || typeof process.getuid === 'function' && stat.uid !== process.getuid()))
      throw Error('Original private Codex memory sharing binding required');
    const buffer = Buffer.alloc(4097);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 4096) throw Error('Invalid Codex memory sharing binding');
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)));
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => !['version', 'ownerId', 'accountOrigin', 'codexHome'].includes(key)) ||
        value.version !== 1 || typeof value.accountOrigin !== 'string' || new URL(value.accountOrigin).origin !== value.accountOrigin || typeof value.ownerId !== 'string' || !value.ownerId.trim() ||
        value.codexHome !== originalHome()) throw Error('Invalid original Codex memory sharing binding');
    return value as Binding;
  } finally { await handle.close(); }
}
/**
 * Explicit adoption only. Never call this on login, account switch or discovery.
 * The authorized installer/CLI action supplies its freshly authenticated owner;
 * an existing binding cannot be reassigned by a different account.
 */
export async function bindGlobalCodexMemorySharing(storage: FileStorageManager, expectedOwnerId: string, expectedAccountOrigin: string): Promise<void> {
  const owner = await currentModelOwner(storage);
  if (!expectedOwnerId || owner.ownerId !== expectedOwnerId || codexMemoryAccountOrigin() !== expectedAccountOrigin) throw Error('Original authorized memory owner required');
  const existing = await readBinding();
  if (existing) {
    if (existing.ownerId !== owner.ownerId || existing.accountOrigin !== expectedAccountOrigin) throw Error('Original Codex memories are bound to another account');
    return;
  }
  const directory = path.dirname(bindingFile());
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const parent = await fs.promises.lstat(directory);
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw Error('Original private memory sharing directory required');
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || codexMemoryAccountOrigin() !== expectedAccountOrigin) throw Error('Memory sharing account changed');
  const handle = await fs.promises.open(bindingFile(), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
    fs.constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(JSON.stringify({ version: 1, ownerId: owner.ownerId, accountOrigin: expectedAccountOrigin, codexHome: originalHome() } satisfies Binding));
    await handle.sync();
  } finally { await handle.close(); }
  const after = await currentModelOwner(storage);
  if (after.ownerId !== owner.ownerId || after.sessionId !== owner.sessionId || codexMemoryAccountOrigin() !== expectedAccountOrigin) throw Error('Memory sharing account changed');
}
/** Missing or mismatched consent never grants a newly logged-in account access. */
export async function authorizedGlobalCodexMemoryRoot(storage: FileStorageManager) {
  const owner = await currentModelOwner(storage);
  const saved = await readBinding();
  if (!saved || saved.ownerId !== owner.ownerId || saved.accountOrigin !== codexMemoryAccountOrigin()) return null;
  const assertCurrent = async () => {
    const current = await currentModelOwner(storage);
    const binding = await readBinding();
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId ||
        binding?.ownerId !== owner.ownerId || binding.accountOrigin !== saved.accountOrigin ||
        codexMemoryAccountOrigin() !== saved.accountOrigin || binding.codexHome !== saved.codexHome)
      throw Error('Original Codex memory sharing authority changed');
  };
  await assertCurrent();
  return { path: saved.codexHome, assertCurrent };
}
