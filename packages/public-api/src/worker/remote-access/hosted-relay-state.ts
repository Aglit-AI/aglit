import type { DurableObjectState, WebSocket as WorkerWebSocket } from '@cloudflare/workers-types';
import frames from '../../../../host-setup-shared/src/remote-relay/http-frames.cjs';
import flow from '../../../../host-setup-shared/src/remote-relay/http-flow.cjs';

const { PROTOCOL, ROUTE_BYTES, MAX_FRAME_BYTES, Kind, frame, headerFrame, routeFrame, readRoute, validFrame } = frames;
const { WINDOW_HEADER, relayWindow } = flow;
const WINDOW_TAG = 'window:';
// HTTP requests and upgraded WebSockets (voice, SSH, sync) share this bound.
const MAX_REQUESTS_PER_DEVICE = 64;
const NONCE_LIFETIME_MS = 10 * 60 * 1_000;
// A computer retries every 2-4 seconds. This must exceed the retries of one nonce lifetime,
// or a computer that is refused for a while is then refused for its retries too.
const MAX_RECENT_NONCES = 512;
const LIVENESS_TIMEOUT_MS = 3_000;
type RelayEnrollment = { ownerUserId: string; fingerprint: string | null };

export class HostedRelayState {
  private readonly livenessChecks = new Map<WorkerWebSocket, () => void>();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/enrollment') return this.updateEnrollment(request);
    // Internal presence read for the device list: whether this computer's Desktop
    // holds its relay socket now. Reachable only through the worker binding.
    if (path === '/presence' && request.method === 'GET') {
      return Response.json({ connected: Boolean(this.desktopSocket()) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const ownerUserId = request.headers.get('x-aglit-relay-owner');
    const fingerprint = request.headers.get('x-aglit-relay-fingerprint');
    const probe = path === '/probe';
    if (request.method !== 'GET' || (!probe && request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') ||
        !ownerUserId || !fingerprint || !/^[0-9a-f]{64}$/.test(fingerprint)) {
      return new Response(null, { status: 400 });
    }
    if (probe || path === '/connect') {
      const nonce = request.headers.get('x-aglit-relay-nonce');
      // Installed Desktop probes use the managed-device UUID nonce. The WebSocket
      // connector still uses a 24-byte base64url nonce.
      const legacyProbeNonce = probe && nonce !== null &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(nonce);
      if (!nonce || (!/^[A-Za-z0-9_-]{32}$/.test(nonce) && !legacyProbeNonce)) {
        return new Response(null, { status: 400 });
      }
      // A connection that dies without a close can stay open here for many minutes. Check it before
      // refusing the same computer, and outside the lock, which would hold back its answer.
      const holder = probe ? undefined : this.desktopSocket();
      const holderAnswers = holder?.deserializeAttachment() === fingerprint &&
        await this.hasEnrollment(ownerUserId, fingerprint) && await this.answers(holder);
      return this.state.blockConcurrencyWhile(async () => {
        if (!await this.hasEnrollment(ownerUserId, fingerprint)) return new Response(null, { status: 428 });
        const desktop = this.desktopSocket(true);
        const now = Date.now();
        const recent = (await this.state.storage.get<[string, number][]>('connect-nonces') ?? [])
          .filter(([, expiry]) => expiry > now);
        if (recent.some(([key]) => key === nonce)) return new Response(null, { status: 409 });
        if (recent.length >= MAX_RECENT_NONCES) return new Response(null, { status: 429 });
        recent.push([nonce, now + NONCE_LIFETIME_MS]);
        await this.state.storage.put('connect-nonces', recent);
        if (probe) return Response.json({ sharedRelay: true }, { headers: { 'Cache-Control': 'no-store' } });
        if (desktop?.readyState === 1 && desktop.deserializeAttachment() === fingerprint) {
          // Another reconnect may have taken over while this one waited.
          if (holderAnswers || desktop !== holder) return new Response(null, { status: 409 });
          console.warn('[HostedRelay] Replacing a computer connection that stopped answering',
            { requests: this.state.getWebSockets('request').length });
          this.disconnectDesktop(desktop, 'Desktop reconnected');
        } else if (desktop) this.disconnectDesktop(desktop);
        const pair = new WebSocketPair();
        const server = pair[1] as unknown as WorkerWebSocket;
        this.state.acceptWebSocket(server, ['desktop', WINDOW_TAG + relayWindow(request.headers.get(WINDOW_HEADER))]);
        server.serializeAttachment(fingerprint);
        return new Response(null, {
          status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': PROTOCOL },
        });
      });
    }
    if (path !== '/request') return new Response(null, { status: 404 });
    if (!await this.hasEnrollment(ownerUserId, fingerprint)) return new Response(null, { status: 403 });
    const desktop = this.desktopSocket();
    if (!desktop) return new Response(null, { status: 503 });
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
    // Computers that connected before windows existed carry no tag and get one frame at a time.
    const window = this.state.getTags(desktop).find(tag => tag.startsWith(WINDOW_TAG))?.slice(WINDOW_TAG.length);
    return new Response(null, { status: 101, webSocket: pair[0], headers: { [WINDOW_HEADER]: String(relayWindow(window)) } });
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
      this.livenessChecks.get(socket)?.();
      if (this.desktopSocket() !== socket) return;
      try {
        const [id, payload] = readRoute(bytes);
        if (!validFrame(payload)) throw new Error('Invalid relay frame');
        const peer = /^[a-f0-9-]{36}$/.test(id) && this.state.getWebSockets(id)[0];
        if (peer && peer.readyState === 1) {
          try { peer.send(payload); }
          catch { this.close(peer, 1011, 'Relay delivery failed'); }
        }
      } catch {
        this.close(socket, 1008, 'Invalid relay frame');
      }
      return;
    }
    if (!validFrame(bytes)) {
      this.close(socket, 1008, 'Invalid relay frame');
      return;
    }
    const destination = this.desktopSocket();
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

  webSocketClose(socket: WorkerWebSocket, code?: number, reason?: string): void {
    if (this.state.getTags(socket).includes('desktop')) {
      console.warn('[HostedRelay] Computer disconnected', { code, reason, requests: this.state.getWebSockets('request').length });
      if (!this.state.getWebSockets('desktop').some(peer => peer !== socket && peer.readyState === 1)) {
        for (const request of this.state.getWebSockets('request')) this.close(request, 1011, 'Desktop disconnected');
      }
    } else {
      const desktop = this.desktopSocket();
      if (desktop) {
        try { desktop.send(routeFrame(socket.deserializeAttachment() as string, frame(Kind.cancel))); }
        catch { this.close(desktop, 1011, 'Relay peer disconnected'); }
      }
    }
    this.close(socket, 1000, 'Relay closed');
  }

  webSocketError(socket: WorkerWebSocket, error?: unknown): void {
    this.webSocketClose(socket, undefined, error instanceof Error ? error.message : 'socket error');
  }

  private async hasEnrollment(ownerUserId: string, fingerprint: string): Promise<boolean> {
    const enrollment = await this.state.storage.get<RelayEnrollment>('enabled-enrollment');
    return enrollment?.ownerUserId === ownerUserId && enrollment.fingerprint === fingerprint;
  }

  private async updateEnrollment(request: Request): Promise<Response> {
    if (request.method !== 'PUT') return new Response(null, { status: 405 });
    const next = await request.json() as RelayEnrollment;
    if (!next || typeof next.ownerUserId !== 'string' || !/^[A-Za-z0-9_:.@-]{1,256}$/.test(next.ownerUserId) ||
        (next.fingerprint !== null && (typeof next.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(next.fingerprint))))
      return new Response(null, { status: 400 });
    return this.state.blockConcurrencyWhile(async () => {
      const current = await this.state.storage.get<RelayEnrollment>('enabled-enrollment');
      if (next.fingerprint === null && current && current.ownerUserId !== next.ownerUserId)
        return new Response(null, { status: 204 });
      if (current?.ownerUserId !== next.ownerUserId || current.fingerprint !== next.fingerprint) {
        await this.state.storage.put('enabled-enrollment', next);
        const desktop = this.desktopSocket(true);
        if (desktop) this.disconnectDesktop(desktop);
      }
      return new Response(null, { status: 204 });
    });
  }

  private desktopSocket(includeClosing = false): WorkerWebSocket | undefined {
    const sockets = this.state.getWebSockets('desktop');
    return sockets.find(peer => peer.readyState === 1) ?? (includeClosing ? sockets[0] : undefined);
  }

  /** Whether a computer still answers. Every installed version replies to a request, with any status. */
  private async answers(desktop: WorkerWebSocket): Promise<boolean> {
    // One more request would exceed what a computer accepts, and it would close the connection.
    if (this.state.getWebSockets('request').length >= MAX_REQUESTS_PER_DEVICE - 1) return false;
    const id = crypto.randomUUID();
    try { desktop.send(routeFrame(id, headerFrame({ method: 'HEAD', path: '/', headers: [] }))); }
    catch { return false; }
    const answered = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), LIVENESS_TIMEOUT_MS);
      this.livenessChecks.set(desktop, () => { clearTimeout(timer); resolve(true); });
    });
    this.livenessChecks.delete(desktop);
    try { desktop.send(routeFrame(id, frame(Kind.cancel))); } catch { /* Already closed. */ }
    return answered;
  }

  private disconnectDesktop(socket: WorkerWebSocket, reason = 'Desktop enrollment changed'): void {
    for (const request of this.state.getWebSockets('request')) this.close(request, 1011, reason);
    this.close(socket, 1008, reason);
  }

  private close(socket: WorkerWebSocket, code: number, reason: string): void {
    try { socket.close(code, reason); } catch { /* The peer already closed. */ }
  }
}
