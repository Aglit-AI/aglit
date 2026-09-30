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

export class ProtectedLocalAccountStorageError extends Error {
  constructor() {
    super('OS-protected local account storage unavailable');
  }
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
      throw new ProtectedLocalAccountStorageError();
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
      throw new ProtectedLocalAccountStorageError();
    }
  }

  create(): Buffer {
    let key: Buffer | undefined;
    let roundTrip: Buffer | undefined;
    let handle: number | undefined;
    let created = false;
    try {
      this.assertAvailable();
      // Do not recursively create or repair untrusted directories.
      try {
        mkdirSync(this.root, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      this.assertDirectory();
      key = randomBytes(32);
      const sealed = this.storage.encryptString(key.toString('hex'));
      if (!Buffer.isBuffer(sealed) || !sealed.length) throw new ProtectedLocalAccountStorageError();
      roundTrip = this.decode(this.storage.decryptString(sealed));
      if (!timingSafeEqual(key, roundTrip)) throw new ProtectedLocalAccountStorageError();
      handle = openSync(
        this.keyPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600
      );
      created = true;
      writeFileSync(handle, sealed);
      fsyncSync(handle);
      closeSync(handle);
      handle = undefined;
      // Verify actual ownership/mode and OS decryption before handing out the key.
      const loaded = this.load();
      key.fill(0);
      return loaded;
    } catch {
      if (handle !== undefined) closeSync(handle);
      if (created) {
        try {
          unlinkSync(this.keyPath);
        } catch {
          /* remain fail closed */
        }
      }
      key?.fill(0);
      throw new ProtectedLocalAccountStorageError();
    } finally {
      roundTrip?.fill(0);
    }
  }

  load(): Buffer {
    let handle: number | undefined;
    try {
      this.assertAvailable();
      this.assertDirectory();
      handle = openSync(this.keyPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const entry = fstatSync(handle);
      if (
        !entry.isFile() ||
        entry.uid !== process.getuid?.() ||
        (entry.mode & 0o077) !== 0 ||
        entry.size === 0 ||
        entry.size > 8192
      ) {
        throw new ProtectedLocalAccountStorageError();
      }
      return this.decode(this.storage.decryptString(readFileSync(handle)));
    } catch {
      throw new ProtectedLocalAccountStorageError();
    } finally {
      if (handle !== undefined) closeSync(handle);
    }
  }

  private decode(value: string): Buffer {
    if (!/^[0-9a-f]{64}$/.test(value)) throw new ProtectedLocalAccountStorageError();
    return Buffer.from(value, 'hex');
  }
}
