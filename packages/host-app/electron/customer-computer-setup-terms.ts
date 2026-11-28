import fs from 'node:fs';
import path from 'node:path';
import { computerSetupTerms, parseComputerSetupInput, type ComputerSetupPlatform } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { isPrivateCustomerProfile } from '../../desktop-app/electron/customer-host-package';

/** The sender/frame check runs before this main-only acceptance receipt. Each
 * mini computer retains its own receipt; creating another never borrows it. */
export function recordComputerSetupTerms(profile: string, input: unknown, os: ComputerSetupPlatform, assertOwner: () => void) {
  const accepted = parseComputerSetupInput(input, os);
  assertOwner();
  if (!isPrivateCustomerProfile(profile)) throw Error('Original private setup profile required');
  const file = path.join(profile, 'setup-license-' + computerSetupTerms[os].version + '.json');
  try {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ kind: 'aglit-computer-setup-license-v1', os, termsVersion: accepted.termsVersion, acceptedAt: new Date().toISOString() })); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const receipt = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
    const st = fs.fstatSync(receipt);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size < 1 || st.size > 1024 || fs.realpathSync(file) !== file ||
        (process.platform !== 'win32' && (st.uid !== process.getuid!() || (st.mode & 0o077)))) throw Error('Original setup license receipt required');
    const prior = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    const stamp = (value: fs.Stats) => [value.dev, value.ino, value.size, value.mtimeMs, value.ctimeMs].join(':');
    if (stamp(st) !== stamp(fs.fstatSync(receipt)) || stamp(st) !== stamp(fs.lstatSync(file)))
      throw Error('Original setup license receipt required');
    if (Object.keys(prior).sort().join(',') !== 'acceptedAt,kind,os,termsVersion' || prior.kind !== 'aglit-computer-setup-license-v1' ||
        prior.os !== os || prior.termsVersion !== accepted.termsVersion || typeof prior.acceptedAt !== 'string' || !Number.isFinite(Date.parse(prior.acceptedAt)))
      throw Error('Original setup license receipt required');
    } finally { fs.closeSync(receipt); }
  }
  assertOwner();
  return accepted;
}
