import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws';
import { getPublicApiBaseUrl } from '../../config/remote-config';

const staging = 'https://staging.aglit.ai';
export const relayPath = '/remote-access/api/peer/transport';
const pending = new Map<string, number>();
const options = { perMessageDeflate: false, maxPayload: 128 * 1024 };
const upgrades = new WebSocketServer({ noServer: true, clientTracking: false, ...options });

export function offerRelay(port: number) {
  try {
    if (new URL(getPublicApiBaseUrl()).origin !== staging) return;
  } catch { return; }
  const ticket = randomBytes(32).toString('hex');
  pending.set(ticket, port);
  const release = () => { pending.delete(ticket); };
  return { ticket, release };
}

// The only destination is the live offer's TLS listener. The outer WebSocket
// never sees an SSH upgrade, viewer session, or a caller-selected address.
function bridge(ws: WebSocket, socket: Socket) {
  const stream = createWebSocketStream(ws);
  const close = () => { socket.destroy(); ws.terminate(); stream.destroy(); };
  stream.once('error', close);
  socket.once('error', close);
  socket.once('close', close);
  ws.once('close', () => socket.destroy());
  stream.pipe(socket).pipe(stream);
}

// Match the listener side of this exact loopback connection. Both carriers
// reach the same TLS listener, so a ticket alone cannot identify the winner.
const relaySockets = new Map<string, Socket>();

export function isRelaySocket(socket: Socket) {
  return relaySockets.has(socket.localPort + '/' + socket.remotePort);
}

export function acceptRelay(request: IncomingMessage, socket: Duplex, head: Buffer) {
  if (!pending.size || request.headers.origin || head.length) return socket.destroy();
  upgrades.handleUpgrade(request, socket, head, ws => {
    const deadline = setTimeout(() => ws.terminate(), 4000);
    ws.on('error', () => ws.terminate());
    ws.once('close', () => clearTimeout(deadline));
    ws.once('message', (bytes, binary) => {
      clearTimeout(deadline);
      const ticket = binary && Buffer.isBuffer(bytes) && bytes.length === 32 ? bytes.toString('hex') : '';
      const port = pending.get(ticket);
      if (!port) return ws.terminate();
      pending.delete(ticket);
      const local = connect(port, '127.0.0.1');
      local.once('connect', () => {
        const key = port + '/' + local.localPort;
        relaySockets.set(key, local);
        local.once('close', () => {
          if (relaySockets.get(key) === local) relaySockets.delete(key);
        });
      });
      bridge(ws, local);
    });
  });
}

export async function dialRelay(origin: URL, device: string, ticket: string, project: boolean, signHeaders: (path: string) => Promise<Record<string,string>>) {
  if (origin.origin !== staging || !/^[a-f0-9]{64}$/.test(ticket)) throw Error('Invalid relay offer');
  const url = new URL(relayPath, staging);
  url.protocol = 'wss:';
  url.searchParams.set('deviceId', device);
  if (project) url.searchParams.set('projectOnly', '1');
  const headers = await signHeaders(url.pathname + url.search);
  const ws = new WebSocket(url, { ...options, headers, followRedirects: false, handshakeTimeout: 8000 });
  const server = createServer();
  const close = () => { if (server.listening) server.close(); ws.terminate(); };
  ws.on('error', close);
  ws.once('close', () => { if (server.listening) server.close(); });
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('error', reject);
      ws.once('close', () => reject(Error('Relay closed')));
      ws.once('open', () => {
        server.once('error', reject);
        server.listen({host:'127.0.0.1', port:0, exclusive:true, backlog:1}, resolve);
      });
    });
    const address = server.address();
    if (ws.readyState !== WebSocket.OPEN || !address || typeof address === 'string') throw Error('Relay unavailable');
    const timer = setTimeout(close, 5000);
    ws.once('close', () => clearTimeout(timer));
    server.maxConnections = 1;
    server.once('connection', socket => {
      clearTimeout(timer);
      server.close();
      if (ws.readyState !== WebSocket.OPEN) return socket.destroy();
      ws.send(Buffer.from(ticket, 'hex'));
      bridge(ws, socket);
    });
    console.info('[SshTunnel] Staging relay carrier opened before signed upgrade');
    return address.port;
  } catch (error) { close(); throw error; }
}
