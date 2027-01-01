import type WebSocket from 'ws';

export type PeerPath = 'direct' | 'relay';

// Only count authenticated, upgraded streams. Offers, retries and health
// probes carry no traffic for the user and must not light up the tray.
const active = { direct: 0, relay: 0 };

export function observePeerStream(socket: WebSocket, path: PeerPath) {
  if (socket.readyState !== socket.OPEN) return;
  active[path]++;
  socket.once('close', () => { active[path]--; });
}

export function peerStreamCounts() {
  return { ...active };
}
