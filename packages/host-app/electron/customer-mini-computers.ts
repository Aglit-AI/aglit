import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { customerMiniComputerSchema, parseCustomerMiniComputerRecord } from '../../host-setup-shared/src/contracts/customer-mini-computers';
import { isPrivateCustomerProfile } from '../../desktop-app/electron/customer-host-package';
import { ensureCustomerWindowsPrivateDirectory } from './customer-windows-guest-custody';

const directoryName = 'mini-computers-v1';
const recordName = 'mini-computer.json';
const deletedName = 'employee-deleted-v1';
export function customerMiniComputerDeleted(profile: string): boolean {
  try { fs.lstatSync(path.join(profile, deletedName)); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
export function customerMiniComputerRoot(profile: string): string {
  if (path.basename(path.dirname(profile)) !== directoryName) return profile;
  const root = path.dirname(path.dirname(profile));
  const selected = customerMiniComputers(root, () => {}).read(path.basename(profile));
  if (selected.profile !== profile) throw Error('Original native mini computer profile required');
  return root;
}
export type CustomerMiniComputerProfile = { id?: string; number: number; profile: string };
/** Resolve one selected profile once; every call still rechecks native custody. */
export function customerSelectedMiniComputer(profile: string, assertOwner: () => void): CustomerMiniComputerProfile {
  assertOwner();
  if (path.basename(path.dirname(profile)) === directoryName) {
    const selected = customerMiniComputers(path.dirname(path.dirname(profile)), assertOwner).read(path.basename(profile));
    if (selected.profile !== profile) throw Error('Original native mini computer profile required');
    return selected;
  }
  if (!path.isAbsolute(profile) || !isPrivateCustomerProfile(profile)) throw Error('Original private Host profile required');
  return { number: 1, profile };
}
const stamp = (st: fs.Stats) => [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');

/** The private, native-user-owned root authorizes access. Records route to a
 * separate enrollment; no profile is adopted, copied, reset or deleted here. */
export function customerMiniComputers(root: string, assertOwner: () => void) {
  const container = path.join(root, directoryName);
  const live = () => {
    assertOwner();
    if (!path.isAbsolute(root) || !isPrivateCustomerProfile(root)) throw Error('Original private Host profile required');
  };
  const readRecord = (id: string): CustomerMiniComputerProfile => {
    live();
    if (!new RegExp(customerMiniComputerSchema.idPattern).test(id) || !isPrivateCustomerProfile(container))
      throw Error('Owned mini computer selection required');
    const profile = path.join(container, id);
    if (!isPrivateCustomerProfile(profile)) throw Error('Original private mini computer profile required');
    const file = path.join(profile, recordName);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > 1024 ||
          fs.lstatSync(file).isSymbolicLink() || fs.realpathSync(file) !== file ||
          (process.platform !== 'win32' && (before.uid !== process.getuid!() || (before.mode & 0o077))))
        throw Error('Original native mini computer record required');
      const record = parseCustomerMiniComputerRecord(JSON.parse(fs.readFileSync(fd, 'utf8')));
      if (record.id !== id || stamp(before) !== stamp(fs.fstatSync(fd)) || stamp(before) !== stamp(fs.lstatSync(file)))
        throw Error('Native mini computer record changed');
      live();
      return { id, number: record.number, profile };
    } finally { fs.closeSync(fd); }
  };
  const read = (id: string): CustomerMiniComputerProfile => {
    const profile = readRecord(id);
    if (customerMiniComputerDeleted(profile.profile)) throw Error('Deleted mini computer cannot be opened');
    return profile;
  };
  const list = (): CustomerMiniComputerProfile[] => {
    live();
    if (!fs.existsSync(container)) return customerMiniComputerDeleted(root) ? [] : [{ number: 1, profile: root }];
    if (!isPrivateCustomerProfile(container)) throw Error('Original mini computer collection required');
    // Bound the directory read before accepting records. Unknown entries fail
    // closed rather than becoming profiles or being silently overwritten.
    const entries: string[] = [];
    const directory = fs.opendirSync(container);
    try { for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
      // A deleted profile remains a closed tombstone. Bound all entries while
      // the live collection retains 32 slots.
      if (entries.length >= customerMiniComputerSchema.maximum * 32 || !entry.isDirectory()) throw Error('Mini computer collection needs review');
      entries.push(entry.name);
    } } finally { directory.closeSync(); }
    const profiles = entries.map(readRecord).filter(profile => !customerMiniComputerDeleted(profile.profile)).sort((a, b) => a.number - b.number);
    if (profiles.length >= customerMiniComputerSchema.maximum) throw Error('Mini computer collection needs review');
    if (new Set(profiles.map(p => p.number)).size !== profiles.length) throw Error('Mini computer collection needs review');
    return customerMiniComputerDeleted(root) ? profiles : [{ number: 1, profile: root }, ...profiles];
  };
  let creating = false;
  return { list, read, async create(): Promise<CustomerMiniComputerProfile> {
    if (creating) throw Error('Mini computer creation is already pending');
    creating = true;
    let lock: number | undefined;
    const lockFile = path.join(root, 'mini-computer-creation.lock');
    try {
      live();
      // Serialize across independent native windows too. An interrupted create
      // preserves its lock and partial profile for explicit recovery.
      lock = fs.openSync(lockFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
      const profiles = list();
      const numbers = new Set(profiles.map(profile => profile.number));
      const number = Array.from({ length: customerMiniComputerSchema.maximum - 1 }, (_, index) => index + 2).find(value => !numbers.has(value));
      if (!number) throw Error('Mini computer limit reached');
      if (process.platform === 'win32') await ensureCustomerWindowsPrivateDirectory(container);
      else { fs.mkdirSync(container, { mode: 0o700, recursive: true }); }
      live();
      if (!isPrivateCustomerProfile(container)) throw Error('Original private mini computer collection required');
      const id = randomUUID(), profile = path.join(container, id);
      if (process.platform === 'win32') await ensureCustomerWindowsPrivateDirectory(profile, true);
      else fs.mkdirSync(profile, { mode: 0o700 });
      live();
      if (!isPrivateCustomerProfile(profile)) throw Error('Original private mini computer profile required');
      const fd = fs.openSync(path.join(profile, recordName), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
      try { fs.writeFileSync(fd, JSON.stringify({ kind: customerMiniComputerSchema.record.kind, id, number })); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      return read(id);
    } finally {
      if (lock !== undefined) {
        const held = fs.fstatSync(lock);
        fs.closeSync(lock);
        const named = fs.lstatSync(lockFile);
        if (held.dev === named.dev && held.ino === named.ino && !named.isSymbolicLink()) fs.unlinkSync(lockFile);
      }
      creating = false;
    }
  } };
}
