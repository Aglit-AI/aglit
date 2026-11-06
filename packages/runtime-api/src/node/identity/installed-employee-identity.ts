import fs from 'node:fs';
import path from 'node:path';

export type InstalledEmployeeIdentity = Readonly<{
  kind: 'aglit-installed-employee-identity-v1';
  version: 1;
  employeeId: string;
  deviceId: string;
  deviceIdentityFingerprint: string;
  storageEmployeeId: string;
}>;
export const INSTALLED_EMPLOYEE_IDENTITY_FILE = 'installed-employee-identity.json';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const safeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/** Private native-owner storage provenance. Never accept a caller-supplied alias map. */
export function readInstalledEmployeeIdentity(profileRoot: string): InstalledEmployeeIdentity | null {
  const file = path.join(profileRoot, INSTALLED_EMPLOYEE_IDENTITY_FILE);
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192 ||
        process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
      throw Error('Original private employee identity required');
    const value = JSON.parse(fs.readFileSync(fd, 'utf8')) as InstalledEmployeeIdentity;
    if (Object.keys(value).sort().join(',') !== 'deviceId,deviceIdentityFingerprint,employeeId,kind,storageEmployeeId,version' ||
        value.kind !== 'aglit-installed-employee-identity-v1' || value.version !== 1 ||
        !uuid.test(value.employeeId) || !safeId.test(value.deviceId) ||
        !/^[a-f0-9]{64}$/.test(value.deviceIdentityFingerprint) ||
        !['root-agent', value.employeeId].includes(value.storageEmployeeId))
      throw Error('Installed employee identity is invalid');
    // Legacy storage is usable only after the offline owner migration completed.
    if (value.storageEmployeeId === 'root-agent') {
      const journalFd = fs.openSync(path.join(profileRoot, 'installed-employee-identity-migration.json'),
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const journalStat = fs.fstatSync(journalFd);
        if (!journalStat.isFile() || journalStat.nlink !== 1 || journalStat.size > 8192 ||
            process.platform !== 'win32' && (journalStat.uid !== process.getuid?.() || (journalStat.mode & 0o077) !== 0))
          throw Error('Original private employee migration receipt required');
        const journal = JSON.parse(fs.readFileSync(journalFd, 'utf8'));
        if (journal.version !== 1 || journal.state !== 'complete' ||
            journal.employeeId !== value.employeeId || journal.deviceId !== value.deviceId ||
            journal.deviceIdentityFingerprint !== value.deviceIdentityFingerprint)
          throw Error('Installed employee migration is incomplete');
      } finally { fs.closeSync(journalFd); }
    }
    return Object.freeze(value);
  } finally { fs.closeSync(fd); }
}

export function assertInstalledEmployeeOwner(
  identity: InstalledEmployeeIdentity, deviceId: string, deviceIdentityFingerprint: string
): void {
  if (identity.deviceId !== deviceId || identity.deviceIdentityFingerprint !== deviceIdentityFingerprint)
    throw Error('Installed employee belongs to a different original device identity');
}

/** Physical storage only. Logical ownership and request authorization retain the UUID. */
export function employeeStoragePath(profileRoot: string, employeeId: string, ...segments: string[]): string {
  if (!safeId.test(employeeId)) throw Error('Invalid employee storage identity');
  const binding = readInstalledEmployeeIdentity(profileRoot);
  const storageId = binding?.employeeId === employeeId ? binding.storageEmployeeId : employeeId;
  return path.join(profileRoot, 'agents', storageId, ...segments);
}

/** Read-side normalization of a persisted legacy owner, never an external request alias. */
export function canonicalStoredEmployeeId(profileRoot: string, storedEmployeeId: string): string {
  const binding = readInstalledEmployeeIdentity(profileRoot);
  return binding?.storageEmployeeId === storedEmployeeId ? binding.employeeId : storedEmployeeId;
}
