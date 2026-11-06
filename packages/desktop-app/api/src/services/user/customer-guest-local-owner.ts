import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

import { readCustomerWindowsGuestLocalOwner, type CustomerWindowsGuestLocalOwner } from './customer-windows-guest-local-owner';
import type {customerWindowsPreservedRootEmployeeId} from '../../../../../host-setup-shared/src/contracts/customer-windows-configured-agent';

export interface CustomerMacGuestLocalOwner {
  kind: 'customer-local-guest-owner-v1';
  installationId: string;
  hostBinding: string;
  vmId: string;
  guestUid: number;
  enrollmentRevision: string;
}
export type CustomerGuestLocalOwner = CustomerMacGuestLocalOwner | CustomerWindowsGuestLocalOwner;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Type-join the native contract without introducing a shared runtime dependency
// into the separately transpiled desktop API layout.
const preservedWindowsRootId: typeof customerWindowsPreservedRootEmployeeId = 'root-agent';

/** Private native enrollment, never a request field, claimed email or backend role. */
export function readCustomerGuestLocalOwner(expectedProfile?: string): Readonly<CustomerGuestLocalOwner> | null {
  if (process.env.AGLIT_LOCAL_GUEST !== '1') return null;
  if (process.platform === 'win32') return readCustomerWindowsGuestLocalOwner(expectedProfile);
  if (process.platform !== 'darwin') return null;
  const parent = path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest');
  const root = path.join(parent, 'profile');
  if (expectedProfile !== undefined && fs.realpathSync(expectedProfile) !== root)
    throw new Error('Canonical native guest profile required');
  const file = path.join(root, 'native-local-owner.json');
  try { fs.lstatSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const uid = process.getuid?.();
  if (!uid || !/^VirtualMac[0-9,]+$/.test(execFileSync('/usr/sbin/sysctl', ['-n', 'hw.model'],
    { encoding: 'utf8', timeout: 5000, maxBuffer: 256 }).trim())) throw new Error('Enrolled local VM required');
  for (const directory of [parent, root]) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || (stat.mode & 0o077) ||
        fs.realpathSync(directory) !== directory) throw new Error('Private native guest ownership unavailable');
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 ||
        stat.size < 1 || stat.size > 4096) throw new Error('Private native guest ownership unavailable');
    const owner = JSON.parse(fs.readFileSync(fd, 'utf8')) as CustomerMacGuestLocalOwner;
    if (!owner || typeof owner !== 'object' || Array.isArray(owner) ||
        Object.keys(owner).sort().join(',') !== 'enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId' ||
        owner.kind !== 'customer-local-guest-owner-v1' || owner.guestUid !== uid ||
        typeof owner.installationId !== 'string' || !uuid.test(owner.installationId) ||
        typeof owner.enrollmentRevision !== 'string' || !uuid.test(owner.enrollmentRevision) ||
        typeof owner.vmId !== 'string' || !/^aglit-[0-9a-f-]{36}$/.test(owner.vmId) ||
        typeof owner.hostBinding !== 'string' || !/^customer-mac:[a-f0-9]{64}$/.test(owner.hostBinding))
      throw new Error('Invalid native guest ownership');
    return Object.freeze({ ...owner });
  } finally { fs.closeSync(fd); }
}

/** Exact locally configured agent receipt; native scope never grants a backend role. */
export type CustomerGuestLocalConfigurationReceipt = {
  version: 1; installationId: string; hostBinding: string; vmId: string; employeeId: string;
} & ({ kind: 'local-os'; guestUid: number } | { kind: 'local-windows-os'; guestSid: string; guestHardwareId: string });

export function customerGuestLocalConfigurationReceipt(owner: Readonly<CustomerGuestLocalOwner>, employeeId: string): CustomerGuestLocalConfigurationReceipt {
  const common = { version: 1 as const, installationId: owner.installationId, hostBinding: owner.hostBinding, vmId: owner.vmId, employeeId };
  return owner.kind === 'customer-local-guest-owner-v1'
    ? { ...common, kind: 'local-os', guestUid: owner.guestUid }
    : { ...common, kind: 'local-windows-os', guestSid: owner.guestSid, guestHardwareId: owner.guestHardwareId };
}

export function matchesCustomerGuestLocalConfigurationReceipt(value: unknown, owner: Readonly<CustomerGuestLocalOwner>): value is CustomerGuestLocalConfigurationReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as Record<string, unknown>;
  if (typeof receipt.employeeId !== 'string' || !(uuid.test(receipt.employeeId) ||
      owner.kind === 'customer-windows-local-guest-owner-v1' && receipt.employeeId === preservedWindowsRootId)) return false;
  const expected = customerGuestLocalConfigurationReceipt(owner, receipt.employeeId);
  return Object.keys(receipt).sort().join(',') === Object.keys(expected).sort().join(',') &&
    Object.entries(expected).every(([key, field]) => receipt[key] === field);
}
