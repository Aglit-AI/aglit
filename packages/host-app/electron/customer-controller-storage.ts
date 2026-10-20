import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';

export type CustomerControllerStorage = Pick<FileStorageManager, 'get' | 'put'>;
const namespaces = new Set(['customer-local-os-setup-v1', 'customer-native-guest-enrollments',
  'customer-local-native-guest-enrollments-v2', 'customer-local-factory-runtime-v1', 'customer-mac-factory-clones-v1', 'customer-local-native-restores-v2',
  'customer-local-codex-copy-v1', 'customer-mac-vendor-guests-v1', 'customer-local-vendor-runtime-v1']);
const maximum = 1024 * 1024;
const stamp = (st: fs.Stats) => [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs, st.mode, st.uid, st.nlink].join(':');

/** Setup records only; credentials remain in the separate OS-sealed account vault.
 * The controller holds Electron's native single-instance lock before construction. */
export function createCustomerControllerStorage(profile: string, assertRuntime: () => void): CustomerControllerStorage {
  const root = path.join(profile, 'controller-setup-v1');
  assertRuntime();
  if (!fs.existsSync(root) && ['storage-v2.sqlite', 'storage-v2.sqlite-wal', 'customer-local-native-guests-v2'].some(name => fs.existsSync(path.join(profile, name))))
    throw new Error('Existing full-runtime setup is preserved; explicit controller migration is required');
  try { fs.mkdirSync(root, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const original = fs.lstatSync(root);
  const live = () => {
    assertRuntime();
    const st = fs.lstatSync(root);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() || (st.mode & 0o077) ||
        st.dev !== original.dev || st.ino !== original.ino || fs.realpathSync(root) !== root)
      throw new Error('Original private controller storage required');
  };
  live();
  const file = (namespace: string, key: string) => {
    live();
    if (!namespaces.has(namespace) || typeof key !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(key) ||
        ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Setup record unavailable');
    return path.join(root, namespace + '.json');
  };
  const read = (target: string): { records: Record<string, unknown>; prior?: string } => {
    let fd: number;
    try { fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { records: Object.create(null) }; throw error; }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 || (st.mode & 0o777) !== 0o600 || st.size < 1 || st.size > maximum)
        throw new Error('Original private setup record required');
      const value = JSON.parse(fs.readFileSync(fd, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k =>
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(k) || ['__proto__', 'constructor', 'prototype'].includes(k)) ||
          stamp(fs.fstatSync(fd)) !== stamp(st) || stamp(fs.lstatSync(target)) !== stamp(st))
        throw new Error('Setup record changed');
      live(); return { records: value, prior: stamp(st) };
    } finally { fs.closeSync(fd); }
  };
  // Synchronous held read/write has no interleaving await. No legacy runtime DB is imported.
  return {
    async get<T>(namespace: string, key: string): Promise<T | null> {
      const value = read(file(namespace, key)).records;
      return Object.hasOwn(value, key) ? value[key] as T : null;
    },
    async put<T>(namespace: string, key: string, value: T): Promise<void> {
      const target = file(namespace, key), previous = read(target);
      const bytes = Buffer.from(JSON.stringify({ ...previous.records, [key]: value }));
      if (!bytes.length || bytes.length > maximum) throw new Error('Setup record budget exceeded');
      const temporary = target + '.' + randomUUID();
      const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      const owned = fs.fstatSync(fd);
      try {
        fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); live();
        if (previous.prior ? stamp(fs.lstatSync(target)) !== previous.prior : fs.existsSync(target)) throw new Error('Setup record changed');
        fs.renameSync(temporary, target);
      } finally {
        bytes.fill(0); fs.closeSync(fd);
        try { const st = fs.lstatSync(temporary); if (st.dev === owned.dev && st.ino === owned.ino) fs.unlinkSync(temporary); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    },
  };
}
