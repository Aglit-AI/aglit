import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { dialog, type BrowserWindow } from 'electron';

export const customerControllerNamespaces = Object.freeze([
  'customer-host-computers-v1',
  'development-vm-runtime', 'customer-development-runtime-v1', 'customer-development-activation-v1',
  'customer-local-os-setup-v1', 'customer-native-guest-enrollments',
  'customer-local-native-guest-enrollments-v2', 'customer-local-factory-runtime-v1',
  'customer-mac-factory-clones-v1', 'customer-local-native-restores-v2',
  'customer-local-codex-copy-v1', 'customer-mac-vendor-guests-v1', 'customer-local-vendor-runtime-v1',
]);
// New sandbox-only records are not legacy runtime namespaces. Keep the exact
// legacy-empty audit projection stable for already admitted controller profiles.
export const customerControllerRecordNamespaces = Object.freeze([
  ...customerControllerNamespaces, 'customer-mac-store-guest-v1',
  'customer-local-provider-copy-v1', 'customer-local-provider-oauth-v1',
]);
const databaseName = 'storage-v2.sqlite';
const auditName = 'legacy-empty-admission.json';
const sidecars = [databaseName + '-wal', databaseName + '-shm', databaseName + '-journal'];
const denied = () => Error('Earlier app data is preserved; explicit controller preparation is required');
const exists = (file: string) => {
  try { fs.lstatSync(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw denied(); }
};
const stamp = (s: fs.BigIntStats) => Object.fromEntries(
  ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'nlink'].map(key => [key, String(s[key as keyof fs.BigIntStats])])
);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const legacyJson = (profile: string) => customerControllerNamespaces.map(name => path.join(profile, name + '.json'));
const hasLegacyControllerData = (profile: string) =>
  [databaseName, ...sidecars].some(name => exists(path.join(profile, name))) || legacyJson(profile).some(exists);
export const hasLegacyControllerProfile = (profile: string) =>
  hasLegacyControllerData(profile) || exists(path.join(profile, 'customer-local-native-guests-v2'));

/** Only the fixed namespace PKs are read. No legacy payload, schema or account is imported. */
function holdEmptyLegacy(profile: string, allowControllerGuestRoot = false) {
  if (process.platform !== 'darwin' || !process.getuid?.() || path.resolve(profile) !== profile || fs.realpathSync(profile) !== profile) throw denied();
  const uid = BigInt(process.getuid()), file = path.join(profile, databaseName);
  const parent = fs.openSync(profile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_DIRECTORY);
  let fd: number | undefined;
  try {
    const directory = fs.fstatSync(parent, { bigint: true });
    if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077n)) throw denied();
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const original = fs.fstatSync(fd, { bigint: true });
    if (!original.isFile() || original.uid !== uid || original.nlink !== 1n || (original.mode & 0o022n) || original.size < 1n || original.size > 67108864n) throw denied();
    const verify = () => {
      const currentParent = fs.lstatSync(profile, { bigint: true }), heldParent = fs.fstatSync(parent, { bigint: true });
      if (!currentParent.isDirectory() || currentParent.isSymbolicLink() || currentParent.dev !== directory.dev || currentParent.ino !== directory.ino ||
          currentParent.uid !== uid || currentParent.mode !== directory.mode || heldParent.dev !== directory.dev || heldParent.ino !== directory.ino ||
          fs.realpathSync(profile) !== profile || fs.realpathSync(file) !== file || !same(stamp(original), stamp(fs.lstatSync(file, { bigint: true }))) ||
          !same(stamp(original), stamp(fs.fstatSync(fd!, { bigint: true }))) ||
          sidecars.some(name => exists(path.join(profile, name))) ||
          !allowControllerGuestRoot && exists(path.join(profile, 'customer-local-native-guests-v2')) || legacyJson(profile).some(exists)) throw denied();
    };
    const command = (program: string, args: string[]) => {
      const result = spawnSync(program, args, { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 65536,
        env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/var/empty', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] });
      if (result.error || result.signal || result.status !== 0 || result.stderr) throw denied();
      return result.stdout;
    };
    const noWriters = () => {
      const owners = command('/usr/sbin/lsof', ['-n', '-P', '-t', '--', file]).trim().split(/\r?\n/);
      if (!owners.length || owners.some(pid => pid !== String(process.pid))) throw denied();
    };
    const prove = () => {
      verify(); noWriters();
      const sql = ["PRAGMA query_only=ON; BEGIN; PRAGMA index_info('sqlite_autoindex_storage_entries_1');",
        "PRAGMA index_info('sqlite_autoindex_storage_migrations_1');",
        ...customerControllerNamespaces.flatMap(name => [
          `SELECT EXISTS(SELECT 1 FROM storage_entries INDEXED BY sqlite_autoindex_storage_entries_1 WHERE namespace='${name}' LIMIT 1);`,
          `SELECT EXISTS(SELECT 1 FROM storage_migrations INDEXED BY sqlite_autoindex_storage_migrations_1 WHERE namespace='${name}' LIMIT 1);`,
        ]), ...['storage_entries', 'storage_migrations'].map(table =>
          `SELECT EXISTS(SELECT 1 FROM ${table} INDEXED BY sqlite_autoindex_${table}_1 WHERE namespace>='customer-' AND namespace<'customer.' AND namespace NOT IN (${customerControllerNamespaces.map(name => `'${name}'`).join(',')}) LIMIT 1);`),
        'ROLLBACK;'].join('\n');
      const uri = pathToFileURL(file); uri.search = '?mode=ro&immutable=1';
      const output = command('/usr/bin/sqlite3', ['-safe', '-bail', '-batch', '-noheader', '-list', '-separator', '|', '-readonly', '-nofollow', '-init', '/dev/null', uri.href, sql]).trim().split(/\r?\n/);
      if (output.length !== 5 + customerControllerNamespaces.length * 2 || output.slice(0, 3).join('\n') !== '0|0|namespace\n1|1|key\n0|0|namespace' || output.slice(-2).some(value => value !== '0')) throw denied();
      const proof = customerControllerNamespaces.map((namespace, i) => {
        if (output[3 + i * 2] !== '0' || !['0', '1'].includes(output[4 + i * 2])) throw denied();
        return { namespace, recordsPresent: false, migrated: output[4 + i * 2] === '1' };
      });
      verify(); noWriters(); return proof;
    };
    verify();
    return { database: stamp(original), verify, prove, syncParent() { verify(); fs.fsyncSync(parent); }, close() { fs.closeSync(fd!); fs.closeSync(parent); } };
  } catch (error) { if (fd !== undefined) fs.closeSync(fd); fs.closeSync(parent); throw error; }
}

/** An incomplete preparation never authorizes the constructor's first write. */
export function assertControllerLegacyAdmission(profile: string, root: string): void {
  // After this store was admitted, native custody may create its own Guest
  // directory. It does not turn a fresh controller profile into legacy data.
  if (!hasLegacyControllerData(profile)) return;
  const held = holdEmptyLegacy(profile, true);
  try {
    const target = path.join(root, auditName), fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let value: any;
    try {
      const original = fs.fstatSync(fd, { bigint: true });
      if (!original.isFile() || original.uid !== BigInt(process.getuid!()) || original.nlink !== 1n || (original.mode & 0o777n) !== 0o600n || original.size < 1n || original.size > 16384n) throw denied();
      const bytes = Buffer.alloc(Number(original.size) + 1), n = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (BigInt(n) !== original.size || !same(stamp(original), stamp(fs.fstatSync(fd, { bigint: true }))) || !same(stamp(original), stamp(fs.lstatSync(target, { bigint: true })))) throw denied();
      value = JSON.parse(bytes.subarray(0, n).toString('utf8'));
    } finally { fs.closeSync(fd); }
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'confirmedAt,kind,legacyDatabase,namespaces' ||
        value.kind !== 'aglit-customer-controller-empty-legacy-v1' || !Number.isSafeInteger(value.confirmedAt) || value.confirmedAt < 1 ||
        !same(value.legacyDatabase, held.database) || !same(value.namespaces, held.prove())) throw denied();
  } finally { held.close(); }
}

/** Native owner confirmation selects a separate setup store, preserving every legacy byte. */
export async function prepareCustomerControllerStorage(profile: string, assertRuntime: () => void, parent: BrowserWindow): Promise<void> {
  assertRuntime();
  const root = path.join(profile, 'controller-setup-v1');
  if (exists(root)) { assertControllerLegacyAdmission(profile, root); return; }
  if (process.argv.some(arg => arg.startsWith('--aglit-host-generation-standby'))) throw denied();
  if (!hasLegacyControllerProfile(profile)) return;
  const held = holdEmptyLegacy(profile);
  try {
    if (parent.isDestroyed()) throw denied();
    const proof = held.prove(); assertRuntime();
    // An unparented native dialog remains visible when the startup window is hidden.
    const decision = await dialog.showMessageBox({ type: 'question', title: 'Start Aglit setup?',
      message: 'Keep your earlier app data and start setup?',
      detail: 'Aglit verified that the earlier data has no saved mini computer setup. Your earlier files will stay in place, and Aglit will use a separate private setup area.',
      buttons: ['Cancel', 'Start setup'], defaultId: 0, cancelId: 0, noLink: true });
    if (decision.response !== 1) throw Error('Setup preparation cancelled; earlier app data stays in place');
    assertRuntime(); if (parent.isDestroyed() || exists(root) || !same(proof, held.prove())) throw denied();
    fs.mkdirSync(root, { mode: 0o700 });
    const directory = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_DIRECTORY);
    try {
      const before = fs.fstatSync(directory, { bigint: true });
      if (!before.isDirectory() || before.uid !== BigInt(process.getuid!()) || (before.mode & 0o777n) !== 0o700n || fs.realpathSync(root) !== root) throw denied();
      held.verify();
      const fd = fs.openSync(path.join(root, auditName), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, JSON.stringify({ kind: 'aglit-customer-controller-empty-legacy-v1', confirmedAt: Date.now(), legacyDatabase: held.database, namespaces: proof }) + '\n'); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      held.verify(); assertRuntime();
      const after = fs.lstatSync(root, { bigint: true });
      if (after.dev !== before.dev || after.ino !== before.ino || after.uid !== before.uid || after.mode !== before.mode) throw denied();
      fs.fsyncSync(directory);
      held.syncParent();
    } finally { fs.closeSync(directory); }
    assertControllerLegacyAdmission(profile, root);
  } finally { held.close(); }
}
