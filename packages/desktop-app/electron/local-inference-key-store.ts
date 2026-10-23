import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'crypto';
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
import type { MacProtectedStorage } from './local-account-key-store';

export class ProtectedLocalInferenceKeyError extends Error {
  constructor() {
    super('OS-protected local inference signer unavailable');
  }
}

export type LocalInferenceSigner = {
  publicKey: string;
  sign: (canonical: string) => Buffer;
  dispose: () => void;
};

/** Trusted main-process configuration only; never accept this policy from IPC or HTTP. */
type Policy = { isManagedHost: () => boolean; fleetPublicKeys: readonly string[];customerNative?:true };

/** Held adapter. No runtime wiring, key export, implicit creation, or fleet-key fallback. */
export class LocalInferenceKeyStore {
  private readonly root: string;
  private readonly keyPath: string;

  constructor(
    directory: string,
    private readonly storage: MacProtectedStorage,
    private readonly policy: Policy
  ) {
    this.root = resolve(directory);
    this.keyPath = join(this.root, 'inference-rsa.v1');
  }

  private assertAvailable(): void {
    if (
      process.platform !== 'darwin' ||
      this.policy.isManagedHost() !== false ||
      !this.storage.isEncryptionAvailable() ||
      !this.policy.customerNative&&!this.policy.fleetPublicKeys.length
    ) {
      throw new ProtectedLocalInferenceKeyError();
    }
    // Customer signers are generated under their native owner; managed policy
    // retains its independently supplied exclusion inventory.
    for (const key of this.policy.fleetPublicKeys) createPublicKey(key);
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
      throw new ProtectedLocalInferenceKeyError();
    }
  }

  private decode(value: string): KeyObject {
    const key = createPrivateKey({ key: value, format: 'pem', type: 'pkcs8' });
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) {
      throw new ProtectedLocalInferenceKeyError();
    }
    const publicDer = createPublicKey(key).export({ format: 'der', type: 'spki' });
    for (const fleetKey of this.policy.fleetPublicKeys) {
      const fleetDer = createPublicKey(fleetKey).export({ format: 'der', type: 'spki' });
      if (publicDer.equals(fleetDer)) throw new ProtectedLocalInferenceKeyError();
    }
    return key;
  }

  create(): LocalInferenceSigner {
    let handle: number | undefined;
    let created = false;
    try {
      this.assertAvailable();
      try {
        mkdirSync(this.root, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      this.assertDirectory();
      // Reserve before generation/encryption. Never overwrite an existing identity.
      handle = openSync(
        this.keyPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600
      );
      created = true;
      const pair = generateKeyPairSync('rsa', { modulusLength: 3072 });
      const pem = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
      const sealed = this.storage.encryptString(pem);
      if (!Buffer.isBuffer(sealed) || sealed.length === 0 || sealed.length > 32768) {
        throw new ProtectedLocalInferenceKeyError();
      }
      const decoded = this.decode(this.storage.decryptString(sealed));
      const expected = pair.publicKey.export({ format: 'der', type: 'spki' });
      if (!createPublicKey(decoded).export({ format: 'der', type: 'spki' }).equals(expected)) {
        throw new ProtectedLocalInferenceKeyError();
      }
      writeFileSync(handle, sealed);
      fsyncSync(handle);
      closeSync(handle);
      handle = undefined;
      return this.load();
    } catch {
      if (handle !== undefined) closeSync(handle);
      if (created) {
        try {
          unlinkSync(this.keyPath);
        } catch {
          /* fail closed */
        }
      }
      throw new ProtectedLocalInferenceKeyError();
    }
  }

  load(): LocalInferenceSigner {
    let handle: number | undefined;
    try {
      this.assertAvailable();
      this.assertDirectory();
      handle = openSync(this.keyPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const entry = fstatSync(handle);
      if (
        !entry.isFile() ||
        entry.uid !== process.getuid?.() ||
        entry.nlink !== 1 ||
        (entry.mode & 0o077) !== 0 ||
        entry.size === 0 ||
        entry.size > 32768
      ) {
        throw new ProtectedLocalInferenceKeyError();
      }
      let key: KeyObject | undefined = this.decode(
        this.storage.decryptString(readFileSync(handle))
      );
      const publicKey = createPublicKey(key).export({ format: 'pem', type: 'spki' }).toString();
      return {
        publicKey,
        sign: canonical => {
          try {
            this.assertAvailable();
            if (
              !key ||
              typeof canonical !== 'string' ||
              canonical.length === 0 ||
              canonical.length > 65536
            )
              throw new ProtectedLocalInferenceKeyError();
            // Recheck exclusion policy if trusted configuration changed since loading.
            const der = createPublicKey(key).export({ format: 'der', type: 'spki' });
            if (
              this.policy.fleetPublicKeys.some(fleet =>
                createPublicKey(fleet).export({ format: 'der', type: 'spki' }).equals(der)
              )
            ) {
              throw new ProtectedLocalInferenceKeyError();
            }
            return sign('RSA-SHA256', Buffer.from(canonical), key);
          } catch {
            throw new ProtectedLocalInferenceKeyError();
          }
        },
        dispose: () => {
          key = undefined;
        },
      };
    } catch {
      throw new ProtectedLocalInferenceKeyError();
    } finally {
      if (handle !== undefined) closeSync(handle);
    }
  }
}
