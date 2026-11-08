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
interface Owner { ownerId: string; sessionId?: string | null }
interface Running { profile: string; owner: Owner; backend: Backend; close(): Promise<void> }
let running: Promise<Running> | undefined;

/** Shared by native app-server callbacks and the original OS user's patched CLI. */
export async function ensureCodexNativeMemoryBackend(storage: FileStorageManager): Promise<Backend> {
  const owner = await currentModelOwner(storage);
  if (running) {
    const current = await running;
    if (current.profile === storage.userDataPath && current.owner.ownerId === owner.ownerId &&
        current.owner.sessionId === owner.sessionId) return current.backend;
    await current.close();
    running = undefined;
  }
  running = start(storage, owner).catch(error => { running = undefined; throw error; });
  return (await running).backend;
}
async function start(storage: FileStorageManager, owner: Owner): Promise<Running> {
  const backend = createCodexNativeMemoryBackend(createCodexMemoryAccountAuthority(storage));
  const directory = path.join(os.homedir(), '.aglit-ai');
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.promises.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Original native memory IPC directory required');
  const descriptor = path.join(directory, 'native-memory-backend.json');
  if (fs.existsSync(descriptor)) {
    const existing = await fs.promises.lstat(descriptor);
    if (!existing.isFile() || existing.isSymbolicLink() || existing.size > 4096)
      throw Error('Original native memory descriptor required');
    const previous = JSON.parse(await fs.promises.readFile(descriptor, 'utf8'));
    if (Number.isSafeInteger(previous.pid) && previous.pid > 0 && previous.pid !== process.pid) {
      let live = true;
      try { process.kill(previous.pid, 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') live = false;
      }
      if (live) throw Error('An existing Aglit native memory backend owns this OS profile');
    }
  }
  const capability = randomBytes(32).toString('hex');
  const identity = createHash('sha256').update(directory).digest('hex').slice(0, 20);
  const endpoint = process.platform === 'win32'
    ? ['', '', '.', 'pipe', 'aglit-native-memories-' + identity + '-' + process.pid].join(String.fromCharCode(92))
    : path.join(directory, 'native-memory-backend-' + process.pid + '.sock');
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
          const current = await currentModelOwner(storage);
          if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId)
            throw Error('Native memory account changed');
          const result = await backend(request.operation, { version: 1, query: request.query }, abort.signal);
          const finalOwner = await currentModelOwner(storage);
          if (finalOwner.ownerId !== owner.ownerId || finalOwner.sessionId !== owner.sessionId || abort.signal.aborted)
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
    const temporary = descriptor + '.' + process.pid + '.tmp';
    const handle = await fs.promises.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify({ version: 1, endpoint, capability, pid: process.pid })); }
    finally { await handle.close(); }
    await fs.promises.rename(temporary, descriptor);
  } catch (error) {
    for (const socket of connections) socket.destroy();
    server.close();
    throw error;
  }
  server.unref();
  return { profile: storage.userDataPath, owner, backend,
    close: async () => {
      for (const socket of connections) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      try {
        const value = JSON.parse(await fs.promises.readFile(descriptor, 'utf8'));
        if (value.pid === process.pid && value.capability === capability) await fs.promises.unlink(descriptor);
      } catch { /* Never remove another runtime's descriptor. */ }
    } };
}
