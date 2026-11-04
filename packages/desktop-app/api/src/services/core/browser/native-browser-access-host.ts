import { generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export type NativeBrowserAccessRequest = {
  executorId: string; sessionId: string; turnId: string; nonce: string;
};

/** Private vendor access transport. Admission belongs to the live registry invocation. */
export async function startNativeBrowserAccessHost(options: {
  executorId: string;
  assertAdmitted(request: NativeBrowserAccessRequest): Promise<void>;
}): Promise<{ env: Record<string, string>; close(): void }> {
  if (process.platform !== 'darwin') throw new Error('Original macOS browser access host required');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-browser-access-'));
  fs.chmodSync(directory, 0o700);
  const pipe = path.join(directory, 'access.sock');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const sockets = new Set<net.Socket>();
  const nonces = new Set<string>();
  let closed = false;
  const server = net.createServer(socket => {
    if (closed || sockets.size >= 16) { socket.destroy(); return; }
    sockets.add(socket);
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    let received = false;
    socket.on('data', bytes => {
      if (received || buffer.length + bytes.length > 8192) { socket.destroy(); return; }
      buffer = Buffer.concat([buffer, bytes]);
      if (buffer.length < 4) return;
      const length = os.endianness() === 'LE' ? buffer.readUInt32LE(0) : buffer.readUInt32BE(0);
      if (length < 1 || length > 4096 || buffer.length > length + 4) { socket.destroy(); return; }
      if (buffer.length !== length + 4) return;
      received = true;
      void (async () => {
        const message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(4)));
        const request = message?.params;
        if (message?.jsonrpc !== '2.0' || message.method !== 'browser/access' ||
            !['string', 'number'].includes(typeof message.id) ||
            Object.keys(message).sort().join(',') !== 'id,jsonrpc,method,params' ||
            !request || typeof request !== 'object' || Array.isArray(request) ||
            Object.keys(request).sort().join(',') !== 'executorId,nonce,sessionId,turnId' ||
            !['executorId', 'sessionId', 'turnId'].every(key =>
              typeof request[key] === 'string' && request[key].length > 0 && request[key].length <= 200) ||
            typeof request.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(request.nonce)) {
          socket.destroy(); return;
        }
        let allowed = false;
        if (!closed && request.executorId === options.executorId &&
            !nonces.has(request.nonce) && nonces.size < 4096) {
          nonces.add(request.nonce);
          try { await options.assertAdmitted(request); allowed = !closed && !socket.destroyed; }
          catch { /* Admission failures are signed denials, never transport fallbacks. */ }
        }
        const payload = JSON.stringify({ domain: 'codex.browserAccess.v1', request, allowed });
        const response = Buffer.from(JSON.stringify({ id: message.id, jsonrpc: '2.0', result: {
          payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64'),
        } }));
        const frame = Buffer.alloc(4 + response.length);
        if (os.endianness() === 'LE') frame.writeUInt32LE(response.length, 0);
        else frame.writeUInt32BE(response.length, 0);
        response.copy(frame, 4);
        if (!closed && !socket.destroyed) socket.end(frame);
      })().catch(() => socket.destroy());
    });
  });
  const close = () => {
    if (closed) return;
    closed = true;
    for (const socket of sockets) socket.destroy();
    sockets.clear(); nonces.clear(); server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  };
  server.on('error', () => close());
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(pipe, () => { server.off('error', reject); resolve(); });
    });
    fs.chmodSync(pipe, 0o600);
  } catch (error) { close(); throw error; }
  return { env: {
    BROWSER_USE_ACCESS_EXECUTOR_ID: options.executorId,
    BROWSER_USE_ACCESS_PIPE_PATH: pipe,
    BROWSER_USE_ACCESS_VERIFYING_IDENTITY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  }, close };
}
