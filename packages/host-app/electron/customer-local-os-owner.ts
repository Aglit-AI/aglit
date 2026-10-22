import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readNativePhysicalHostBinding } from '../../host-setup-shared/src/native/local-host-hardware';

export const customerLocalOsPrincipalSchema = {
  type: 'object', additionalProperties: false,
  required: ['kind', 'uid', 'hostBinding', 'installationId', 'nativeSessionId'],
  properties: {
    kind: { const: 'customer-local-os-v1' }, uid: { type: 'integer', minimum: 1 },
    hostBinding: { type: 'string', pattern: '^customer-mac:[a-f0-9]{64}$' },
    installationId: { type: 'string', format: 'uuid' }, nativeSessionId: { type: 'string', format: 'uuid' },
  },
} as const;
export interface CustomerLocalOsPrincipal {
  readonly kind: 'customer-local-os-v1'; readonly uid: number; readonly hostBinding: string;
  readonly installationId: string; readonly nativeSessionId: string;
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function parseCustomerLocalOsPrincipal(value: unknown): Readonly<CustomerLocalOsPrincipal> {
  const v = value as CustomerLocalOsPrincipal;
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      Object.keys(v).sort().join(',') !== 'hostBinding,installationId,kind,nativeSessionId,uid' ||
      v.kind !== 'customer-local-os-v1' || !Number.isSafeInteger(v.uid) || v.uid <= 0 ||
      typeof v.hostBinding !== 'string' || !/^customer-mac:[a-f0-9]{64}$/.test(v.hostBinding) ||
      typeof v.installationId !== 'string' || !uuid.test(v.installationId) ||
      typeof v.nativeSessionId !== 'string' || !uuid.test(v.nativeSessionId))
    throw new Error('Invalid native local OS principal');
  return Object.freeze({ ...v });
}
export const sameLocalOsIdentity = (a: CustomerLocalOsPrincipal, b: CustomerLocalOsPrincipal) =>
  a.kind === b.kind && a.uid === b.uid && a.hostBinding === b.hostBinding && a.installationId === b.installationId;
export const sameLocalOsSession = (a: CustomerLocalOsPrincipal, b: CustomerLocalOsPrincipal) =>
  sameLocalOsIdentity(a, b) && a.nativeSessionId === b.nativeSessionId;

/** Main-only resolver. Local OS ownership never authorizes backend accounts or remote access. */
export function createCustomerLocalOsOwner(profile: string, assertRuntime: () => void) {
  if (!path.isAbsolute(profile)) throw new Error('Native absolute profile required');
  const nativeSessionId = randomUUID();
  let adopted: Readonly<CustomerLocalOsPrincipal> | undefined;
  // Hardware is fixed for this native process. Reuse its measured binding while
  // checking the live UID, profile and installation identity on every request.
  let physicalHostBinding: Promise<string> | undefined;
  const hardware = () => physicalHostBinding ??= readNativePhysicalHostBinding(profile).catch(error => {
    physicalHostBinding = undefined; throw error;
  });
  return async (): Promise<Readonly<CustomerLocalOsPrincipal>> => {
    assertRuntime();
    const uid = process.getuid?.();
    if (process.platform !== 'darwin' || !uid || !Number.isSafeInteger(uid)) throw new Error('Local macOS user required');
    const profileStat = await fs.promises.lstat(profile);
    if (!profileStat.isDirectory() || profileStat.isSymbolicLink() || profileStat.uid !== uid ||
        await fs.promises.realpath(profile) !== profile) throw new Error('Native profile ownership changed');
    const directory = path.join(profile, 'customer-local-owner');
    try { await fs.promises.mkdir(directory, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    // Existing directories are checked without repairing ownership or permissions.
    const stat = await fs.promises.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || (stat.mode & 0o077))
      throw new Error('Local owner directory must be private and owned');
    const file = path.join(directory, 'installation-id');
    try { await fs.promises.writeFile(file, randomUUID() + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let installationId: string;
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.uid !== uid || st.nlink !== 1 || (st.mode & 0o777) !== 0o600 || st.size !== 37)
        throw new Error('Local owner identity must be private and owned');
      const bytes = await handle.readFile('utf8');
      if (!bytes.endsWith('\n')) throw new Error('Invalid local owner identity');
      installationId = bytes.slice(0, -1);
    } finally { await handle.close(); }
    const owner = parseCustomerLocalOsPrincipal({ kind: 'customer-local-os-v1', uid, installationId,
      hostBinding: await hardware(), nativeSessionId });
    if (adopted && !sameLocalOsSession(adopted, owner)) throw new Error('Local owner scope changed');
    adopted = owner;
    return owner;
  };
}
