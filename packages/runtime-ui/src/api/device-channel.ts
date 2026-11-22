/**
 * Device data channel (Console side). Every Console request to a device travels over one
 * WebSocket to the Public API instead of its own HTTPS request. The Public API runs each
 * message through the same authenticated pipeline as HTTP, so headers, request signing and
 * end-to-end payload encryption are unchanged. See docs/remote-access/device-data-channel.md.
 */

const CHANNEL_PATH = '/remote-access/api/channel';
const CHANNEL_PROTOCOL = 'aglit-channel-v1';
const CONNECT_TIMEOUT_MS = 10_000;
// The socket carries the cookies it opened with. Rotate it so a refreshed account session
// cookie reaches new requests; the old socket closes once its last request finishes.
const MAX_SOCKET_AGE_MS = 5 * 60_000;
// A socket authenticates with the cookies of its handshake. The remote-session handshake
// (HTTP) rotates the session cookie and its CSRF token, so each socket belongs to one CSRF
// token, and an auth refusal retires the socket so the next request carries fresh cookies.
const AUTH_REFUSED_STATUSES = new Set([401, 403]);
const CSRF_COOKIE = /(?:^|;\s*)(?:aglit_csrf_token|_csrf)=([^;]*)/;
const currentCsrfCookie = (): string =>
  (typeof document !== 'undefined' ? CSRF_COOKIE.exec(document.cookie)?.[1] : undefined) ?? '';
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
// Must match the Public API's HTTP-only list: the remote-session handshake sets cookies.
const HTTP_ONLY_PATH =
  /^\/remote-access\/api\/(?:auth(?:\/|$)|sessions(?:\/auth)?$|channel$|voice\/ws$|ssh\/stream$)/;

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
  draining: boolean;
};

const channels = new Map<string, Channel>();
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
    !HTTP_ONLY_PATH.test(url.pathname);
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

const retire = (channel: Channel) => {
  channel.draining = true;
  if (channels.get(channel.key) === channel) channels.delete(channel.key);
  closeIfDrained(channel);
};

const closeIfDrained = (channel: Channel) => {
  if (channel.draining && channel.pending.size === 0) channel.socket.close(1000, 'rotated');
};

const openChannel = (origin: string, csrf: string): Channel => {
  const key = origin + '\n' + csrf;
  const existing = channels.get(key);
  if (existing && existing.socket.readyState <= WebSocket.OPEN) {
    if (Date.now() - existing.openedAt < MAX_SOCKET_AGE_MS) return existing;
    retire(existing);
  }
  // Sockets for an older CSRF token finish their requests and close.
  for (const other of [...channels.values()])
    if (other.key !== key && other.key.startsWith(origin + '\n')) retire(other);
  const socket = new WebSocket(origin.replace(/^https:/, 'wss:') + CHANNEL_PATH, [CHANNEL_PROTOCOL]);
  const pending = new Map<number, Pending>();
  const channel: Channel = {
    key,
    socket,
    pending,
    openedAt: Date.now(),
    draining: false,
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
      if (AUTH_REFUSED_STATUSES.has(status)) retire(channel);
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
  socket.addEventListener('close', () => {
    if (channels.get(key) === channel) channels.delete(key);
    failAll(channel, transportError());
  });
  channels.set(key, channel);
  return channel;
};

/** Same contract as fetch() for device URLs. */
export async function channelFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined) ?? undefined;
  if (signal?.aborted) throw abortError(signal);
  // Let the platform serialize every body type (JSON, FormData, Blob...) and its content type.
  const request = new Request(input instanceof Request ? input : resolveUrl(input), { ...init, signal: undefined });
  const body = request.method === 'GET' || request.method === 'HEAD'
    ? undefined : new Uint8Array(await request.arrayBuffer());
  const url = new URL(request.url);
  const channel = openChannel(url.origin, currentCsrfCookie());
  await channel.ready;
  if (signal?.aborted) throw abortError(signal);
  if (channel.socket.readyState !== WebSocket.OPEN) throw transportError();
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
        const error = abortError(signal);
        if (entry.stream) {
          try { entry.stream.error(error); } catch { /* Already closed. */ }
        } else reject(error);
      };
      signal.addEventListener('abort', entry.onAbort, { once: true });
    }
    channel.pending.set(id, entry);
    try {
      channel.socket.send(JSON.stringify({
        t: 'req', id, method: request.method, url: url.pathname + url.search, headers,
        // Cross-origin fetch sends cookies only with credentials: 'include'; keep that contract.
        ...(request.credentials === 'include' ? { cookies: true } : {}),
        ...(body && body.byteLength ? { body: toBase64(body) } : {}),
      }));
    } catch {
      channel.pending.delete(id);
      reject(transportError());
    }
  });
}

/** fetch() for any URL: device requests use the channel, everything else is unchanged. */
export const deviceFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  isDeviceChannelUrl(input) ? channelFetch(input, init) : fetch(input, init);
