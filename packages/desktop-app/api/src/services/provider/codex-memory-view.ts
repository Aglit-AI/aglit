import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { admitNativeSessionHistory } from './codex-session-history';

/** Fixed generated memory documents in admitted native homes; never config/auth/rollouts. */
export async function readAgentCodexMemories(storage: FileStorageManager, employeeId: string): Promise<RuntimeApi.GetAgentCodexMemoriesOutput> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(employeeId)) throw Error('Original agent required');
  const root = storage.getFullFilePath(['agents', employeeId, 'sessions'], { ensureParent: false });
  let entries: fs.Dirent[];
  try {
    if (fs.realpathSync(root) !== root) throw Error('Original agent memory root required');
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'empty', documents: [] }; throw error; }
  if (entries.length > 4096) throw Error('Native session inventory exceeds its budget');
  const documents: Array<{ name: string; text: string }> = [];
  let total = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[A-Za-z0-9_-]{1,128}$/.test(entry.name)) continue;
    const home = path.join(root, entry.name, '.codex-home', '.codex');
    let scope: Awaited<ReturnType<typeof admitNativeSessionHistory>> | undefined;
    for (const directory of ['memories', 'memories_v2']) for (const name of ['memory_summary.md', 'MEMORY.md']) {
      const file = path.join(home, directory, name);
      let stat: fs.Stats;
      try { stat = await fs.promises.lstat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      if (!scope) {
        scope = await admitNativeSessionHistory(storage, employeeId, entry.name);
        await scope.assertCurrent();
        if (scope.originalCodexHome !== home || fs.realpathSync(home) !== home) throw Error('Original native memory home required');
      }
      if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(file) !== file || stat.size > 131072) throw Error('Native memory document denied');
      const handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let bytes: Buffer;
      try {
        const opened = fs.fstatSync(handle);
        if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size > 131072) throw Error('Native memory document changed');
        bytes = Buffer.alloc(131073);
        const length = fs.readSync(handle, bytes, 0, bytes.length, 0);
        if (length > 131072) throw Error('Native memory document exceeds its budget');
        bytes = bytes.subarray(0, length);
      } finally { fs.closeSync(handle); }
      await scope.assertCurrent();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      total += bytes.length;
      if (total > 524288 || documents.length >= 32) throw Error('Native memory overview exceeds its budget');
      if (text.trim()) documents.push({ name: `${entry.name}/${directory}/${name}`, text });
    }
  }
  return { status: documents.length ? 'available' : 'empty', documents };
}

const memoryWrites = new Map<string, Promise<void>>();

/** Serialize saves to the same document so two stale editors cannot both succeed. */
export async function updateAgentCodexMemory(storage: FileStorageManager, employeeId: string,
  input: { name: string; text: string; expectedText: string }) {
  const key = storage.getFullFilePath(['agents', employeeId, 'sessions'], { ensureParent: false }) + '/' + input.name;
  const previous = memoryWrites.get(key) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(() => writeAgentCodexMemory(storage, employeeId, input));
  memoryWrites.set(key, pending);
  try { await pending; } finally { if (memoryWrites.get(key) === pending) memoryWrites.delete(key); }
}

/** Edit only an existing admitted document, with compare-before-write protection. */
async function writeAgentCodexMemory(storage: FileStorageManager, employeeId: string,
  input: { name: string; text: string; expectedText: string }) {
  const match = /^([A-Za-z0-9_-]{1,128})\/(memories|memories_v2)\/(memory_summary\.md|MEMORY\.md)$/.exec(input.name);
  if (!match || Buffer.byteLength(input.text, 'utf8') > 131072) throw Error('Invalid native memory document');
  const scope = await admitNativeSessionHistory(storage, employeeId, match[1]);
  await scope.assertCurrent();
  const home = scope.originalCodexHome;
  const file = path.join(home, match[2], match[3]);
  if (fs.realpathSync(home) !== home || fs.realpathSync(file) !== file) throw Error('Original native memory required');
  const handle = await fs.promises.open(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 131072) throw Error('Native memory document denied');
    const buffer = Buffer.alloc(131073);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 131072) throw Error('Native memory document exceeds its budget');
    const before = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
    if (before !== input.expectedText) throw Error('Memory changed. Refresh before saving.');
    await scope.assertCurrent();
    const current = await fs.promises.lstat(file);
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.mtimeMs !== stat.mtimeMs || current.size !== stat.size)
      throw Error('Memory changed. Refresh before saving.');
    const bytes = Buffer.from(input.text, 'utf8');
    let written = 0;
    while (written < bytes.length) {
      const result = await handle.write(bytes, written, bytes.length - written, written);
      if (!result.bytesWritten) throw Error('Memory write did not progress');
      written += result.bytesWritten;
    }
    await handle.truncate(bytes.length); await handle.sync();
    await scope.assertCurrent();
  } finally { await handle.close(); }
}
