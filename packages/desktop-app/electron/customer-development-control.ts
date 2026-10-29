import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { createHash } from 'node:crypto';

type SourceAdmission = Readonly<{
  kind: 'aglit-signed-customer-development-v1';
  sourceSessionId: string;
  vmId: string;
  guestUid: number;
  workspace: string;
  sessionDirectory: string;
  generationSha256: string;
  entryPath: string;
  assertCurrent(): void;
}>;

// Only the physically signed development entry creates this non-writable
// process-local selection. Environment variables cannot create one.
export function admittedCustomerDevelopmentSource(): SourceAdmission | undefined {
  const value = (process as any)[Symbol.for('aglit.signed-customer-development-v1')] as SourceAdmission | undefined;
  if (!value) return;
  if (!Object.isFrozen(value) || value.kind !== 'aglit-signed-customer-development-v1' ||
      value.guestUid !== process.getuid?.() || typeof value.assertCurrent !== 'function') {
    throw Error('The original signed development entry is required');
  }
  value.assertCurrent();
  return value;
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const lowDiskMessage = 'Free at least 512 MiB in your mini computer before reloading Desktop. The current runtime was preserved.';
const diskCheckMessage = 'Mini computer disk space could not be checked. The current runtime was preserved.';
// Source handoff reuses native resources, but the candidate still creates a
// profile and writes runtime state. Admit that work before touching its owner.
function assertReloadCapacity(): void {
  try {
    const profile = path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest/profile');
    const before = fs.lstatSync(profile);
    if (!before.isDirectory() || before.isSymbolicLink() || before.uid !== process.getuid?.() ||
        (before.mode & 0o077) || fs.realpathSync(profile) !== profile) throw Error();
    const capacity = fs.statfsSync(profile, { bigint: true });
    const after = fs.lstatSync(profile);
    if (before.dev !== after.dev || before.ino !== after.ino || before.uid !== after.uid || before.mode !== after.mode ||
        capacity.bsize <= 0n || capacity.bavail < 0n) throw Error();
    if (capacity.bavail * capacity.bsize < 512n * 1024n ** 2n) throw Error(lowDiskMessage);
  } catch (error) {
    if (error instanceof Error && error.message === lowDiskMessage) throw error;
    throw Error(diskCheckMessage);
  }
}

const closed = (value: any, keys: string[]) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys.sort().join(',');

function privateBytes(file: string, maximum = 8192): Buffer {
  if (fs.realpathSync(file) !== file) throw Error('A canonical development record is required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.uid !== process.getuid?.() || before.nlink !== 1 || (before.mode & 0o077) || before.size < 1 || before.size > maximum) {
      throw Error('A private development record is required');
    }
    const bytes = fs.readFileSync(fd);
    const stamp = (s: fs.Stats) => [s.dev, s.ino, s.uid, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');
    if (stamp(before) !== stamp(fs.fstatSync(fd)) || stamp(before) !== stamp(fs.lstatSync(file))) throw Error('The development record changed');
    return bytes;
  } finally { fs.closeSync(fd); }
}

function assertCandidate(admission: SourceAdmission, generation: string): string {
  admission.assertCurrent();
  const root = path.join(admission.workspace, 'packages/desktop-app/dist-dev-electron/host-builds', generation);
  const receipt = JSON.parse(privateBytes(path.join(root, 'admission.json')).toString('utf8'));
  const session = JSON.parse(privateBytes(path.join(admission.sessionDirectory, 'session.json')).toString('utf8'));
  const fields = ['sourceSessionId', 'installationId', 'hostBinding', 'vmId', 'enrollmentRevision', 'guestUid'];
  if (!closed(receipt, ['kind', ...fields, 'generationSha256', 'sourceCommit', 'sourceSha256']) ||
      receipt.kind !== 'aglit-desktop-source-admission-v1' || receipt.generationSha256 !== generation ||
      fields.some(key => receipt[key] !== session[key])) throw Error('The original development candidate is required');
  const bytes = privateBytes(path.join(root, 'generation.json'), 2 * 1024 ** 2);
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (createHash('sha256').update(bytes).digest('hex') !== generation ||
      !closed(manifest, ['kind', 'sourceCommit', 'sourceSha256', 'files']) ||
      manifest.kind !== 'aglit-desktop-source-generation-manifest-v1' || manifest.sourceCommit !== receipt.sourceCommit ||
      manifest.sourceSha256 !== receipt.sourceSha256) throw Error('The admitted development manifest is required');
  return path.join(root, 'desktop-app/electron/main.js');
}

export async function startCustomerDevelopmentControl(admission: SourceAdmission, replace: (entry: string) => Promise<void>) {
  admission.assertCurrent();
  // macOS Unix socket addresses are short; the private session descriptor has
  // the long owner-bound path, while this deterministic socket stays under 104B.
  const identity = createHash('sha256').update(admission.vmId + '\0' + admission.sourceSessionId).digest('hex').slice(0, 24);
  const directory = '/private/tmp/aglit-desktop-' + admission.guestUid + '-' + identity;
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const owned = fs.lstatSync(directory);
  // A supervisor crash can leave its empty owner-bound directory behind.
  // Nonempty directories, including any existing socket, retain their owner.
  if (!owned.isDirectory() || owned.isSymbolicLink() || owned.uid !== admission.guestUid ||
      (owned.mode & 0o777) !== 0o700 || fs.realpathSync(directory) !== directory || fs.readdirSync(directory).length) {
    throw Error('An empty original development control directory is required');
  }
  const socketPath = path.join(directory, 'control.sock');
  let selected = admission.generationSha256;
  let pending = false;
  let replacement: Promise<void> | undefined;
  let closing = false;
  const connections = new Set<net.Socket>();
  const assertCurrent = () => {
    admission.assertCurrent();
    const current = fs.lstatSync(directory);
    if (closing || !current.isDirectory() || current.isSymbolicLink() || current.dev !== owned.dev || current.ino !== owned.ino ||
        current.uid !== admission.guestUid || current.mode !== owned.mode || (current.mode & 0o077) || fs.realpathSync(directory) !== directory) {
      throw Error('The original development control owner changed');
    }
  };
  const server = net.createServer(socket => {
    if (closing || connections.size >= 4) { socket.destroy(); return; }
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(150_000, () => socket.destroy());
    let input = Buffer.alloc(0);
    let received = false;
    socket.on('data', chunk => {
      if (received || input.length + chunk.length > 2048) { socket.destroy(); return; }
      input = Buffer.concat([input, chunk]);
      if (!input.includes(10)) return;
      received = true;
      void (async () => {
        const end = input.indexOf(10);
        if (end !== input.length - 1) throw Error('One closed development request is required');
        assertCurrent();
        const request = JSON.parse(input.subarray(0, end).toString('utf8'));
        if (!uuid.test(request.id) || request.kind !== 'aglit-development-generation-control-v1' ||
            !['status', 'replace'].includes(request.action) ||
            !closed(request, request.action === 'replace' ? ['kind', 'id', 'action', 'generationSha256'] : ['kind', 'id', 'action']) ||
            request.action === 'replace' && !hash.test(request.generationSha256)) throw Error('A closed development request is required');
        let error: string | undefined;
        if (request.action === 'replace') {
          if (pending) error = 'A development reload is already running';
          else {
            pending = true;
            try {
              const entry = assertCandidate(admission, request.generationSha256);
              assertCurrent();
              assertReloadCapacity();
              assertCurrent();
              replacement = replace(entry);
              await replacement;
              assertCurrent();
              selected = request.generationSha256;
            } catch (cause) {
              error = cause instanceof Error && [lowDiskMessage, diskCheckMessage].includes(cause.message)
                ? cause.message : 'The updated development runtime did not become ready';
            } finally { pending = false; replacement = undefined; }
          }
        }
        assertCurrent();
        socket.end(JSON.stringify({ kind: 'aglit-development-generation-result-v1', id: request.id,
          state: error ? 'failed' : 'ready', generationSha256: selected, ...(error ? { error } : {}) }) + '\n');
      })().catch(() => socket.destroy());
    });
  });
  try {
    assertCurrent();
    if (fs.readdirSync(directory).length) throw Error('Existing development control files were preserved');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => { server.removeListener('error', reject); resolve(); });
    });
    fs.chmodSync(socketPath, 0o600);
    assertCurrent();
  } catch (error) {
    server.close();
    // Node closes only its own socket. Retire the directory only while its
    // admitted identity is unchanged and it is empty; never unlink a socket.
    try { assertCurrent(); fs.rmdirSync(directory); } catch {}
    throw error;
  }
  server.on('error', () => { for (const socket of connections) socket.destroy(); });
  return {
    async close() {
      if (closing) return;
      assertCurrent(); closing = true;
      for (const socket of connections) socket.destroy();
      await replacement?.catch(() => {});
      await new Promise<void>(resolve => server.close(() => resolve()));
      const current = fs.lstatSync(directory);
      if (current.dev !== owned.dev || current.ino !== owned.ino || current.uid !== owned.uid || current.mode !== owned.mode) throw Error('The development control directory changed');
      fs.rmdirSync(directory);
    },
  };
}
