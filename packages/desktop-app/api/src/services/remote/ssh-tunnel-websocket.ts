import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { observePeerStream } from './peer-stream-status';
import { isRelaySocket } from './peer-stream-relay';
import { privateStreamFrames } from './private-stream-frames';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteSessionService } from './remote-session-service';
import { sshTunnels } from './ssh-tunnel-service';

export const SSH_STREAM_PATH = '/remote-access/api/ssh/stream';
type Sessions = Pick<RemoteSessionService, 'validateSessionTokenByToken' | 'verifyUrlSignature'>;
type Claim = ReturnType<ReturnType<typeof sshTunnels>['claimStream']>;

/** No trust in forwarded emails, routing IDs or roles. A valid endpoint token,
 * one-use signed URL and a prepared owner/session-bound socket are all required. */
export async function authorizeSshUpgrade(request: IncomingMessage, deps: {
  sessions: Sessions;
  claim(email: string, token: string, sessionId: string, tunnelId: string, projectOnly: boolean): Claim;
}) {
  const url = new URL(request.url ?? '', 'http://127.0.0.1');
  const token = request.headers['x-aglit-remote-session'];
  const id = url.searchParams.get('tunnel_id'), nonce = url.searchParams.get('_nonce'), timestamp = url.searchParams.get('_ts'), signature = url.searchParams.get('_sig');
  if (request.method !== 'GET' || url.pathname !== SSH_STREAM_PATH || (request.url?.length ?? 0) > 4096 ||
      typeof token !== 'string' || !token || token.length > 4096 || !/^[a-f0-9-]{36}$/.test(id ?? '') ||
      !nonce || !timestamp || !signature || url.searchParams.get('_v') !== '2' ||
      url.searchParams.has('projectOnly') && url.searchParams.get('projectOnly') !== '1' ||
      [...url.searchParams.keys()].some(key => !['deviceId', 'tunnel_id', '_v', '_nonce', '_ts', '_sig', 'projectOnly'].includes(key)) ||
      [...new Set(url.searchParams.keys())].some(key => url.searchParams.getAll(key).length !== 1)) throw Error('Signed SSH viewer request required');
  const { session } = await deps.sessions.validateSessionTokenByToken({ sessionToken: token });
  if (!session) throw Error('SSH viewer session required');
  const proof = await deps.sessions.verifyUrlSignature(session.sessionId, request.url!, nonce, timestamp, signature,
    { version: '2', method: 'GET', path: request.url!, timestamp, sessionToken: token });
  if (!proof.valid) throw Error('SSH stream signature rejected');
  return deps.claim(session.userEmail, token, session.sessionId, id!, url.searchParams.get('projectOnly') === '1');
}

export async function handlePrivateSshUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
  let claim: Awaited<Claim> | undefined;
  try {
    const storage = container.resolve(FileStorageManager), service = sshTunnels(storage);
    claim = await authorizeSshUpgrade(request, {
      sessions: container.resolve(RemoteSessionService), claim: (...args) => service.claimStream(...args),
    });
    const owned = claim;
    if (socket.destroyed) { await owned.close(); return; }
    const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: 65536, perMessageDeflate: false });
    let upgraded = false;
    try {
      server.handleUpgrade(request, socket, head, ws => {
        upgraded = true;
        observePeerStream(ws, isRelaySocket(request.socket) ? 'relay' : 'direct');
        let stopped = false;
        const stop = (cause: NonNullable<Parameters<typeof owned.close>[0]>) => {
          if (stopped) return; stopped = true;
          ws.terminate(); owned.socket.destroy();
          void owned.close(cause).catch(() => console.error('[SshTunnel] native cleanup failed'));
          server.close();
        };
        ws.on('error', () => stop('relay-error')); ws.on('close', () => stop('relay-close')); ws.on('ping', owned.touch);
        ws.on('message', (_data, binary) => { if (!binary) stop('invalid-frame'); else owned.touch(); });
        const stream = createWebSocketStream(ws, { highWaterMark: 16384 });
        stream.on('error', () => stop('stream-error')); stream.on('close', () => stop('stream-close'));
        owned.socket.on('error', () => stop('source-socket-error')); owned.socket.on('close', () => stop('source-socket-close'));
        owned.socket.on('data', owned.touch);
        const frames = privateStreamFrames();
        frames.pipe(stream);
        if (owned.initialData.length) frames.write(owned.initialData);
        // ws and Node streams provide framing and backpressure; payloads remain
        // ordinary SSH bytes. Never interpret commands or implement SSH crypto.
        owned.socket.pipe(frames);
        stream.pipe(owned.socket);
      });
    } finally { if (!upgraded) { server.close(); await owned.close(); } }
  } catch {
    await claim?.close().catch(() => undefined);
    if (!socket.destroyed) socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }
}
