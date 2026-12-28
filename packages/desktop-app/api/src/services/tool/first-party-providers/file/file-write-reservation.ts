import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

// Reserve all targets in one turn. Never wait for another agent while holding
// a subset, or release on a timer while a native operation could still write.
const writers = new Set<string>();

async function canonical(file: string): Promise<string> {
  const resolved = await realpath(file).catch(async (error: NodeJS.ErrnoException) => {
    const parent = path.dirname(file);
    if (error.code !== 'ENOENT' || parent === file) throw error;
    return path.join(await canonical(parent), path.basename(file));
  });
  return process.platform === 'linux' ? resolved : resolved.toLowerCase();
}

export async function reserveFileWrites(files: Iterable<string>) {
  const keys = new Set(await Promise.all(Array.from(files, canonical)));
  for (const key of keys) {
    if (writers.has(key)) throw Error('File busy. Another Aglit edit is in progress. Read the latest version before retrying.');
  }
  for (const key of keys) writers.add(key);
  return () => { for (const key of keys) writers.delete(key); };
}

export async function requireAbsent(file: string) {
  try {
    await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw Error('File appeared during the edit. Compare both versions before saving.');
}

type TextIO = {
  readFile(file: string): Promise<Buffer>;
  writeFile(file: string, bytes: Buffer): Promise<unknown>;
};

export async function commitText(io: TextIO, file: string, before: string | undefined, after: string) {
  const expected = Buffer.from(after, 'utf8');
  if (before === undefined) await requireAbsent(file);
  else if (!(await io.readFile(file)).equals(Buffer.from(before, 'utf8'))) {
    throw Error('File changed during the edit. Refresh and compare before saving.');
  }
  try {
    await io.writeFile(file, expected);
    if ((await io.readFile(file)).equals(expected)) return;
  } catch {
    // Even a timeout can happen after the server accepted the write.
  }
  throw Error('Delivery unconfirmed. Reopen and compare the file before retrying. No automatic restore was attempted.');
}
