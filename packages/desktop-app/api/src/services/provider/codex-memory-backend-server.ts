import { container } from 'tsyringe';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { beginCodexMemoryHarnessValidation, revokeCodexMemoryHarnessValidation } from './codex-memory-harness';
import { bindGlobalCodexMemorySharing, codexMemoryAccountOrigin } from './codex-global-memory-sharing';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from './user-model-connections';
import { createCodexNativeMemoryBackend } from './codex-federated-memories';
import { createCodexMemoryAccountAuthority } from './codex-memory-account-authority';

type Backend = ReturnType<typeof createCodexNativeMemoryBackend>;
interface Owner { ownerId: string; sessionId?: string | null; accountOrigin: string }
interface Running { profile: string; owner: Owner; backend: Backend; close(): Promise<void> }
interface Selection { profile: string; owner: Owner; promise: Promise<Running> }
let running: Selection | undefined;
let accepting = true;
const lifecycles = new Map<string, { stopped: boolean; retry?: ReturnType<typeof setTimeout> }>();

/** The original product runtime starts IPC independently of native artifact adoption. */
export function startCodexMemoryBackendLifecycle(storage: FileStorageManager): void {
  if (lifecycles.has(storage.userDataPath)) return;
  accepting = true;
  const lifecycle: { stopped: boolean; retry?: ReturnType<typeof setTimeout> } = { stopped: false };
  lifecycles.set(storage.userDataPath, lifecycle);
  const attempt = () => {
    if (lifecycle.stopped) return;
    void ensureCodexNativeMemoryBackend(storage).catch(() => {
      if (lifecycle.stopped) return;
      lifecycle.retry = setTimeout(attempt, 10000);
      lifecycle.retry.unref();
    });
  };
  attempt();
}

/** Shared by native app-server callbacks and the original OS user's patched CLI. */
export async function ensureCodexNativeMemoryBackend(storage: FileStorageManager): Promise<Backend> {
  if (!accepting) throw Error('Native memory runtime is closing');
  await container.resolve(EmployeeManagementService).getInstalledEmployee();
  const owner = { ...await currentModelOwner(storage), accountOrigin: codexMemoryAccountOrigin() };
  if (!accepting) throw Error('Native memory runtime is closing');
  const previous = running;
  if (previous && previous.profile === storage.userDataPath && previous.owner.ownerId === owner.ownerId &&
      previous.owner.sessionId === owner.sessionId && previous.owner.accountOrigin === owner.accountOrigin)
    return (await previous.promise).backend;
  // Publish the selected owner synchronously. Concurrent requests for it share
  // one transition; a newer owner waits for this exact predecessor to close.
  const pending = (async () => {
    if (previous) await previous.promise.then(server => server.close(), () => undefined);
    if (!accepting) throw Error('Native memory runtime is closing');
    return start(storage, owner);
  })();
  const selection = { profile: storage.userDataPath, owner, promise: pending };
  running = selection;
  void pending.catch(() => { if (running === selection) running = undefined; });
  return (await pending).backend;
}
async function start(storage: FileStorageManager, owner: Owner): Promise<Running> {
  const retrieval = createCodexNativeMemoryBackend(createCodexMemoryAccountAuthority(storage));
  const assertBoundOwner = async () => {
    const current = await currentModelOwner(storage);
    if (!accepting || current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId ||
        codexMemoryAccountOrigin() !== owner.accountOrigin) {
      revokeCodexMemoryHarnessValidation(storage.userDataPath);
      throw Error('Native memory invocation account changed');
    }
  };
  const backend: Backend = async (tool, body, signal) => {
    await assertBoundOwner();
    const response = await retrieval(tool, body, signal);
    await assertBoundOwner();
    return response;
  };
  const directory = path.join(os.homedir(), '.aglit-ai');
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.promises.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Original native memory IPC directory required');
  const profile = fs.realpathSync(storage.userDataPath);
  const descriptor = path.join(profile, 'native-memory-backend.json');
  const globalDescriptor = path.join(directory, 'native-memory-backend.json');
  const profileHash = createHash('sha256').update(profile).digest('hex');
  const ownerBinding = createHash('sha256').update(JSON.stringify([owner.accountOrigin, owner.ownerId, owner.sessionId ?? null])).digest('hex');
  const descriptors = new Set<string>();
  const capability = randomBytes(32).toString('hex');
  const endpoint = process.platform === 'win32'
    ? ['', '', '.', 'pipe', 'aglit-native-memories-' + profileHash.slice(0, 16) + '-' + process.pid].join(String.fromCharCode(92))
    : path.join(directory, 'native-memory-backend-' + profileHash.slice(0, 8) + '-' + process.pid + '.sock');
  const readDescriptor = async (file: string) => {
    try {
      const stat = await fs.promises.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096)
        throw Error('Original native memory descriptor required');
      return JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  };
  const writeDescriptor = async (file: string) => {
    const temporary = file + '.' + process.pid + '.' + randomBytes(4).toString('hex') + '.tmp';
    const handle = await fs.promises.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify({ version: 1, endpoint, capability, pid: process.pid, profileHash, ownerBinding })); }
    finally { await handle.close(); }
    await fs.promises.rename(temporary, file);
    descriptors.add(file);
  };
  const connections = new Set<net.Socket>();
  const server = net.createServer(socket => {
    if (connections.size >= 16) { socket.destroy(); return; }
    connections.add(socket);
    socket.setTimeout(4500, () => socket.destroy());
    const abort = new AbortController();
    let input = Buffer.alloc(0);
    let received = false;
    socket.on('close', () => { abort.abort(); connections.delete(socket); });
    socket.on('error', () => { /* Private connection failures do not expose request data. */ });
    socket.on('data', chunk => {
      if (received) { socket.destroy(); return; }
      input = Buffer.concat([input, chunk]);
      if (input.length > 65536) { socket.destroy(); return; }
      const newline = input.indexOf(10);
      if (newline < 0) return;
      received = true;
      socket.pause();
      void (async () => {
        try {
          if (newline !== input.length - 1) throw Error('Invalid native memory request');
          const request = JSON.parse(input.subarray(0, newline).toString('utf8'));
          if (!request || typeof request !== 'object' || Array.isArray(request) ||
              Object.keys(request).some(key => !['version', 'capability', 'operation', 'query'].includes(key)) ||
              request.version !== 1 || typeof request.capability !== 'string' ||
              !/^[a-f0-9]{64}$/.test(request.capability) ||
              !timingSafeEqual(Buffer.from(request.capability, 'hex'), Buffer.from(capability, 'hex')))
            throw Error('Native memory capability denied');
          const assertOwner = async () => {
            const current = await currentModelOwner(storage);
            if (!accepting || current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId ||
                codexMemoryAccountOrigin() !== owner.accountOrigin || abort.signal.aborted) {
              revokeCodexMemoryHarnessValidation(storage.userDataPath);
              throw Error('Native memory account changed');
            }
          };
          await assertOwner();
          if (request.operation === 'validate_artifact') {
            if (!request.query || typeof request.query !== 'object' || Array.isArray(request.query) ||
                Object.keys(request.query).some(key => key !== 'artifact_directory') ||
                typeof request.query.artifact_directory !== 'string' || request.query.artifact_directory.length > 4096)
              throw Error('Invalid native memory validation');
            beginCodexMemoryHarnessValidation(storage.userDataPath, owner.ownerId, owner.sessionId ?? null,
              request.query.artifact_directory);
            await assertOwner();
            socket.end(JSON.stringify({ version: 1, validation_active: true, expires_in_seconds: 600 }));
            return;
          }
          if (request.operation === 'adopt_global_memory') {
            if (!request.query || typeof request.query !== 'object' || Array.isArray(request.query) ||
                Object.keys(request.query).length) throw Error('Invalid native memory adoption');
            await bindGlobalCodexMemorySharing(storage, owner.ownerId, owner.accountOrigin);
            await assertOwner();
            socket.end(JSON.stringify({ version: 1, adopted: true }));
            return;
          }
          const result = await backend(request.operation, { version: 1, query: request.query }, abort.signal);
          const finalOwner = await currentModelOwner(storage);
          if (finalOwner.ownerId !== owner.ownerId || finalOwner.sessionId !== owner.sessionId ||
              codexMemoryAccountOrigin() !== owner.accountOrigin || abort.signal.aborted)
            throw Error('Native memory account changed');
          const response = JSON.stringify(result);
          if (Buffer.byteLength(response) > 512 * 1024) throw Error('Native memory response exceeds its budget');
          socket.end(response);
        } catch {
          if (!socket.destroyed) socket.end(JSON.stringify({ version: 1, error: 'Native memory retrieval unavailable' }));
        }
      })();
    });
  });
  server.maxConnections = 16;
  // A killed, crashed or replaced runtime never reaches close(). Remove this
  // profile's sockets whose process is gone; a live process keeps its own.
  if (process.platform !== 'win32') {
    const stale = new RegExp('^native-memory-backend-' + profileHash.slice(0, 8) + '-(\\d+)\\.sock$');
    for (const name of await fs.promises.readdir(directory).catch(() => [] as string[])) {
      const pid = Number(stale.exec(name)?.[1]);
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) continue;
      try { process.kill(pid, 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH')
          await fs.promises.unlink(path.join(directory, name)).catch(() => undefined);
      }
    }
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ path: endpoint, readableAll: false, writableAll: false }, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    server.on('error', () => { /* Existing queries retain their account checks. */ });
    if (process.platform !== 'win32') await fs.promises.chmod(endpoint, 0o600);
    const previousProfile = await readDescriptor(descriptor);
    if (previousProfile && previousProfile.profileHash !== profileHash)
      throw Error('Original profile-owned native memory descriptor required');
    await writeDescriptor(descriptor);
    if (globalDescriptor !== descriptor) {
      let previous: Record<string, unknown> | null | undefined;
      try { previous = await readDescriptor(globalDescriptor); } catch { previous = undefined; }
      let live = false;
      if (previous && Number.isSafeInteger(previous.pid) && (previous.pid as number) > 0) {
        live = true;
        try { process.kill(previous.pid as number, 0); } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') live = false;
        }
      }
      // Preserve another live profile or an unrelated invalid default. Owned
      // CLI generations select their own original profile descriptor.
      if (previous !== undefined && (!previous || !live || previous.profileHash === profileHash))
        await writeDescriptor(globalDescriptor);
    }
  } catch (error) {
    for (const socket of connections) socket.destroy();
    server.close();
    throw error;
  }
  server.unref();
  return { profile: storage.userDataPath, owner, backend,
    close: async () => {
      revokeCodexMemoryHarnessValidation(storage.userDataPath);
      for (const socket of connections) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const file of descriptors) try {
        const value = await readDescriptor(file);
        if (value?.pid === process.pid && value.capability === capability) await fs.promises.unlink(file);
      } catch { /* Never remove another runtime's descriptor. */ }
    } };
}

/** Called by the original product runtime's normal shutdown. */
export async function closeCodexNativeMemoryBackend(): Promise<void> {
  accepting = false;
  for (const lifecycle of lifecycles.values()) {
    lifecycle.stopped = true;
    if (lifecycle.retry) clearTimeout(lifecycle.retry);
  }
  lifecycles.clear();
  const current = running;
  running = undefined;
  if (current) await current.promise.then(server => server.close(), () => undefined);
}
