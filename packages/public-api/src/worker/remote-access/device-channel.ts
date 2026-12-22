/**
 * Device data channel: one browser WebSocket carries every Console request to a device.
 *
 * Each `req` message is rebuilt as an ordinary Request and dispatched through the full Public
 * API pipeline in-process, so it gets exactly the HTTP path's authentication, scope checks,
 * CSRF policy and signed relay hop. The socket itself grants nothing: it only removes
 * per-request connection, CORS and ingress overhead. See docs/remote-access/device-data-channel.md.
 */

import { Buffer } from 'node:buffer';
import { carryClientEdgeLocation } from './client-edge-location';
import { createChannelSessionHold, runWithChannelSessionHold } from './channel-session-hold';

export const DEVICE_CHANNEL_PATH = '/remote-access/api/channel';
export const DEVICE_CHANNEL_PROTOCOL = 'aglit-channel-v1';

const MAX_MESSAGE_CHARS = 16 * 1024 * 1024;
const MAX_IN_FLIGHT = 64;
const CHUNK_BYTES = 64 * 1024;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

// The remote-session handshake sets cookies and establishes the credentials the channel's
// requests use, so it stays on HTTP. So do sockets and the channel itself.
const HTTP_ONLY_PATH =
  /^\/remote-access\/api\/(?:auth(?:\/|$)|sessions(?:\/auth)?$|channel$|voice\/ws$|ssh\/stream$)/;

export const isDeviceChannelRequestPath = (pathname: string): boolean =>
  pathname.startsWith('/remote-access/api/') && !HTTP_ONLY_PATH.test(pathname);

// Headers the browser itself controls on a real request, or that the platform/Worker sets.
// The channel copies the trustworthy ones from the authenticated upgrade request instead.
const DROPPED_REQUEST_HEADERS = new Set([
  'host', 'cookie', 'origin', 'referer', 'upgrade', 'connection', 'keep-alive',
  'content-length', 'transfer-encoding', 'te', 'trailer', 'proxy-authorization',
  'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'cf-worker', 'true-client-ip',
  'x-real-ip', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded',
]);
const COPIED_UPGRADE_HEADERS = [
  'cookie', 'origin', 'user-agent', 'cf-connecting-ip', 'cf-ipcountry', 'true-client-ip',
  'x-real-ip', 'x-forwarded-for',
];

type RequestMessage = {
  t: 'req';
  id: number;
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
  /** The request was made with credentials: 'include', so it carries the handshake cookies. */
  cookies?: boolean;
};
type ClientMessage = RequestMessage | { t: 'cancel'; id: number };

type ChannelSocket = {
  accept(): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error', listener: () => void): void;
};

const toBase64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
const fromBase64 = (value: string): Uint8Array => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

const parseMessage = (data: unknown): ClientMessage | null => {
  if (typeof data !== 'string' || data.length > MAX_MESSAGE_CHARS) return null;
  let value: unknown;
  try { value = JSON.parse(data); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const message = value as Record<string, unknown>;
  if (!Number.isSafeInteger(message.id) || (message.id as number) < 1) return null;
  if (message.t === 'cancel') return { t: 'cancel', id: message.id as number };
  if (message.t !== 'req' || typeof message.method !== 'string' || typeof message.url !== 'string' ||
      !/^[A-Z]{3,7}$/.test(message.method) || !Array.isArray(message.headers) ||
      (message.body !== undefined && typeof message.body !== 'string') ||
      (message.cookies !== undefined && message.cookies !== true)) return null;
  const headers: [string, string][] = [];
  for (const entry of message.headers) {
    if (!Array.isArray(entry) || entry.length !== 2 ||
        typeof entry[0] !== 'string' || typeof entry[1] !== 'string') return null;
    headers.push([entry[0], entry[1]]);
  }
  return { t: 'req', id: message.id as number, method: message.method, url: message.url, headers,
    ...(message.body !== undefined ? { body: message.body as string } : {}),
    ...(message.cookies === true ? { cookies: true } : {}) };
};

/**
 * Accept the channel. `originAllowed` is the same exact-origin policy as credentialed CORS;
 * `dispatch` runs a rebuilt request through the complete Public API app.
 */
export function openDeviceChannel(
  upgrade: Request,
  originAllowed: (origin: string) => boolean,
  dispatch: (request: Request) => Promise<Response>
): Response {
  if (upgrade.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    return new Response(JSON.stringify({ error: 'websocket_upgrade_required' }), { status: 426 });
  // Browsers always send Origin on a WebSocket handshake; it is the channel's CSRF boundary.
  const origin = upgrade.headers.get('origin');
  if (!origin || !originAllowed(origin))
    return new Response(JSON.stringify({ error: 'origin_not_allowed' }), { status: 403 });
  const offered = (upgrade.headers.get('sec-websocket-protocol') ?? '').split(',').map(value => value.trim());
  if (!offered.includes(DEVICE_CHANNEL_PROTOCOL))
    return new Response(JSON.stringify({ error: 'channel_protocol_required' }), { status: 426 });

  const base = new URL(upgrade.url);
  const upgradeHeaders: [string, string][] = [];
  for (const name of COPIED_UPGRADE_HEADERS) {
    const value = upgrade.headers.get(name);
    if (value) upgradeHeaders.push([name, value]);
  }

  const pair = new (globalThis as unknown as { WebSocketPair: new () => Record<0 | 1, ChannelSocket> })
    .WebSocketPair();
  const client = pair[0], socket = pair[1];
  socket.accept();
  const inFlight = new Map<number, AbortController>();
  let open = true;
  const shutdown = () => {
    open = false;
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
  };
  const send = (message: unknown) => {
    if (!open) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      shutdown();
      try { socket.close(1000, 'Device channel send failed'); } catch { /* Already closed. */ }
    }
  };

  // receivedAt is when the socket delivered the message, so channel_queue shows any wait before work starts.
  // This socket's proven sign-ins and recent authorization reads (see channel-session-hold).
  const sessionHold = createChannelSessionHold();
  const run = async (message: RequestMessage, receivedAt: number) => {
    const startedAt = Date.now();
    const controller = new AbortController();
    inFlight.set(message.id, controller);
    try {
      const url = new URL(message.url, base);
      if (url.origin !== base.origin || !isDeviceChannelRequestPath(url.pathname))
        throw Object.assign(new Error('Path is not served over the device channel'), { status: 400 });
      const headers = new Headers();
      for (const [name, value] of message.headers) {
        const lower = name.toLowerCase();
        if (DROPPED_REQUEST_HEADERS.has(lower) || lower.startsWith('sec-') ||
            lower.startsWith('x-aglit-worker-')) continue;
        headers.append(name, value);
      }
      // A request made without cookies (session-header auth) must not gain the socket's cookies.
      for (const [name, value] of upgradeHeaders)
        if (name !== 'cookie' || message.cookies) headers.set(name, value);
      const hasBody = message.body !== undefined && message.method !== 'GET' && message.method !== 'HEAD';
      const request = new Request(url, {
        method: message.method,
        headers,
        ...(hasBody ? { body: fromBase64(message.body!) } : {}),
        signal: controller.signal,
      } as RequestInit);
      carryClientEdgeLocation(upgrade, request);
      // A change sent through this socket is checked fresh, and nothing read before it is reused after.
      const changes = message.method !== 'GET' && message.method !== 'HEAD';
      if (changes) sessionHold.clear();
      const response = await runWithChannelSessionHold(sessionHold, () => dispatch(request))
        .finally(() => { if (changes) sessionHold.clear(); });
      const dispatchedAt = Date.now();
      // An abort during dispatch predates the reader's abort listener. Dispose
      // even when the device ignored cancellation and returned a body late.
      if (controller.signal.aborted) {
        void response.body?.cancel().catch(() => {});
        return;
      }
      const responseHeaders: [string, string][] = [];
      // Cookies cannot cross the socket; credentials they carry stay on the HTTP handshake.
      response.headers.forEach((value, name) => {
        if (name.toLowerCase() !== 'set-cookie') responseHeaders.push([name, value]);
      });
      // The whole server-side time of a channel request, including middleware no inner phase covers.
      responseHeaders.push(['server-timing',
        `channel_queue;dur=${startedAt - receivedAt}, channel_dispatch;dur=${dispatchedAt - startedAt}`]);
      send({ t: 'res', id: message.id, status: response.status, statusText: response.statusText,
        headers: responseHeaders });
      if (response.body && !NULL_BODY_STATUSES.has(response.status)) {
        const reader = response.body.getReader();
        const cancel = () => { void reader.cancel().catch(() => {}); };
        // Sending the headers may itself have closed the channel.
        if (controller.signal.aborted) cancel();
        else controller.signal.addEventListener('abort', cancel, { once: true });
        let complete = false;
        try {
          while (!controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) { complete = true; break; }
            for (let offset = 0; offset < value.byteLength; offset += CHUNK_BYTES) {
              if (controller.signal.aborted) return;
              send({ t: 'chunk', id: message.id, data: toBase64(value.subarray(offset, offset + CHUNK_BYTES)) });
            }
          }
        } finally {
          controller.signal.removeEventListener('abort', cancel);
          if (!complete && !controller.signal.aborted) cancel();
          reader.releaseLock();
        }
      }
      if (!controller.signal.aborted) send({ t: 'end', id: message.id });
    } catch (error) {
      if (!controller.signal.aborted) {
        const status = (error as { status?: number } | null)?.status;
        send({ t: 'err', id: message.id, status: typeof status === 'number' ? status : 502,
          message: error instanceof Error ? error.message : 'Device channel request failed' });
      }
    } finally {
      inFlight.delete(message.id);
    }
  };

  socket.addEventListener('message', event => {
    if (!open) return;
    if (typeof event.data === 'string' && event.data.length > MAX_MESSAGE_CHARS) {
      // Refuse only this request; closing would fail every other request on the socket.
      const id = Number(/^\{"t":"req","id":(\d{1,15}),/.exec(event.data.slice(0, 64))?.[1]);
      console.warn('[DeviceChannel] Request too large', { chars: event.data.length, limit: MAX_MESSAGE_CHARS, id: id || null });
      if (id) { send({ t: 'err', id, status: 413, message: 'Request is too large for the device channel' }); return; }
    }
    const message = parseMessage(event.data);
    if (!message) {
      console.warn('[DeviceChannel] Closing on an invalid message', {
        type: typeof event.data, chars: typeof event.data === 'string' ? event.data.length : null, inFlight: inFlight.size });
      shutdown(); socket.close(1008, 'Invalid channel message'); return; }
    if (message.t === 'cancel') { inFlight.get(message.id)?.abort(); return; }
    if (inFlight.has(message.id)) return;
    if (inFlight.size >= MAX_IN_FLIGHT) {
      send({ t: 'err', id: message.id, status: 429, message: 'Too many concurrent channel requests' });
      return;
    }
    void run(message, Date.now());
  });
  socket.addEventListener('close', shutdown);
  socket.addEventListener('error', shutdown);

  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: { 'sec-websocket-protocol': DEVICE_CHANNEL_PROTOCOL },
  } as unknown as ResponseInit);
}
