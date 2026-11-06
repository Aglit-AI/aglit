import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types/generated/runtime-api-types';
import type { FetchLike } from './http';

export type EncryptedSiteOptions = {
  siteName: string;
  deviceId: string;
  employeeId: string;
  initialPath: string;
  runtimeFetch: FetchLike;
  workerUrl?: string;
  onError?: (error: unknown) => void;
};

export type EncryptedSiteSurface = { frame: HTMLIFrameElement; destroy(): Promise<void> };

const MAX_BODY_BASE64 = Math.ceil(1024 * 1024 / 3) * 4;
const MAX_RESPONSE_BASE64 = Math.ceil(8 * 1024 * 1024 / 3) * 4;
const PRIVATE_SITE_MARKER = '_aglit_site_view';
const CONTENT_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'range', 'if-range', 'if-none-match', 'if-modified-since']);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const contentPath = (value: string): string => {
  if (value.length > 8192 || !value.startsWith('/') || value.startsWith('//') || /[\\\r\n\0]/.test(value)) throw new Error('A local site path is required');
  const url = new URL(value, window.location.origin);
  if (url.origin !== window.location.origin || url.hash || url.pathname.startsWith('/_sites') || url.pathname.startsWith('/remote-access/api')) {
    throw new Error('Site content escaped its private path');
  }
  return url.pathname + url.search;
};

/**
 * Keep canonical endpoint crypto in the trusted bootstrap page. The worker only
 * bridges this browser's owned iframe requests; no key or content is persisted.
 * App documents are the authorized code of this same site, not a sandbox boundary.
 */
export async function mountEncryptedSite(container: HTMLElement, options: EncryptedSiteOptions): Promise<EncryptedSiteSurface> {
  if (window.top !== window || window.location.pathname !== '/_sites/bootstrap' || !window.isSecureContext || !navigator.serviceWorker) {
    throw new Error('Open the trusted private-site bootstrap to connect');
  }
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.siteName) || !options.deviceId?.trim() || !options.employeeId?.trim()) {
    throw new Error('The authenticated site binding is required');
  }
  const initialPath = contentPath(options.initialPath);
  const workerUrl = new URL(options.workerUrl ?? '/_sites/worker.js', window.location.origin);
  if (workerUrl.origin !== window.location.origin || workerUrl.pathname !== '/_sites/worker.js' || workerUrl.search || workerUrl.hash) {
    throw new Error('The trusted site worker is required');
  }
  const runtime = createRuntimeApiClient({ baseUrl: window.location.origin, context: 'remote' });
  const frame = container.ownerDocument.createElement('iframe');
  frame.title = options.siteName;
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0';
  const status = container.ownerDocument.createElement('div');
  status.setAttribute('role', 'status');
  status.textContent = 'Connecting private site…';
  container.append(status, frame);
  let destroyed = false;
  let session = '';
  let port: MessagePort | null = null;
  let controller: ServiceWorker | null = null;
  let reconnecting: Promise<void> | null = null;
  let lastReconnect = 0;
  const active = new Map<string, AbortController>();
  const report = (error: unknown) => {
    if (destroyed) return;
    status.hidden = false;
    status.textContent = 'Private site connection unavailable. Reload to reconnect.';
    options.onError?.(error);
  };
  const handleRequest = async (message: unknown, ownerSession: string, ownerPort: MessagePort) => {
    if (destroyed || session !== ownerSession || port !== ownerPort || !isRecord(message) || message.type !== 'aglit-site-request' ||
        message.version !== 1 || message.session !== ownerSession || typeof message.id !== 'string' || !/^[a-zA-Z0-9-]{32,64}$/.test(message.id)) return;
    const id = message.id;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const request = message.request;
      if (!isRecord(request) || !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(String(request.method)) ||
          typeof request.path !== 'string' || !isRecord(request.headers) || active.has(id) || active.size >= 24) throw new Error('Invalid private site request');
      const headers: Record<string, string> = {};
      const entries = Object.entries(request.headers);
      if (entries.length > 64) throw new Error('Private site request headers are too large');
      for (const [name, value] of entries) {
        if (typeof value !== 'string' || value.length > 4096 || /[\r\n\0]/.test(value) || !CONTENT_HEADERS.has(name.toLowerCase())) {
          throw new Error('Invalid private site header');
        }
        headers[name.toLowerCase()] = value;
      }
      if (request.bodyBase64 !== undefined && (typeof request.bodyBase64 !== 'string' || request.bodyBase64.length > MAX_BODY_BASE64 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(request.bodyBase64))) throw new Error('Private site request body is too large');
      active.set(id, controller);
      timer = setTimeout(() => controller.abort(), 35_000);
      const prepared = runtime.prepare(RuntimeApiEndpoint.PROXY_PRIVATE_SITE_REQUEST, {
        site_name: options.siteName,
        deviceId: options.deviceId,
        employeeId: options.employeeId,
        body: {
          method: request.method as 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS',
          path: contentPath(request.path),
          headers,
          ...(typeof request.bodyBase64 === 'string' ? { bodyBase64: request.bodyBase64 } : {}),
        },
      });
      const response = await options.runtimeFetch(prepared.url, {
        method: prepared.method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        body: JSON.stringify(prepared.body),
      });
      if (!response.ok) throw new Error('Encrypted site access was denied');
      const decoded: unknown = await response.json();
      if (!isRecord(decoded) || typeof decoded.status !== 'number' || !isRecord(decoded.headers) || typeof decoded.bodyBase64 !== 'string' ||
          decoded.bodyBase64.length > MAX_RESPONSE_BASE64) throw new Error('Invalid encrypted site response');
      if (!destroyed && session === ownerSession && port === ownerPort) ownerPort.postMessage({ type: 'aglit-site-response', session: ownerSession, id, response: decoded });
    } catch (error) {
      if (!destroyed && session === ownerSession && port === ownerPort) {
        ownerPort.postMessage({ type: 'aglit-site-response', session: ownerSession, id, error: true });
        report(error);
      }
    } finally {
      if (timer != null) clearTimeout(timer);
      active.delete(id);
    }
  };
  const disconnect = () => {
    if (controller && session) controller.postMessage({ type: 'aglit-site-disconnect', version: 1, session });
    session = '';
    port?.close();
    port = null;
    for (const request of active.values()) request.abort();
    active.clear();
  };
  const connect = async () => {
    if (destroyed) return;
    disconnect();
    controller = navigator.serviceWorker.controller;
    if (!controller || controller.scriptURL !== workerUrl.href) throw new Error('The trusted site worker is not controlling this page');
    session = crypto.randomUUID();
    const navigation = crypto.randomUUID();
    const ownerSession = session;
    const channel = new MessageChannel();
    port = channel.port1;
    const ownerPort = port;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Private site worker did not connect')), 5_000);
      ownerPort.onmessage = event => {
        if (event.data?.type === 'aglit-site-error' && event.data.session === ownerSession) {
          clearTimeout(timer);
          reject(new Error('Private site worker capacity reached'));
          return;
        }
        if (event.data?.type === 'aglit-site-ready' && event.data.version === 1 && event.data.session === ownerSession) {
          clearTimeout(timer);
          resolve();
        } else void handleRequest(event.data, ownerSession, ownerPort);
      };
      ownerPort.start();
      controller!.postMessage({ type: 'aglit-site-connect', version: 1, session: ownerSession, navigation }, [channel.port2]);
    });
    if (destroyed || session !== ownerSession) return;
    const target = new URL(initialPath, window.location.origin);
    target.searchParams.set(PRIVATE_SITE_MARKER, navigation);
    status.hidden = false;
    status.textContent = 'Loading private site…';
    frame.src = target.href;
  };
  const onMessage = (event: MessageEvent) => {
    if (destroyed || event.source !== navigator.serviceWorker.controller || event.data?.type !== 'aglit-site-reconnect' || event.data.version !== 1 || reconnecting) return;
    // A worker restart intentionally loses in-memory client custody. Reconnect
    // the trusted shell and navigate a fresh owned frame; never infer custody.
    if (Date.now() - lastReconnect < 5_000) return;
    lastReconnect = Date.now();
    reconnecting = connect().catch(report).finally(() => { reconnecting = null; });
  };
  const onLoad = () => {
    if (destroyed || !frame.src) return;
    status.hidden = true;
    try {
      const current = new URL(frame.contentWindow!.location.href);
      if (current.origin === window.location.origin && current.searchParams.has(PRIVATE_SITE_MARKER)) {
        current.searchParams.delete(PRIVATE_SITE_MARKER);
        frame.contentWindow!.history.replaceState(null, '', current.pathname + current.search + current.hash);
      }
    } catch { /* Browser isolation must never trigger a network fallback. */ }
  };
  navigator.serviceWorker.addEventListener('message', onMessage);
  frame.addEventListener('load', onLoad);
  const surface: EncryptedSiteSurface = {
    frame,
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect();
      navigator.serviceWorker.removeEventListener('message', onMessage);
      frame.removeEventListener('load', onLoad);
      frame.remove();
      status.remove();
    },
  };
  try {
    await navigator.serviceWorker.register(workerUrl.href, { scope: '/', updateViaCache: 'none' });
    if (navigator.serviceWorker.controller?.scriptURL !== workerUrl.href) await new Promise<void>((resolve, reject) => {
      const change = () => {
        if (navigator.serviceWorker.controller?.scriptURL !== workerUrl.href) return;
        cleanup();
        resolve();
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error('Trusted site worker activation timed out')); }, 10_000);
      const cleanup = () => { clearTimeout(timer); navigator.serviceWorker.removeEventListener('controllerchange', change); };
      navigator.serviceWorker.addEventListener('controllerchange', change);
      change();
    });
    await connect();
    return surface;
  } catch (error) {
    await surface.destroy();
    throw error;
  }
}
