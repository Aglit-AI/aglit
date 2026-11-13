import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const maximumBytes = 128 * 1024;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

/** Credentials are local operator data, never synced source or a Keychain lookup. */
function assertPrivate(filename: string, directory = false) {
  const stat = fs.lstatSync(filename);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile()) ||
      (!directory && (stat.nlink !== 1 || stat.size > maximumBytes)) ||
      (process.platform !== 'win32' &&
        (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) {
    throw Error('Owner-private credential file required');
  }
  if (fs.realpathSync(filename) !== path.resolve(filename))
    throw Error('Canonical credential path required');
  return stat;
}

export function readPrivateCredentialFile<T>(filename: string): T | null {
  let descriptor: number | undefined;
  try {
    assertPrivate(path.dirname(filename), true);
    const initial = assertPrivate(filename);
    descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(descriptor);
    if (opened.ino !== initial.ino || opened.dev !== initial.dev || !opened.isFile() ||
        opened.nlink !== 1 || opened.size > maximumBytes ||
        (process.platform !== 'win32' && (opened.uid !== process.getuid?.() || (opened.mode & 0o077) !== 0)))
      throw Error('Credential file changed');
    const value = fs.readFileSync(descriptor, 'utf8');
    if (Buffer.byteLength(value) > maximumBytes) throw Error('Bounded credential file required');
    return JSON.parse(value) as T;
  } catch (error) {
    if (missing(error)) return null;
    // JSON and filesystem errors can contain secret bytes. Never forward them.
    throw Error('Private credential file unavailable; check its ownership, permissions and format');
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

export function writePrivateCredentialFile(filename: string, value: unknown): void {
  const directory = path.dirname(filename);
  const temporary = path.join(directory, '.' + randomUUID() + '.tmp');
  let descriptor: number | undefined;
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    assertPrivate(directory, true);
    const bytes = Buffer.from(JSON.stringify(value));
    if (bytes.length > maximumBytes) throw Error('Bounded credential file required');
    try { assertPrivate(filename); } catch (error) { if (!missing(error)) throw error; }
    descriptor = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT |
      fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); }
    finally { bytes.fill(0); }
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, filename);
    assertPrivate(filename);
  } catch {
    throw Error('Private credential file could not be saved');
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch { /* Already published or never created. */ }
  }
}
