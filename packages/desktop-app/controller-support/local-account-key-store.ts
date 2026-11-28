import { randomBytes, timingSafeEqual } from 'crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { join, resolve } from 'path';

/** Supply Electron safeStorage from the ready host main process, never a renderer. */
export interface MacProtectedStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

export const protectedLocalAccountStoragePhases = ['availability', 'directory', 'seal', 'roundtrip', 'key-create', 'key-write', 'key-read', 'unseal', 'verify', 'unknown'] as const;
export type ProtectedLocalAccountStoragePhase = typeof protectedLocalAccountStoragePhases[number];

export class ProtectedLocalAccountStorageError extends Error {
  constructor(readonly phase: ProtectedLocalAccountStoragePhase = 'unknown') {
    super('OS-protected local account storage unavailable');
  }
}

function failure(error: unknown, phase: ProtectedLocalAccountStoragePhase): ProtectedLocalAccountStorageError {
  return error instanceof ProtectedLocalAccountStorageError && protectedLocalAccountStoragePhases.includes(error.phase)
    ? error : new ProtectedLocalAccountStorageError(phase);
}

/** Explicit creation only. Loading never replaces a missing or damaged vault key. */
export class LocalAccountKeyStore {
  private readonly root: string;
  private readonly keyPath: string;

  constructor(
    directory: string,
    private readonly storage: MacProtectedStorage
  ) {
    this.root = resolve(directory);
    this.keyPath = join(this.root, 'vault-key.v1');
  }

  private assertAvailable(): void {
    if (process.platform !== 'darwin' || !this.storage.isEncryptionAvailable()) {
      throw new ProtectedLocalAccountStorageError('availability');
    }
  }

  private assertDirectory(): void {
    const entry = lstatSync(this.root);
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      entry.uid !== process.getuid?.() ||
      (entry.mode & 0o077) !== 0 ||
      realpathSync(this.root) !== this.root
    ) {
      throw new ProtectedLocalAccountStorageError('directory');
    }
  }

  /** Retry interrupted first initialization only while the private vault is empty. */
  initialize(): Buffer {
    let phase: ProtectedLocalAccountStoragePhase = 'availability';
    try {
      this.assertAvailable();
      phase = 'directory';
      try { mkdirSync(this.root, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      this.assertDirectory();
      phase = 'key-read';
      try { lstatSync(this.keyPath); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return this.create();
      }
      return this.load();
    } catch (error) { throw failure(error, phase); }
  }

  create(): Buffer {
    let key: Buffer | undefined;
    let roundTrip: Buffer | undefined;
    let handle: number | undefined;
    let createdFile: ReturnType<typeof fstatSync> | undefined;
    let createdRoot: ReturnType<typeof lstatSync> | undefined;
    let phase: ProtectedLocalAccountStoragePhase = 'availability';
    try {
      this.assertAvailable();
      phase = 'directory';
      // Do not recursively create or repair untrusted directories.
      try {
        mkdirSync(this.root, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      this.assertDirectory();
      const original = lstatSync(this.root);
      createdRoot = original;
      if (readdirSync(this.root).length) throw new ProtectedLocalAccountStorageError('directory');
      phase = 'seal';
      key = randomBytes(32);
      const sealed = this.storage.encryptString(key.toString('hex'));
      if (!Buffer.isBuffer(sealed) || !sealed.length) throw new ProtectedLocalAccountStorageError('seal');
      phase = 'roundtrip';
      roundTrip = this.decode(this.storage.decryptString(sealed), 'roundtrip');
      if (!timingSafeEqual(key, roundTrip)) throw new ProtectedLocalAccountStorageError('roundtrip');
      // OS encryption can display an authorization dialog. Reprove the same
      // empty directory after it returns; never add a key alongside old payloads.
      phase = 'directory';
      this.assertDirectory();
      const current = lstatSync(this.root);
      if (current.dev !== original.dev || current.ino !== original.ino || readdirSync(this.root).length)
        throw new ProtectedLocalAccountStorageError('directory');
      phase = 'key-create';
      handle = openSync(
        this.keyPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600
      );
      createdFile = fstatSync(handle);
      phase = 'key-write';
      writeFileSync(handle, sealed);
      fsyncSync(handle);
      closeSync(handle);
      handle = undefined;
      // Verify actual ownership/mode and OS decryption before handing out the key.
      const loaded = this.load();
      key.fill(0);
      return loaded;
    } catch (error) {
      if (handle !== undefined) closeSync(handle);
      if (createdFile && createdRoot) {
        try {
          this.assertDirectory();
          const root = lstatSync(this.root), file = lstatSync(this.keyPath);
          if (root.dev === createdRoot.dev && root.ino === createdRoot.ino &&
              file.isFile() && !file.isSymbolicLink() && file.dev === createdFile.dev && file.ino === createdFile.ino)
            unlinkSync(this.keyPath);
        } catch {
          /* Changed or unavailable custody is preserved and remains fail closed. */
        }
      }
      key?.fill(0);
      throw failure(error, phase);
    } finally {
      roundTrip?.fill(0);
    }
  }

  load(): Buffer {
    let handle: number | undefined;
    let phase: ProtectedLocalAccountStoragePhase = 'availability';
    try {
      this.assertAvailable();
      phase = 'directory';
      this.assertDirectory();
      phase = 'key-read';
      handle = openSync(this.keyPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const entry = fstatSync(handle);
      if (
        !entry.isFile() ||
        entry.uid !== process.getuid?.() ||
        (entry.mode & 0o077) !== 0 ||
        entry.size === 0 ||
        entry.size > 8192
      ) {
        throw new ProtectedLocalAccountStorageError('verify');
      }
      const sealed = readFileSync(handle);
      phase = 'unseal';
      const value = this.storage.decryptString(sealed);
      phase = 'verify';
      return this.decode(value);
    } catch (error) {
      throw failure(error, phase);
    } finally {
      if (handle !== undefined) closeSync(handle);
    }
  }

  private decode(value: string, phase: ProtectedLocalAccountStoragePhase = 'verify'): Buffer {
    if (!/^[0-9a-f]{64}$/.test(value)) throw new ProtectedLocalAccountStorageError(phase);
    return Buffer.from(value, 'hex');
  }
}
