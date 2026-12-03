import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type InstalledEmployeeIdentity = Readonly<{
  kind: 'aglit-installed-employee-identity-v2';
  version: 2;
  employeeId: string;
  deviceId: string;
  deviceIdentityFingerprint: string;
}>;
export const INSTALLED_EMPLOYEE_IDENTITY_FILE = 'installed-employee-identity.json';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const safeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const identityRevision = (stat: fs.BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
let currentIdentity: { file: string; revision: string; value: InstalledEmployeeIdentity } | undefined;

function assertPrivateIdentityFile(stat: fs.BigIntStats): void {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 8192n ||
      process.platform !== 'win32' && (stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o077n) !== 0n))
    throw Error('Original private employee identity required');
}

/** Private native-owner storage provenance. Never accept a caller-supplied alias map. */
export function readInstalledEmployeeIdentity(profileRoot: string): InstalledEmployeeIdentity | null {
  const file = path.join(profileRoot, INSTALLED_EMPLOYEE_IDENTITY_FILE);
  let fd: number;
  try {
    if (currentIdentity?.file === file) {
      const stat = fs.lstatSync(file, { bigint: true });
      assertPrivateIdentityFile(stat);
      if (currentIdentity.revision === identityRevision(stat)) return currentIdentity.value;
    }
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    assertPrivateIdentityFile(stat);
    const value = JSON.parse(fs.readFileSync(fd, 'utf8')) as InstalledEmployeeIdentity;
    // Prior development identities are discarded, never translated or aliased.
    if (value.version !== 2) return null;
    if (Object.keys(value).sort().join(',') !== 'deviceId,deviceIdentityFingerprint,employeeId,kind,version' ||
        value.kind !== 'aglit-installed-employee-identity-v2' ||
        !uuid.test(value.employeeId) || !safeId.test(value.deviceId) ||
        !/^[a-f0-9]{64}$/.test(value.deviceIdentityFingerprint))
      throw Error('Installed employee identity is invalid');
    const revision = identityRevision(stat);
    if (identityRevision(fs.fstatSync(fd, { bigint: true })) !== revision ||
        identityRevision(fs.lstatSync(file, { bigint: true })) !== revision)
      throw Error('Installed employee identity changed during read');
    const frozen = Object.freeze(value);
    currentIdentity = { file, revision, value: frozen };
    return frozen;
  } finally { fs.closeSync(fd); }
}

export function assertInstalledEmployeeOwner(
  identity: InstalledEmployeeIdentity, deviceId: string, deviceIdentityFingerprint: string
): void {
  if (identity.deviceId !== deviceId || identity.deviceIdentityFingerprint !== deviceIdentityFingerprint)
    throw Error('Installed employee belongs to a different original device identity');
}

/** Current employee storage has no historical aliases. */
export function employeeStoragePath(profileRoot: string, employeeId: string, ...segments: string[]): string {
  if (!safeId.test(employeeId)) throw Error('Invalid employee storage identity');
  return path.join(profileRoot, 'agents', employeeId, ...segments);
}

export function canonicalStoredEmployeeId(_profileRoot: string, storedEmployeeId: string): string {
  return storedEmployeeId;
}

/** Persist only a new, device-bound assignment after its fresh profile is saved. */
export function writeInstalledEmployeeIdentity(profileRoot: string, deviceId: string, fingerprint: string, employeeId: string = randomUUID()): InstalledEmployeeIdentity {
  if (!uuid.test(employeeId) || !safeId.test(deviceId) || !/^[a-f0-9]{64}$/.test(fingerprint))
    throw Error('Current native device identity required');
  const value: InstalledEmployeeIdentity = {kind:'aglit-installed-employee-identity-v2',version:2,employeeId,deviceId,deviceIdentityFingerprint:fingerprint};
  const file = path.join(profileRoot, INSTALLED_EMPLOYEE_IDENTITY_FILE), temporary = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), {flag:'wx',mode:0o600});
    fs.renameSync(temporary, file);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return Object.freeze(value);
}
