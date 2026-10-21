'use strict';

// Trusted transport only. No CacheStorage, IndexedDB, content persistence or keys.
const SITE_PROTOCOL = 1;
const SHELL = '/_sites/bootstrap';
const NAVIGATION_MARKER = '_aglit_site_view';
const MAX_BODY = 1024 * 1024;
const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_PENDING = 24;
const REQUEST_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'range', 'if-range', 'if-none-match', 'if-modified-since']);
const owners = new Map();
const children = new Map();
const pending = new Map();

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

const denied = (status = 503) => new Response('Private site connection unavailable. Reconnect from the site login page.', {
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'" },
});
const reserved = path => path.startsWith('/_sites/') || path === '/_sites' || path.startsWith('/remote-access/api/') || path === '/remote-access/api';
const isShell = client => {
  if (!client || client.type !== 'window' || client.frameType !== 'top-level') return false;
  const url = new URL(client.url);
  return url.origin === self.location.origin && url.pathname === SHELL;
};
const forget = ownerId => {
  const owner = owners.get(ownerId);
  owners.delete(ownerId);
  owner?.port.close();
  for (const [id, entry] of children) if (entry.ownerId === ownerId) children.delete(id);
  for (const [id, entry] of pending) if (entry.ownerId === ownerId) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Site shell disconnected'));
    pending.delete(id);
  }
};
const prune = async () => {
  for (const ownerId of owners.keys()) if (!isShell(await self.clients.get(ownerId))) forget(ownerId);
  for (const [id, entry] of children) {
    if (!owners.has(entry.ownerId) || (Date.now() - entry.createdAt > 35_000 && !await self.clients.get(id))) children.delete(id);
  }
};

self.addEventListener('message', event => {
  event.waitUntil((async () => {
    const data = event.data;
    if (!data || data.version !== SITE_PROTOCOL || !event.source?.id) return;
    const source = await self.clients.get(event.source.id);
    if (!isShell(source)) return;
    if (data.type === 'aglit-site-disconnect') {
      if (owners.get(source.id)?.session === data.session) forget(source.id);
      return;
    }
    const port = event.ports[0];
    if (data.type !== 'aglit-site-connect' || !port || typeof data.session !== 'string' || !/^[a-zA-Z0-9-]{32,64}$/.test(data.session) ||
        typeof data.navigation !== 'string' || !/^[a-zA-Z0-9-]{32,64}$/.test(data.navigation)) return;
    forget(source.id);
    await prune();
    if (owners.size >= 16) {
      port.postMessage({ type: 'aglit-site-error', version: SITE_PROTOCOL, session: data.session });
      port.close();
      return;
    }
    const owner = { port, session: data.session, navigation: data.navigation, navigationUsed: false };
    owners.set(source.id, owner);
    port.onmessage = reply => {
      const message = reply.data;
      if (!message || message.type !== 'aglit-site-response' || message.session !== owner.session || typeof message.id !== 'string') return;
      const task = pending.get(message.id);
      if (!task || task.ownerId !== source.id) return;
      pending.delete(message.id);
      clearTimeout(task.timer);
      message.error ? task.reject(new Error('Encrypted site request failed')) : task.resolve(message.response);
    };
    port.start();
    port.postMessage({ type: 'aglit-site-ready', version: SITE_PROTOCOL, session: owner.session });
  })());
});

const reconnectShells = async () => {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) if (isShell(client)) client.postMessage({ type: 'aglit-site-reconnect', version: SITE_PROTOCOL });
};

const bodyBase64 = async request => {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > MAX_BODY) throw new Error('Site request is too large');
      parts.push(result.value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(binary);
};

const cleanRequestHeaders = headers => {
  const result = {};
  headers.forEach((value, name) => {
    if (!REQUEST_HEADERS.has(name)) return;
    if (Object.keys(result).length >= 64 || value.length > 4096) throw new Error('Site request headers are too large');
    result[name] = value;
  });
  // Bound open-ended media ranges. A smaller contiguous 206 range remains a
  // valid response to the browser's requested range and can be resumed normally.
  if (result.range) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(result.range);
    if (!range) throw new Error('Unsupported media range');
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : start + MAX_BODY - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) throw new Error('Invalid media range');
    result.range = `bytes=${start}-${Math.min(end, start + MAX_BODY - 1)}`;
  }
  return result;
};

const callOwner = async (ownerId, owner, request) => {
  if (pending.size >= MAX_PENDING) throw new Error('Site request capacity reached');
  const source = await self.clients.get(ownerId);
  if (!isShell(source) || owners.get(ownerId) !== owner) { forget(ownerId); throw new Error('Site shell unavailable'); }
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Encrypted site request timed out')); }, 35_000);
    pending.set(id, { ownerId, resolve, reject, timer });
    owner.port.postMessage({ type: 'aglit-site-request', version: SITE_PROTOCOL, session: owner.session, id, request });
  });
};

const decodeResponse = (value, requestUrl, method) => {
  if (!value || !Number.isInteger(value.status) || value.status < 200 || value.status > 599 ||
      !value.headers || typeof value.headers !== 'object' || Array.isArray(value.headers) || typeof value.bodyBase64 !== 'string' ||
      value.bodyBase64.length > Math.ceil(MAX_RESPONSE / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.bodyBase64)) {
    throw new Error('Invalid encrypted site response');
  }
  const headers = new Headers();
  const entries = Object.entries(value.headers);
  if (entries.length > 64) throw new Error('Site response headers are too large');
  for (const [rawName, entry] of entries) {
    const name = rawName.toLowerCase();
    if (typeof entry !== 'string' || entry.length > 4096) throw new Error('Invalid site response header');
    if (['set-cookie', 'set-cookie2', 'clear-site-data', 'service-worker-allowed', 'content-length', 'content-encoding', 'transfer-encoding', 'connection', 'upgrade'].includes(name)) continue;
    if (name === 'location') {
      const target = new URL(entry, requestUrl);
      if (target.origin !== self.location.origin || reserved(target.pathname) || target.hash) throw new Error('Site redirect escaped content scope');
      headers.set(name, target.href);
    } else headers.set(name, entry);
  }
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.append('Content-Security-Policy', "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
  const binary = atob(value.bodyBase64);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytes.byteLength > MAX_RESPONSE) throw new Error('Site response is too large');
  const empty = method === 'HEAD' || [204, 205, 304].includes(value.status);
  return new Response(empty ? null : bytes, { status: value.status, headers });
};

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && reserved(url.pathname)) return;
  event.respondWith((async () => {
    try {
      if (url.origin !== self.location.origin) return denied(403);
      if (event.request.mode === 'navigate' && event.request.destination === 'document') {
        const shell = new URL(SHELL, self.location.origin);
        shell.hash = new URLSearchParams({ path: url.pathname + url.search }).toString();
        return Response.redirect(shell.href, 303);
      }
      let entry = children.get(event.clientId) || children.get(event.replacesClientId) || children.get(event.resultingClientId);
      const marker = url.searchParams.get(NAVIGATION_MARKER);
      if (!entry && event.request.mode === 'navigate' && event.request.destination === 'iframe' && event.resultingClientId && marker) {
        if (children.size >= 64) await prune();
        if (children.size >= 64) return denied(429);
        for (const [ownerId, owner] of owners) if (!owner.navigationUsed && owner.navigation === marker) {
          const source = await self.clients.get(ownerId);
          if (!isShell(source)) { forget(ownerId); continue; }
          owner.navigationUsed = true;
          entry = { ownerId, session: owner.session, createdAt: Date.now() };
          children.set(event.resultingClientId, entry);
          break;
        }
      }
      if (!entry) {
        await reconnectShells();
        return denied();
      }
      const owner = owners.get(entry.ownerId);
      if (!owner || owner.session !== entry.session) { await reconnectShells(); return denied(); }
      if (event.resultingClientId) {
        if (!children.has(event.resultingClientId) && children.size >= 64) {
          await prune();
          if (children.size >= 64) return denied(429);
        }
        children.set(event.resultingClientId, { ...entry, createdAt: Date.now() });
      }
      if (event.replacesClientId && event.replacesClientId !== event.resultingClientId) children.delete(event.replacesClientId);
      // The marker is a one-use local navigation binder, never sent to the device.
      url.searchParams.delete(NAVIGATION_MARKER);
      const response = await callOwner(entry.ownerId, owner, {
        method: event.request.method,
        path: url.pathname + url.search,
        headers: cleanRequestHeaders(event.request.headers),
        ...(!['GET', 'HEAD'].includes(event.request.method) ? { bodyBase64: await bodyBase64(event.request) } : {}),
      });
      return decodeResponse(response, url.href, event.request.method);
    } catch { return denied(); }
  })());
});
