import { peerTls } from './peer-stream-client';
import WebSocket, { createWebSocketStream } from 'ws';

export type PrivateStreamRequest = { url: string; certificate?: string; headers: Record<string, string> };

export async function connectPrivateSshStream({ url, headers, certificate }: PrivateStreamRequest) {
  const socket = new WebSocket(url, { followRedirects: false, handshakeTimeout: 15000, maxPayload: 65536, perMessageDeflate: false,
    agent: false, ...(certificate ? peerTls(certificate) : {}), headers });
  // Attach before the open event: an upgrade and first SSH banner can arrive in
  // one TCP read, before the awaiting caller's continuation runs.
  const stream = createWebSocketStream(socket, { highWaterMark: 16384 });
  stream.on('error', () => { /* The consumer observes closure; never emit an unhandled error. */ });
  socket.on('error', () => { /* Handshake failure is handled below. */ });
  try { await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); }); }
  catch (error) { stream.destroy(); socket.terminate(); throw error; }
  console.info('[SshTunnel] Verified device stream connected', certificate ? 'peer-tls' : 'tailscale-serve');
  return { socket, stream };
}
