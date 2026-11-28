import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LocalAccountKeyStore, type MacProtectedStorage } from './local-account-key-store';
import { parseCustomerLocalOsPrincipal, type CustomerLocalOsPrincipal } from '../electron/customer-local-os-owner';
import { parseFactoryJson, parseCustomerMacFactoryProof, type CustomerMacFactoryMaterial } from './customer-mac-factory-contract';
import schema from '../../host-app/electron/customer-mac-desktop-continuation.schema.json';
import sharedAdminSchema from '../../host-app/electron/customer-mac-desktop-continuation-v3.schema.json';
import { isSharedAdmin, customerMacGuestUser, assertCustomerMacCredential, type CustomerMacCredentialPolicy } from './customer-mac-credential-policy';

const namespace = 'customer-mac-desktop-v1';
const failure = () => new Error('The original mini computer credential is unavailable; its setup is preserved');
type StableOwner = Omit<CustomerLocalOsPrincipal, 'nativeSessionId'>;
export interface CustomerMacDesktopBinding {
  credentialPolicy?: CustomerMacCredentialPolicy;
  kind: 'aglit-customer-mac-desktop-binding-v1'; owner: StableOwner; vmId: string; restoreId: string;
  catalogSha256: string; factoryId: string; workerSourceCommit: string;
  cloneConfigurationSha256: string; cloneVZIdentifierSha256: string; actualMac: string; actualSerial: string;
  sshClientPublicKey: string; enrollmentNonce: string;
}
export interface CustomerMacDesktopContext {
  binding: CustomerMacDesktopBinding; owner: CustomerLocalOsPrincipal; catalog: CustomerMacFactoryMaterial;
}
export interface CustomerMacDesktopEnrollment {
  kind: 'aglit-customer-mac-desktop-enrolled-v1'; binding: CustomerMacDesktopBinding;
  enrollmentBindingSha256: string; guestGeneratedUid: string; sshHostPublicKey: string; sshHostFingerprint: string;
}
interface Reservation {
  kind: 'aglit-customer-mac-desktop-reservation-v1'; binding: CustomerMacDesktopBinding;
  iv: string; tag: string; ciphertext: string;
}
type JsonObject = Record<string, unknown>;

/** These closed contracts are private main-process values, never an IPC admission API. */
export function checkCustomerMacDesktopContract(value: unknown, name: keyof typeof schema.$defs): void {
  type Rule = { $ref?: string; type?: string; const?: unknown; enum?: unknown[]; pattern?: string; format?: string;
    minimum?: number; maximum?: number; required?: string[]; properties?: Record<string, Rule>; additionalProperties?: boolean };
  const candidate = value as { kind?: unknown; credentialPolicy?: unknown; binding?: { credentialPolicy?: unknown } };
  const source = candidate && (Object.hasOwn(candidate, 'credentialPolicy') ||
    (candidate.binding && Object.hasOwn(candidate.binding, 'credentialPolicy')) ||
    (typeof candidate.kind === 'string' && candidate.kind.endsWith('-v3'))) ? sharedAdminSchema : schema;
  const visit = (v: unknown, r: Rule, depth: number): void => {
    if (depth > 12) throw failure();
    if (r.$ref) {
      const key = /^#\/\$defs\/([A-Za-z]+)$/.exec(r.$ref)?.[1];
      if (!key || !Object.hasOwn(source.$defs, key)) throw failure();
      return visit(v, (source.$defs as unknown as Record<string, Rule>)[key], depth + 1);
    }
    if ((Object.hasOwn(r, 'const') && v !== r.const) || (r.enum && !r.enum.includes(v))) throw failure();
    if (r.type === 'object') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw failure();
      const o = v as JsonObject;
      if (r.required?.some(k => !Object.hasOwn(o, k)) ||
          (r.additionalProperties === false && Object.keys(o).some(k => !Object.hasOwn(r.properties ?? {}, k)))) throw failure();
      for (const [k, child] of Object.entries(r.properties ?? {})) if (Object.hasOwn(o, k)) visit(o[k], child, depth + 1);
    }
    if (r.type === 'string' && (typeof v !== 'string' || v.includes('\0') ||
        (r.pattern && !new RegExp(r.pattern).test(v)) ||
        (r.format === 'date-time' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(v)))) throw failure();
    if (r.type === 'integer' && (!Number.isSafeInteger(v) || (r.minimum !== undefined && (v as number) < r.minimum) ||
        (r.maximum !== undefined && (v as number) > r.maximum))) throw failure();
    if (r.type === 'boolean' && typeof v !== 'boolean') throw failure();
  };
  visit(value, source.$defs[name] as unknown as Rule, 0);
}
export function canonicalDesktopJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const result = JSON.stringify(value); if (typeof result !== 'string') throw failure(); return result;
  }
  if (Array.isArray(value)) throw failure();
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalDesktopJson((value as JsonObject)[k])).join(',') + '}';
}
export const desktopPublicDigest = (value: unknown) => createHash('sha256').update(canonicalDesktopJson(value)).digest('hex');
const same = (a: unknown, b: unknown) => canonicalDesktopJson(a) === canonicalDesktopJson(b);
export function desktopStableOwner(owner: CustomerLocalOsPrincipal): StableOwner {
  const native = parseCustomerLocalOsPrincipal(owner);
  return { kind: native.kind, uid: native.uid, hostBinding: native.hostBinding, installationId: native.installationId };
}
function contextChecked(context: CustomerMacDesktopContext): CustomerMacDesktopBinding {
  checkCustomerMacDesktopContract(context.binding, 'binding');
  const b = context.binding;
  if (process.platform !== 'darwin' || process.getuid?.() !== context.owner.uid || !same(b.owner, desktopStableOwner(context.owner)) ||
      isSharedAdmin(context.catalog) !== isSharedAdmin(b) ||
      context.catalog.manifest.factoryId !== b.factoryId || context.catalog.manifest.workerSourceCommit !== b.workerSourceCommit ||
      context.catalog.factorySourceCommit !== b.workerSourceCommit || context.catalog.manifest.factoryMac === b.actualMac ||
      context.catalog.manifest.factoryVZIdentifierSha256 === b.cloneVZIdentifierSha256) throw failure();
  return b;
}
function hostFingerprint(key: string) {
  const blob = Buffer.from(key.split(' ')[1], 'base64');
  if (blob.length !== 51 || blob.toString('base64') !== key.split(' ')[1] || blob.readUInt32BE(0) !== 11 ||
      blob.subarray(4, 15).toString('ascii') !== 'ssh-ed25519' || blob.readUInt32BE(15) !== 32) throw failure();
  return 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

/** Separate durable encrypted namespace. A missing existing key/entry is never repaired or adopted.
 * Reserve before the single enroll RPC. On uncertain result, only a matching native status may bind it.
 * Deletion is deliberately absent: app close/cancellation erases memory, not the owner’s recovery state. */
export class CustomerMacDesktopCredentialStore {
  private readonly root: string;
  private readonly directoryIds = new Map<string, { dev: number; ino: number }>();
  constructor(private readonly profile: string, private readonly protectedStorage: MacProtectedStorage) {
    if (!path.isAbsolute(profile)) throw failure();
    this.root = path.join(profile, namespace);
  }
  private directory(file: string) {
    const s = fs.lstatSync(file);
    if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o077) || fs.realpathSync(file) !== file) throw failure();
    const before = this.directoryIds.get(file);
    if (before && (before.dev !== s.dev || before.ino !== s.ino)) throw failure();
    this.directoryIds.set(file, { dev: s.dev, ino: s.ino });
  }
  private profileDirectory() {
    const s = fs.lstatSync(this.profile);
    if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o022) || fs.realpathSync(this.profile) !== this.profile) throw failure();
    const before = this.directoryIds.get(this.profile);
    if (before && (before.dev !== s.dev || before.ino !== s.ino)) throw failure();
    this.directoryIds.set(this.profile, { dev: s.dev, ino: s.ino });
  }
  private syncDirectory(directory: string) {
    if (directory === this.profile) this.profileDirectory(); else this.directory(directory);
    const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
      const held = fs.fstatSync(fd); const admitted = this.directoryIds.get(directory)!;
      if (!held.isDirectory() || held.uid !== process.getuid?.() || held.dev !== admitted.dev || held.ino !== admitted.ino ||
          (held.mode & (directory === this.profile ? 0o022 : 0o077))) throw failure();
      fs.fsyncSync(fd);
      const after = fs.fstatSync(fd); const named = fs.lstatSync(directory);
      if (after.dev !== held.dev || after.ino !== held.ino || named.dev !== held.dev || named.ino !== held.ino) throw failure();
    } finally { fs.closeSync(fd); }
  }
  private read(file: string): Buffer {
    this.directory(path.dirname(file));
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid?.() || (before.mode & 0o777) !== 0o600 ||
          before.size < 1 || before.size > 65536) throw failure();
      const bounded = Buffer.alloc(before.size + 1);
      let count = 0;
      while (count < bounded.length) {
        const read = fs.readSync(fd, bounded, count, bounded.length - count, count); if (!read) break; count += read;
      }
      const bytes = bounded.subarray(0, count); const after = fs.fstatSync(fd); const named = fs.lstatSync(file);
      if (before.dev !== named.dev || before.ino !== named.ino || !after.isFile() || before.nlink !== after.nlink ||
          before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.length !== before.size) {
        bytes.fill(0); throw failure();
      }
      return bytes;
    } finally { fs.closeSync(fd); this.directory(path.dirname(file)); }
  }
  private write(file: string, bytes: Buffer) {
    this.directory(path.dirname(file));
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    const actual = this.read(file);
    try { if (actual.length !== bytes.length || !timingSafeEqual(actual, bytes)) throw failure(); }
    finally { actual.fill(0); }
    this.syncDirectory(path.dirname(file));
  }
  private entry(binding: CustomerMacDesktopBinding) { return path.join(this.root, binding.restoreId); }
  private parse<T>(file: string, name: keyof typeof schema.$defs): T {
    const data = this.read(file);
    try { const v = parseFactoryJson(data.toString('utf8')); checkCustomerMacDesktopContract(v, name); return v as T; }
    finally { data.fill(0); }
  }
  private reservation(context: CustomerMacDesktopContext): Reservation {
    const binding = contextChecked(context); this.profileDirectory(); this.directory(this.root); this.directory(this.entry(binding));
    const reserved = this.parse<Reservation>(path.join(this.entry(binding), 'reserved.v1.json'), 'reservation');
    if (!same(reserved.binding, binding)) throw failure();
    return reserved;
  }
  private key(): Buffer {
    // Check key custody both before and after the existing safeStorage-backed implementation.
    const pathToKey = path.join(this.root, 'vault-key.v1'); const before = this.read(pathToKey);
    let key: Buffer | undefined;
    try {
      key = new LocalAccountKeyStore(this.root, this.protectedStorage).load();
      const after = this.read(pathToKey);
      try { if (before.length !== after.length || !timingSafeEqual(before, after)) throw failure(); }
      finally { after.fill(0); }
      return key;
    } catch { key?.fill(0); throw failure(); }
    finally { before.fill(0); }
  }
  async reserve(context: CustomerMacDesktopContext, credential: Readonly<Buffer>, assertLive: () => Promise<void>): Promise<void> {
    await assertLive(); const binding = contextChecked(context); this.profileDirectory();
    assertCustomerMacCredential(binding, credential);
    let newRoot = false;
    try { fs.mkdirSync(this.root, { mode: 0o700 }); newRoot = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw failure(); }
    this.directory(this.root);
    if (newRoot) this.syncDirectory(this.profile);
    let key: Buffer | undefined;
    try {
      if (newRoot) {
        if (fs.readdirSync(this.root).length) throw failure();
        key = new LocalAccountKeyStore(this.root, this.protectedStorage).create();
        this.syncDirectory(this.root);
      } else key = this.key();
      await assertLive(); contextChecked(context); this.directory(this.root);
      // A failed reservation is preserved. No retry may overwrite its entry or create another password.
      fs.mkdirSync(this.entry(binding), { mode: 0o700 }); this.directory(this.entry(binding));
      this.syncDirectory(this.root);
      const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(canonicalDesktopJson(binding)));
      const encrypted = Buffer.concat([cipher.update(credential), cipher.final()]);
      const reservation: Reservation = { kind: 'aglit-customer-mac-desktop-reservation-v1', binding,
        iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext: encrypted.toString('base64') };
      encrypted.fill(0); checkCustomerMacDesktopContract(reservation, 'reservation');
      const bytes = Buffer.from(canonicalDesktopJson(reservation) + '\n');
      try { this.write(path.join(this.entry(binding), 'reserved.v1.json'), bytes); }
      finally { bytes.fill(0); }
      await assertLive();
    } catch { throw failure(); } finally { key?.fill(0); }
  }
  async bindEnrollment(context: CustomerMacDesktopContext, rawProof: string, assertLive: () => Promise<void>,
    observed: { action: 'enroll' | 'status'; requestNonce: string } = { action: 'enroll', requestNonce: context.binding.enrollmentNonce }): Promise<CustomerMacDesktopEnrollment> {
    await assertLive(); const binding = contextChecked(context); this.reservation(context);
    if (!/^[0-9a-f]{64}$/.test(observed.requestNonce)) throw failure();
    const request = { factoryId: binding.factoryId, ownerVmId: binding.vmId.slice(6), requestNonce: observed.requestNonce,
      workerSourceCommit: binding.workerSourceCommit, expectedMac: binding.actualMac, expectedSerial: binding.actualSerial,
      cloneVZIdentifierSha256: binding.cloneVZIdentifierSha256, cloneConfigurationSha256: binding.cloneConfigurationSha256 };
    const proof = parseCustomerMacFactoryProof(rawProof, observed.action, context.catalog, request, binding.sshClientPublicKey);
    if (proof.enrollmentNonce !== binding.enrollmentNonce || proof.sshClientPublicKey !== binding.sshClientPublicKey ||
        proof.guestUser !== customerMacGuestUser(context.binding) || proof.guestUid !== 501 || typeof proof.guestGeneratedUid !== 'string' ||
        typeof proof.sshHostPublicKey !== 'string' || hostFingerprint(proof.sshHostPublicKey) !== proof.sshHostFingerprint) throw failure();
    const result: CustomerMacDesktopEnrollment = { kind: 'aglit-customer-mac-desktop-enrolled-v1', binding,
      // Hash actual stable proof fields; never manufacture an enroll observation from status.
      enrollmentBindingSha256: desktopPublicDigest(Object.fromEntries(Object.entries(proof).filter(([key]) =>
        !['requestNonce', 'observationAction', 'guestCredentialVerified', 'observedAtUTC'].includes(key)))),
      guestGeneratedUid: proof.guestGeneratedUid.toLowerCase(), sshHostPublicKey: proof.sshHostPublicKey,
      sshHostFingerprint: proof.sshHostFingerprint as string };
    checkCustomerMacDesktopContract(result, 'enrolled'); await assertLive();
    const file = path.join(this.entry(binding), 'enrolled.v1.json');
    const bytes = Buffer.from(canonicalDesktopJson(result) + '\n');
    try {
      try { this.write(file, bytes); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw failure();
        if (!same(this.parse<CustomerMacDesktopEnrollment>(file, 'enrolled'), result)) throw failure();
      }
    } finally { bytes.fill(0); }
    await assertLive(); return Object.freeze(result);
  }
  async load(context: CustomerMacDesktopContext, assertLive: () => Promise<void>): Promise<CustomerMacDesktopEnrollment> {
    await assertLive(); const reserved = this.reservation(context);
    const enrolled = this.parse<CustomerMacDesktopEnrollment>(path.join(this.entry(context.binding), 'enrolled.v1.json'), 'enrolled');
    if (!same(enrolled.binding, reserved.binding)) throw failure();
    const key = this.key(); key.fill(0); await assertLive(); return Object.freeze(enrolled);
  }
  async withCredential<T>(context: CustomerMacDesktopContext, enrolled: CustomerMacDesktopEnrollment,
    assertLive: () => Promise<void>, consume: (credential: Readonly<Buffer>) => Promise<T>): Promise<T> {
    await assertLive(); const actual = await this.load(context, assertLive);
    if (!same(actual, enrolled)) throw failure();
    const reserved = this.reservation(context); let key: Buffer | undefined; let credential: Buffer | undefined;
    try {
      key = this.key(); const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(reserved.iv, 'hex'));
      decipher.setAAD(Buffer.from(canonicalDesktopJson(reserved.binding))); decipher.setAuthTag(Buffer.from(reserved.tag, 'hex'));
      let firstChunk: Buffer | undefined; let lastChunk: Buffer | undefined;
      try {
        firstChunk = decipher.update(Buffer.from(reserved.ciphertext, 'base64'));
        lastChunk = decipher.final(); credential = Buffer.concat([firstChunk, lastChunk]);
      } finally { firstChunk?.fill(0); lastChunk?.fill(0); }
      assertCustomerMacCredential(context.binding, credential);
      await assertLive(); const result = await consume(credential); await assertLive(); return result;
    } finally { key?.fill(0); credential?.fill(0); }
  }
}
