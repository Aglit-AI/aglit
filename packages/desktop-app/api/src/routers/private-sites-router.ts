import { Router, type Request } from 'express';
import { findDeviceHostedSite, type PrivateSiteRequest } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '../services/chat/session-config-utils';
import { verifyRemoteWorkerIdentity } from '../utils/remote-worker-identity';

const REQUEST_LIMIT = 10 * 1024 * 1024;
const RESPONSE_LIMIT = 16 * 1024 * 1024;
const REQUEST_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'cookie']);
const RESPONSE_HEADERS = new Set(['content-type', 'content-disposition', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'location']);
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

/** Closed envelope is validated before the original device's loopback server is contacted. */
export function validatePrivateSiteRequest(value: unknown): PrivateSiteRequest {
  const body = value as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['method', 'path', 'headers', 'bodyBase64'].includes(key)) ||
      typeof body.method !== 'string' || !METHODS.has(body.method) ||
      typeof body.path !== 'string' || body.path.length > 8192 ||
      !body.path.startsWith('/') || body.path.startsWith('//') || /[\\\r\n\0#]/.test(body.path) ||
      !body.headers || typeof body.headers !== 'object' || Array.isArray(body.headers) ||
      Object.keys(body.headers).length > 20 ||
      Object.entries(body.headers).some(([key, val]) => !REQUEST_HEADERS.has(key) || typeof val !== 'string' || val.length > 8192 || /[\r\n\0]/.test(val)) ||
      (body.bodyBase64 !== undefined && (typeof body.bodyBase64 !== 'string' ||
        body.bodyBase64.length > Math.ceil(REQUEST_LIMIT / 3) * 4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.bodyBase64))) ||
      (['GET', 'HEAD'].includes(body.method) && Boolean(body.bodyBase64))) throw new Error('Invalid or unknown site inputs');
  const path = new URL(body.path, 'http://127.0.0.1');
  const decodedPath = decodeURIComponent(path.pathname);
  if (path.origin !== 'http://127.0.0.1' || decodedPath === '/_aglit' || decodedPath.startsWith('/_aglit/') ||
      decodedPath === '/_sites' || decodedPath.startsWith('/_sites/') || decodedPath === '/remote-access/api' ||
      decodedPath.startsWith('/remote-access/api/')) throw new Error('Reserved site path');
  if (Buffer.from((body.bodyBase64 as string) ?? '', 'base64').byteLength > REQUEST_LIMIT) throw new Error('Site request too large');
  return body as PrivateSiteRequest;
}

async function readBounded(response: globalThis.Response): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > RESPONSE_LIMIT) { await reader.cancel(); throw new Error('Site response too large'); }
      chunks.push(Buffer.from(part.value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, bytes);
}

/** A separate, narrow capability: never admits access to ordinary runtime/SDK routes. */
export function createPrivateSitesRouter(): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.post('/:site_name/request', async (req: Request, res) => {
    const name = req.params.site_name;
    const deviceId = getLocalSessionDeviceId();
    const site = typeof name === 'string' ? findDeviceHostedSite(name, deviceId) : undefined;
    const email = typeof req.headers['x-aglit-user-email'] === 'string' ? req.headers['x-aglit-user-email'] : '';
    if (!site || !email || email !== email.trim().toLowerCase() ||
        !verifyRemoteWorkerIdentity(req, { email, userId: `${deviceId}:${site.name}`, authMode: 'private-site' }).ok) {
      return res.status(403).json({ error: 'Private site capability required' });
    }
    let input: PrivateSiteRequest;
    try { input = validatePrivateSiteRequest(req.body); }
    catch { return res.status(400).json({ error: 'Invalid or unknown site inputs' }); }
    if (!Number.isInteger(site.port) || site.port < 1024 || site.port > 65535) return res.status(503).json({ error: 'Site unavailable' });
    const target = new URL(input.path, `http://127.0.0.1:${site.port}`);
    const cancellation = new AbortController();
    const timer = setTimeout(() => cancellation.abort(), 30_000);
    const disconnected = () => { if (!res.writableEnded) cancellation.abort(); };
    res.once('close', disconnected);
    try {
      const upstream = await fetch(target, {
        method: input.method, headers: input.headers,
        ...(input.bodyBase64 ? { body: Buffer.from(input.bodyBase64, 'base64') } : {}),
        redirect: 'manual', signal: cancellation.signal,
      });
      const bytes = await readBounded(upstream);
      const headers: Record<string, string> = {};
      upstream.headers.forEach((value, key) => { if (RESPONSE_HEADERS.has(key)) headers[key] = value; });
      // This v1 transport deliberately never forwards server-set cookies or credentials.
      return res.json({ status: upstream.status, headers, bodyBase64: bytes.toString('base64') });
    } catch { return res.status(503).json({ error: 'Original device site unavailable' }); }
    finally { clearTimeout(timer); res.off('close', disconnected); }
  });
  router.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  return router;
}
