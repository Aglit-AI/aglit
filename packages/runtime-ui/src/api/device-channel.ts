/**
 * Device data channel (Console side). Device data can share a WebSocket to the Public
 * API. WebRTC signaling uses the existing HTTPS connection. The Public API runs each
 * message through the same authenticated pipeline as HTTP, so headers, request signing and
 * end-to-end payload encryption are unchanged. See docs/remote-access/device-data-channel.md.
 */
import { recordRelayTiming } from '../utils/operationsTiming';
import { savedChatStartupReporter } from '../utils/startupTiming';
import { subscribeMobileAppBackground } from '../utils/mobileAppLifecycle';
import { getPublicChatAuthGeneration } from '../config/api-auth-storage';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { desktopUpdateResponse, noteDesktopUpdate, readDesktopUpdate, readRelayDesktopUpdateDelay } from '../utils/desktopUpdate';

const CHANNEL_PATH = '/remote-access/api/channel';
const CHANNEL_PROTOCOL = 'aglit-channel-v1';
const CONNECT_TIMEOUT_MS = 10_000;
// The socket carries the cookies it opened with. Rotate it so a refreshed account session
// cookie reaches new requests; the old socket closes once its last request finishes.
const MAX_SOCKET_AGE_MS = 5 * 60_000;
// Each socket is one Worker invocation, which holds at most six outbound connections at once;
// more requests would queue behind long-lived streams. Spread concurrent requests over a pool
// of sockets instead, and close the extra ones once they have been idle for a while.
const MAX_REQUESTS_PER_SOCKET = 6;
const SOCKET_IDLE_MS = 30_000;
// One message holds a whole request body, base64-encoded, and blocks everything behind it on
// the socket. The Public API refuses messages over 16 MB. Larger bodies use the HTTPS route.
const MAX_CHANNEL_BODY_BYTES = 1024 * 1024;
// A socket authenticates with the cookies of its handshake. The remote-session handshake
// (HTTP) rotates the session cookie and its CSRF token, so each socket belongs to one CSRF
// token, and an auth refusal retires its sockets so the next request carries fresh cookies.
const AUTH_REFUSED_STATUSES = new Set([401, 403]);
const CSRF_COOKIE = /(?:^|;\s*)(?:aglit_csrf_token|_csrf)=([^;]*)/;
const currentCsrfCookie = (): string =>
  (typeof document !== 'undefined' ? CSRF_COOKIE.exec(document.cookie)?.[1] : undefined) ?? '';
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
// Must match the Public API's HTTP-only list: the remote-session handshake sets cookies.
const HTTP_ONLY_PATH =
  /^\/remote-access\/api\/(?:auth(?:\/|$)|sessions(?:\/auth)?$|channel$|voice\/ws$|ssh\/stream$)/;
// Startup must not wait for a WebSocket handshake. HTTPS keeps the same signed and encrypted requests.
const DESKTOP_SIGNALING_PATH =
  /^\/remote-access\/api\/chats(?:\/[^/]+)?\/remote-desktop\/webrtc\/(?:connect|sessions(?:\/[^/]+\/(?:offer|answer|events|ice))?)\/?$/;

type Pending = {
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
  stream?: ReadableStreamDefaultController<Uint8Array>;
  signal?: AbortSignal;
  onAbort?: () => void;
};

type Channel = {
  key: string;
  socket: WebSocket;
  ready: Promise<void>;
  pending: Map<number, Pending>;
  openedAt: number;
  retainIdle: boolean;
  draining: boolean;
  /** Requests that picked this socket and are waiting for it to open. */
  reserved: number;
  idleTimer?: ReturnType<typeof setTimeout>;
};

/** Partition browser connections by origin, account cookie and target computer. */
const pools = new Map<string, Channel[]>();
const load = (channel: Channel) => channel.pending.size + channel.reserved;
let nextId = 1;

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
};
const fromBase64 = (value: string): Uint8Array => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

const abortError = (signal?: AbortSignal): unknown =>
  signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
// Callers already treat a TypeError from fetch as a transport failure and retry.
const transportError = (): TypeError => new TypeError('Failed to fetch');

const resolveUrl = (input: RequestInfo | URL): URL =>
  new URL(input instanceof Request ? input.url : String(input),
    typeof window !== 'undefined' ? window.location.href : 'https://localhost/');

/** Device requests from a browser page go over the channel; nothing else does. */
export const isDeviceChannelUrl = (input: RequestInfo | URL): boolean => {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return false;
  let url: URL;
  try { url = resolveUrl(input); } catch { return false; }
  return url.protocol === 'https:' && url.pathname.startsWith('/remote-access/api/') &&
    !HTTP_ONLY_PATH.test(url.pathname) && !DESKTOP_SIGNALING_PATH.test(url.pathname);
};

const failAll = (channel: Channel, error: unknown) => {
  for (const [id, pending] of channel.pending) {
    channel.pending.delete(id);
    if (pending.onAbort) pending.signal?.removeEventListener('abort', pending.onAbort);
    if (pending.stream) {
      try { pending.stream.error(error); } catch { /* Reader already closed. */ }
    } else pending.reject(error);
  }
};

const removeFromPool = (channel: Channel) => {
  const pool = pools.get(channel.key);
  if (!pool) return;
  const index = pool.indexOf(channel);
  if (index >= 0) pool.splice(index, 1);
  if (!pool.length) pools.delete(channel.key);
};

const retire = (channel: Channel) => {
  channel.draining = true;
  removeFromPool(channel);
  closeIfDrained(channel);
};

const retainsIdleSocket = (channel: Channel) => channel.retainIdle && pools.get(channel.key)?.[0] === channel;

const closeIfDrained = (channel: Channel) => {
  if (load(channel) !== 0) return;
  if (channel.draining) { channel.socket.close(1000, 'rotated'); return; }
  if (retainsIdleSocket(channel) || channel.idleTimer) return;
  channel.idleTimer = setTimeout(() => {
    channel.idleTimer = undefined;
    if (load(channel) === 0 && !retainsIdleSocket(channel)) retire(channel);
  }, SOCKET_IDLE_MS);
};

const release = (channel: Channel) => {
  channel.reserved -= 1;
  closeIfDrained(channel);
};

// A backgrounded mobile app is suspended within seconds. Retire every socket, the idle
// pool head included, so each closes cleanly once its requests settle (paused streams
// abort theirs) instead of lingering half-open; the next foreground request opens anew.
subscribeMobileAppBackground(backgrounded => {
  if (backgrounded) for (const pool of [...pools.values()]) for (const channel of [...pool]) retire(channel);
});

/** Pick a socket with room for one more request (reserving it), opening one if needed. */
const acquireChannel = (origin: string, csrf: string, deviceId: string): Channel => {
  const originPrefix = origin + '\n';
  const credentialPrefix = originPrefix + csrf + '\n';
  const key = credentialPrefix + deviceId;
  // A real cookie rotation drains every older pool. A device refusal only drains its own pool.
  for (const [otherKey, pool] of [...pools])
    if (otherKey.startsWith(originPrefix) && !otherKey.startsWith(credentialPrefix))
      for (const other of [...pool]) retire(other);
  const now = Date.now();
  for (const existing of [...(pools.get(key) ?? [])])
    if (existing.socket.readyState > WebSocket.OPEN || now - existing.openedAt >= MAX_SOCKET_AGE_MS) retire(existing);
  let channel = (pools.get(key) ?? []).find(candidate => load(candidate) < MAX_REQUESTS_PER_SOCKET);
  if (!channel) channel = openChannel(origin, key, !deviceId);
  if (channel.idleTimer) { clearTimeout(channel.idleTimer); channel.idleTimer = undefined; }
  channel.reserved += 1;
  return channel;
};

const openChannel = (origin: string, key: string, retainIdle: boolean): Channel => {
  const socket = new WebSocket(origin.replace(/^https:/, 'wss:') + CHANNEL_PATH, [CHANNEL_PROTOCOL]);
  const pending = new Map<number, Pending>();
  const channel: Channel = {
    key,
    socket,
    pending,
    openedAt: Date.now(),
    retainIdle,
    draining: false,
    reserved: 0,
    ready: new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(transportError()); }, CONNECT_TIMEOUT_MS);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('close', () => { clearTimeout(timer); reject(transportError()); }, { once: true });
    }),
  };
  channel.ready.catch(() => {});
  socket.addEventListener('message', event => {
    let message: Record<string, unknown>;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const id = message.id as number;
    const entry = pending.get(id);
    if (!entry) return;
    if (message.t === 'res') {
      const status = message.status as number;
      // A rejection by one computer does not invalidate another computer's sockets.
      if (AUTH_REFUSED_STATUSES.has(status)) {
        for (const member of [...(pools.get(key) ?? [])]) retire(member);
        retire(channel);
      }
      const headers = new Headers(message.headers as [string, string][]);
      if (NULL_BODY_STATUSES.has(status) || status < 200 || status > 599) {
        // A Response cannot carry these statuses with a body; the end/err message settles it.
        entry.resolve(new Response(null, { status: status >= 200 && status <= 599 ? status : 502, headers }));
        return;
      }
      const body = new ReadableStream<Uint8Array>({
        start: controller => { entry.stream = controller; },
        cancel: () => {
          pending.delete(id);
          if (entry.onAbort) entry.signal?.removeEventListener('abort', entry.onAbort);
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'cancel', id }));
          closeIfDrained(channel);
        },
      });
      entry.resolve(new Response(body, { status, statusText: String(message.statusText ?? ''), headers }));
      return;
    }
    if (message.t === 'chunk') {
      try { entry.stream?.enqueue(fromBase64(String(message.data))); } catch { /* Cancelled. */ }
      return;
    }
    if (message.t === 'end' || message.t === 'err') {
      pending.delete(id);
      closeIfDrained(channel);
      if (entry.onAbort) entry.signal?.removeEventListener('abort', entry.onAbort);
      if (message.t === 'end') {
        try { entry.stream?.close(); } catch { /* Cancelled. */ }
        return;
      }
      const error = transportError();
      if (entry.stream) {
        try { entry.stream.error(error); } catch { /* Cancelled. */ }
      } else {
        // A channel-level refusal surfaces as the HTTP status the request would have received.
        const status = typeof message.status === 'number' && message.status >= 400 && message.status <= 599
          ? message.status : 502;
        entry.resolve(new Response(JSON.stringify({ error: String(message.message ?? 'Device channel error') }),
          { status, headers: { 'content-type': 'application/json' } }));
      }
    }
  });
  socket.addEventListener('close', event => {
    if (pending.size > 0) {
      console.warn('[device-channel] closed with requests in flight', {
        code: event.code, reason: event.reason, requests: pending.size, ageMs: Date.now() - channel.openedAt,
      });
    }
    if (channel.idleTimer) clearTimeout(channel.idleTimer);
    removeFromPool(channel);
    failAll(channel, transportError());
  });
  const pool = pools.get(key);
  if (pool) pool.push(channel); else pools.set(key, [channel]);
  return channel;
};

async function waitForChannel(channel: Channel, signal?: AbortSignal): Promise<void> {
  if (!signal) return channel.ready;
  if (signal.aborted) throw abortError(signal);
  let abort!: () => void;
  try {
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(abortError(signal));
      signal.addEventListener('abort', abort, { once: true });
      channel.ready.then(resolve, reject);
    });
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

const SLOW_UPLOAD_MS = 10_000;
// The computer's connection dropped or stopped responding while it was receiving the file.
const UPLOAD_INTERRUPTED_STATUSES = new Set([502, 503, 504]);
let largeUploads = 0;

/** A large file is still on its way to a computer, so its message is not lost yet. */
export const largeUploadInFlight = (): boolean => largeUploads > 0;

/** Send a large body on the same authenticated HTTPS route, and record slow or failed uploads. */
async function uploadOverHttps(request: Request, url: URL, bytes: number, signal?: AbortSignal): Promise<Response> {
  const startedAt = performance.now();
  const details = () => ({ method: request.method, path: url.pathname, bytes,
    elapsedMs: Math.round(performance.now() - startedAt) });
  largeUploads += 1;
  try {
    const response = await fetch(request, { signal });
    if (!response.ok || performance.now() - startedAt >= SLOW_UPLOAD_MS)
      console.warn('[device-channel] large upload', { ...details(), status: response.status });
    if (UPLOAD_INTERRUPTED_STATUSES.has(response.status) && readRelayDesktopUpdateDelay(response) === null) {
      void response.body?.cancel().catch(() => undefined);
      throw Object.assign(
        new Error('The connection to the computer was interrupted while your file was uploading. Check the chat, then send it again if it is missing.'),
        { status: response.status });
    }
    return response;
  } catch (error) {
    if (!signal?.aborted) console.error('[device-channel] large upload failed', {
      ...details(), error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    largeUploads -= 1;
  }
}

/** Same contract as fetch() for device URLs. */
export async function channelFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined) ?? undefined;
  if (signal?.aborted) throw abortError(signal);
  // Let the platform serialize every body type (JSON, FormData, Blob...) and its content type.
  const request = new Request(input instanceof Request ? input : resolveUrl(input), { ...init, signal: undefined });
  const url = new URL(request.url);
  let body: Uint8Array | undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    body = new Uint8Array(await request.clone().arrayBuffer());
    if (signal?.aborted) throw abortError(signal);
    if (body.byteLength > MAX_CHANNEL_BODY_BYTES) return uploadOverHttps(request, url, body.byteLength, signal);
  }
  const markStartup = request.method === 'GET' ? savedChatStartupReporter(url) : undefined;
  const channelStartedAt = markStartup ? performance.now() : 0;
  // Scoped requests already bind this value before signing. The pool key only
  // controls browser connection reuse; the Public API still authorizes the request.
  const deviceId = url.searchParams.get('deviceId')?.trim()
    || request.headers.get('x-aglit-device-id')?.trim()
    || '';
  const channel = acquireChannel(url.origin, currentCsrfCookie(), deviceId);
  try {
    await waitForChannel(channel, signal);
    if (channel.socket.readyState !== WebSocket.OPEN) throw transportError();
    markStartup?.('web-foreground-chat-channel-ready', {
      phaseMs: Math.round(performance.now() - channelStartedAt),
    });
  } catch {
    markStartup?.('web-foreground-chat-channel-fallback', {
      phaseMs: Math.round(performance.now() - channelStartedAt),
    });
    release(channel);
    if (signal?.aborted) throw abortError(signal);
    // The socket never dispatched this request. Use the same authenticated HTTP route.
    return fetch(request, { signal });
  }
  const id = nextId++;
  const headers: [string, string][] = [];
  request.headers.forEach((value, name) => headers.push([name, value]));
  return new Promise<Response>((resolve, reject) => {
    const entry: Pending = { resolve, reject, signal };
    if (signal) {
      entry.onAbort = () => {
        channel.pending.delete(id);
        if (channel.socket.readyState === WebSocket.OPEN)
          channel.socket.send(JSON.stringify({ t: 'cancel', id }));
        closeIfDrained(channel);
        const error = abortError(signal);
        if (entry.stream) {
          try { entry.stream.error(error); } catch { /* Already closed. */ }
        } else reject(error);
      };
      signal.addEventListener('abort', entry.onAbort, { once: true });
    }
    channel.pending.set(id, entry);
    channel.reserved -= 1;
    try {
      channel.socket.send(JSON.stringify({
        t: 'req', id, method: request.method, url: url.pathname + url.search, headers,
        // Match fetch: cookies go with credentials: 'include', and with the default
        // 'same-origin' only when the device URL is the page's own origin. 'omit' never.
        ...(request.credentials === 'include' ||
          (request.credentials === 'same-origin' && url.origin === window.location.origin)
          ? { cookies: true } : {}),
        ...(body && body.byteLength ? { body: toBase64(body) } : {}),
      }));
    } catch {
      channel.pending.delete(id);
      if (entry.onAbort) signal?.removeEventListener('abort', entry.onAbort);
      closeIfDrained(channel);
      reject(transportError());
    }
  });
}

/** fetch() for any URL: device requests use the channel, everything else is unchanged. */
export async function deviceFetch(input: RequestInfo | URL, init?: RequestInit, operationFamily?: 'tasks'): Promise<Response> {
  const keepalive = init?.keepalive ?? (input instanceof Request && input.keepalive);
  const overChannel = !keepalive && isDeviceChannelUrl(input);
  const url = resolveUrl(input);
  const path = url.pathname;
  const scopedRelay = typeof window !== 'undefined' && url.protocol === 'https:' &&
    path.startsWith('/remote-access/api/') &&
    (url.origin === window.location.origin || url.origin === resolvePublicAccountOrigin(window.location.origin));
  const deviceId = scopedRelay ? url.searchParams.get('deviceId')?.trim() : undefined;
  if (!overChannel && !deviceId) return fetch(input, init);
  const authGeneration = getPublicChatAuthGeneration();
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  if (signal?.aborted) throw abortError(signal);
  const knownUpdate = readDesktopUpdate(deviceId);
  if (knownUpdate && knownUpdate.retryAt > Date.now()) {
    return desktopUpdateResponse(knownUpdate.retryAt - Date.now(), method);
  }
  const desktopSignaling = DESKTOP_SIGNALING_PATH.test(path);
  const deviceAuth = method === 'GET' && /^\/remote-access\/api\/auth\/session\/?$/.test(path);
  const startupRoute = deviceAuth ? 'device_auth'
    : desktopSignaling && method === 'POST' && /\/(?:connect|sessions)\/?$/.test(path) ? 'stream_connect'
    : desktopSignaling && method === 'POST' && /\/offer\/?$/.test(path) ? 'stream_offer'
    : undefined;
  const relayFamily = operationFamily ?? startupRoute;
  const measureRelay = (overChannel || desktopSignaling || deviceAuth) &&
    (Boolean(operationFamily) || !/\/tools(?:\/|$)/.test(path));
  const start = performance.now();
  try {
    const response = overChannel ? await channelFetch(input, init) : await fetch(input, init);
    const markStartup = method === 'GET' ? savedChatStartupReporter(url) : undefined;
    if (markStartup) {
      const timings = new Map(
        Array.from(response.headers.get('server-timing')?.matchAll(/([a-z_]+);dur=([0-9.]+)/g) ?? [],
          match => [match[1], Math.round(Number(match[2]))])
      );
      const scope = timings.get('worker_scope');
      const route = timings.get('worker_route');
      const proxyResponse = timings.get('worker_response');
      const gatewayAuth = timings.get('worker_account_auth');
      const upstream = timings.get('worker_device_headers');
      const desktop = timings.get('desktop_chat');
      markStartup('web-foreground-chat-headers', {
        phaseMs: Math.round(performance.now() - start),
        requestMs: Math.round(start),
        status: response.status,
        ...(scope !== undefined && route !== undefined && proxyResponse !== undefined ?
          { gatewayMs: scope + route + proxyResponse } : {}),
        ...(gatewayAuth !== undefined ? { gatewayAuthMs: gatewayAuth } : {}),
        ...(upstream !== undefined ? { upstreamMs: upstream } : {}),
        ...(desktop !== undefined ? { desktopMs: desktop } : {}),
      });
    }
    // Tool calls include the OpEx reporter itself. Keeping them out here avoids telemetry feedback.
    if (measureRelay) {
      recordRelayTiming({ path, method, elapsedMs: performance.now() - start, result: response,
        operationFamily: relayFamily, targetDeviceId: deviceId });
    }
    const retryDelay = deviceId ? readRelayDesktopUpdateDelay(response) : null;
    if (!deviceId || retryDelay === null) return response;
    // Rebuild the fixed control response. It cannot carry unsigned application data.
    void response.body?.cancel().catch(() => undefined);
    noteDesktopUpdate(deviceId, retryDelay, authGeneration);
    return desktopUpdateResponse(retryDelay, method);
  } catch (error) {
    const timedOut = (operationFamily === 'tasks' || desktopSignaling || deviceAuth) &&
      signal?.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError';
    if (measureRelay && (!signal?.aborted || timedOut)) {
      recordRelayTiming({ path, method, elapsedMs: performance.now() - start, operationFamily: relayFamily,
        targetDeviceId: deviceId, failure: timedOut ? 'timeout' : undefined });
    }
    throw error;
  }
}
