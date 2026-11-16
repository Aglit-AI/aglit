import type { DurableObjectState, WebSocket as WorkerWebSocket } from '@cloudflare/workers-types';
import frames from '../../../../host-setup-shared/src/remote-relay/http-frames.cjs';

const { PROTOCOL, ROUTE_BYTES, MAX_FRAME_BYTES, Kind, frame, routeFrame, readRoute, validFrame } = frames;
const MAX_REQUESTS_PER_DEVICE = 32;
const NONCE_LIFETIME_MS = 10 * 60 * 1_000;
const MAX_RECENT_NONCES = 128;

export class HostedRelayState {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const fingerprint = request.headers.get('x-aglit-relay-fingerprint');
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
        !fingerprint || !/^[0-9a-f]{64}$/.test(fingerprint)) {
      return new Response(null, { status: 400 });
    }
    if (path === '/connect') {
      const nonce = request.headers.get('x-aglit-relay-nonce');
      if (!nonce || !/^[A-Za-z0-9_-]{32}$/.test(nonce)) return new Response(null, { status: 400 });
      return this.state.blockConcurrencyWhile(async () => {
        const [desktop] = this.state.getWebSockets('desktop');
        if (desktop?.readyState === 1 && desktop.deserializeAttachment() === fingerprint) {
          return new Response(null, { status: 409 });
        }
        const now = Date.now();
        const recent = (await this.state.storage.get<[string, number][]>('connect-nonces') ?? [])
          .filter(([, expiry]) => expiry > now);
        if (recent.some(([key]) => key === nonce)) return new Response(null, { status: 409 });
        if (recent.length >= MAX_RECENT_NONCES) return new Response(null, { status: 429 });
        recent.push([nonce, now + NONCE_LIFETIME_MS]);
        await this.state.storage.put('connect-nonces', recent);
        if (desktop) this.disconnectDesktop(desktop);
        const pair = new WebSocketPair();
        const server = pair[1] as unknown as WorkerWebSocket;
        this.state.acceptWebSocket(server, ['desktop']);
        server.serializeAttachment(fingerprint);
        return new Response(null, {
          status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': PROTOCOL },
        });
      });
    }
    const [desktop] = this.state.getWebSockets('desktop');
    if (path !== '/request') return new Response(null, { status: 404 });
    if (!desktop || desktop.readyState !== 1) return new Response(null, { status: 503 });
    if (desktop.deserializeAttachment() !== fingerprint) {
      this.disconnectDesktop(desktop);
      return new Response(null, { status: 403 });
    }
    if (this.state.getWebSockets('request').length >= MAX_REQUESTS_PER_DEVICE) {
      return new Response(null, { status: 429 });
    }
    const id = crypto.randomUUID();
    const pair = new WebSocketPair();
    const server = pair[1] as unknown as WorkerWebSocket;
    this.state.acceptWebSocket(server, ['request', id]);
    server.serializeAttachment(id);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  webSocketMessage(socket: WorkerWebSocket, message: ArrayBuffer | string): void {
    const desktop = this.state.getTags(socket).includes('desktop');
    if (typeof message === 'string' ||
        message.byteLength > MAX_FRAME_BYTES + (desktop ? ROUTE_BYTES : 0)) {
      this.close(socket, 1008, 'Invalid relay frame');
      return;
    }
    const bytes = new Uint8Array(message);
    if (desktop) {
      if (this.state.getWebSockets('desktop').find(peer => peer.readyState === 1) !== socket) return;
      try {
        const [id, payload] = readRoute(bytes);
        if (!validFrame(payload)) throw new Error('Invalid relay frame');
        const peer = /^[a-f0-9-]{36}$/.test(id) && this.state.getWebSockets(id)[0];
        if (peer && peer.readyState === 1) peer.send(payload);
      } catch {
        this.close(socket, 1008, 'Invalid relay frame');
      }
      return;
    }
    if (!validFrame(bytes)) {
      this.close(socket, 1008, 'Invalid relay frame');
      return;
    }
    const destination = this.state.getWebSockets('desktop').find(peer => peer.readyState === 1);
    if (!destination) {
      this.close(socket, 1011, 'Desktop disconnected');
      return;
    }
    try {
      destination.send(routeFrame(socket.deserializeAttachment() as string, bytes));
    } catch {
      this.close(socket, 1011, 'Desktop disconnected');
    }
  }

  webSocketClose(socket: WorkerWebSocket): void {
    if (this.state.getTags(socket).includes('desktop')) {
      if (!this.state.getWebSockets('desktop').some(peer => peer !== socket && peer.readyState === 1)) {
        for (const request of this.state.getWebSockets('request')) this.close(request, 1011, 'Desktop disconnected');
      }
    } else {
      const desktop = this.state.getWebSockets('desktop').find(peer => peer.readyState === 1);
      if (desktop) {
        try { desktop.send(routeFrame(socket.deserializeAttachment() as string, frame(Kind.cancel))); }
        catch { this.close(desktop, 1011, 'Relay peer disconnected'); }
      }
    }
    this.close(socket, 1000, 'Relay closed');
  }

  webSocketError(socket: WorkerWebSocket): void {
    this.webSocketClose(socket);
  }

  private disconnectDesktop(socket: WorkerWebSocket): void {
    for (const request of this.state.getWebSockets('request')) this.close(request, 1011, 'Desktop enrollment changed');
    this.close(socket, 1008, 'Desktop enrollment changed');
  }

  private close(socket: WorkerWebSocket, code: number, reason: string): void {
    try { socket.close(code, reason); } catch { /* The peer already closed. */ }
  }
}
