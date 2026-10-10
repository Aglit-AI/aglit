import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';
import { assertUnmanagedHostShellEnvironment } from './local-host-shell-profile';
import {
  canonicalControllerJson,
  controllerRequestHash,
  HostControllerError,
  matchesHostControllerSchema,
} from './local-host-controller-authorization';
import {
  hostControllerSchemas,
  type HostControllerIssuerMetadata,
  type HostControllerRequest,
  type HostControllerSessionScope,
} from './local-host-controller-contract';

/** Installed host OS custody adapter. Never supplied by a tool request or renderer. */
export interface HostIssuerProtection {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

/** Explicit composition in a host Electron controller only; importing never provisions a key. */
export function createOSProtectedHostControllerIssuer(
  directory: string
): ProtectedHostControllerIssuer {
  assertUnmanagedHostShellEnvironment();
  if (process.platform !== 'darwin') throw new HostControllerError(503, 'mac_host_issuer_required');
  const storage = (require('electron') as typeof import('electron')).safeStorage;
  if (!storage?.isEncryptionAvailable())
    throw new HostControllerError(503, 'host_issuer_os_custody_required');
  return new ProtectedHostControllerIssuer(directory, storage);
}

/** Candidate key creation confers no approval. No plaintext or managed-identity fallback. */
export class ProtectedHostControllerIssuer {
  constructor(
    private readonly directory: string,
    private readonly protection?: HostIssuerProtection
  ) {}
  private assertCustody(): string {
    assertUnmanagedHostShellEnvironment();
    if (!this.protection?.isEncryptionAvailable())
      throw new HostControllerError(503, 'host_issuer_os_custody_required');
    const stat = fs.lstatSync(this.directory);
    if (
      !path.isAbsolute(this.directory) ||
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      fs.realpathSync(this.directory) !== this.directory ||
      (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new HostControllerError(503, 'private_host_issuer_directory_required');
    return path.join(this.directory, 'isolated-controller-issuer.enc');
  }
  async provision(): Promise<HostControllerIssuerMetadata> {
    const file = this.assertCustody();
    await readNativePhysicalHost();
    this.assertCustody();
    const key = crypto.generateKeyPairSync('ed25519');
    const encrypted = this.protection!.encryptString(
      key.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    );
    if (!Buffer.isBuffer(encrypted) || !encrypted.length || encrypted.length > 65536)
      throw new HostControllerError(503, 'host_issuer_encryption_failed');
    try {
      fs.writeFileSync(file, encrypted, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      throw new HostControllerError(
        503,
        (error as NodeJS.ErrnoException).code === 'EEXIST'
          ? 'host_issuer_already_provisioned'
          : 'host_issuer_custody_unavailable'
      );
    }
    return this.metadata(key.publicKey);
  }
  private readKey(): crypto.KeyObject {
    const file = this.assertCustody();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (
        !stat.isFile() ||
        (stat.mode & 0o077) !== 0 ||
        stat.size > 65536 ||
        (process.getuid && stat.uid !== process.getuid())
      )
        throw new HostControllerError(503, 'private_host_issuer_file_required');
      const key = crypto.createPrivateKey(this.protection!.decryptString(fs.readFileSync(fd)));
      if (key.asymmetricKeyType !== 'ed25519')
        throw new HostControllerError(503, 'host_issuer_key_invalid');
      return key;
    } finally {
      fs.closeSync(fd);
    }
  }
  private metadata(key: crypto.KeyObject): HostControllerIssuerMetadata {
    const publicKey = key.type === 'public' ? key : crypto.createPublicKey(key);
    return {
      public_key: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      fingerprint_sha256: crypto
        .createHash('sha256')
        .update(publicKey.export({ format: 'der', type: 'spki' }))
        .digest('hex'),
    };
  }
  getMetadata(): HostControllerIssuerMetadata {
    return this.metadata(this.readKey());
  }
  /** Host backend use only. Approval scope must come from the live principal resolver. */
  signApprovedRequest(
    scope: HostControllerSessionScope,
    request: HostControllerRequest,
    pinnedPublicKey: string,
    now: number
  ): string {
    if (
      !matchesHostControllerSchema(hostControllerSchemas.HostControllerSessionScope, scope) ||
      !matchesHostControllerSchema(hostControllerSchemas.HostControllerRequest, request) ||
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      scope.issued_at > now ||
      scope.expires_at <= now ||
      scope.expires_at - scope.issued_at > 300000
    )
      throw new HostControllerError(403, 'approved_live_host_session_required');
    const key = this.readKey();
    const pinned = crypto.createPublicKey(pinnedPublicKey);
    if (
      pinned.asymmetricKeyType !== 'ed25519' ||
      !crypto
        .createPublicKey(key)
        .export({ format: 'der', type: 'spki' })
        .equals(pinned.export({ format: 'der', type: 'spki' }))
    )
      throw new HostControllerError(403, 'host_issuer_not_approved');
    const claims = {
      ...scope,
      version: 1,
      scope: 'isolated-host-setup',
      request_sha256: controllerRequestHash(request),
      nonce: crypto.randomUUID(),
      issued_at: now,
    };
    const payload = Buffer.from(canonicalControllerJson(claims)).toString('base64url');
    return (
      'Bearer v1.' +
      payload +
      '.' +
      crypto
        .sign(null, Buffer.from('aglit-isolated-host-controller/v1\n' + payload), key)
        .toString('base64url')
    );
  }
}
