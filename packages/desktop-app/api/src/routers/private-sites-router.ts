import { Router, type Request } from 'express';
import { container } from 'tsyringe';
import { findDeviceHostedSite, type DeviceHostedSiteRoute, type PrivateSiteRequest } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { requireAuthenticatedRemoteChannel } from '../middleware/remote-channel-admission';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { readPrivateSitesRuntimeConfig } from '../services/core/private-sites-runtime-config';

const REQUEST_LIMIT = 10 * 1024 * 1024;
const RESPONSE_LIMIT = 16 * 1024 * 1024;
const REQUEST_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'range', 'if-range', 'if-none-match', 'if-modified-since']);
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
  return {
    method: body.method as PrivateSiteRequest['method'],
    path: body.path,
    headers: body.headers as Record<string, string>,
    ...(typeof body.bodyBase64 === 'string' ? { bodyBase64: body.bodyBase64 } : {}),
  };
}

export async function readBounded(response: globalThis.Response): Promise<Buffer> {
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

/** Mounted only within the existing authenticated encrypted runtime surface.
 * No separate worker signature or plaintext site channel is admitted. */
export function createPrivateSitesRouter(): Router {
  const router = Router();
  router.use(requireAuthenticatedRemoteChannel);
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.post('/:site_name/request', async (req: Request, res) => {
    const remote = req as RemoteAccessRequest & { decryptedBody?: unknown };
    const channel = getAuthenticatedRemoteChannel(req);
    const email = remote.remoteUser?.email?.trim().toLowerCase();
    // The admitted endpoint channel owns the decrypted request and encrypts res.json.
    // A relay signature or a caller-selected email cannot substitute for it.
    if (channel?.kind !== 'viewer' || !remote.encryptionKey || !remote.remoteSession ||
        !email || remote.remoteSession.userEmail.trim().toLowerCase() !== email) {
      return res.status(401).json({ error: 'Authenticated encrypted viewer channel required' });
    }
    const name = req.params.site_name;
    const deviceId = getLocalSessionDeviceId();
    if (Object.keys(req.query).some(key => !['deviceId', 'employeeId'].includes(key)) ||
        req.query.deviceId !== deviceId || typeof req.query.employeeId !== 'string' || !req.query.employeeId) {
      return res.status(400).json({ error: 'Invalid or unknown site routing inputs' });
    }
    const admittedDeviceId = remote.authorizedSessionEventScope?.deviceId;
    if (admittedDeviceId !== deviceId) {
      return res.status(403).json({ error: 'Authorized original device scope required' });
    }
    try {
      const assignment = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId);
      const selectedAgent = remote.employeeId;
      if (!assignment || assignment.deviceId !== deviceId || getLocalSessionDeviceId() !== deviceId ||
          selectedAgent !== assignment.employeeId || req.query.employeeId !== assignment.employeeId) {
        return res.status(403).json({ error: 'Installed employee site scope required' });
      }
    } catch {
      return res.status(503).json({ error: 'Original device employee unavailable' });
    }
    let input: PrivateSiteRequest;
    try { input = validatePrivateSiteRequest(remote.decryptedBody ?? req.body); }
    catch { return res.status(400).json({ error: 'Invalid or unknown site inputs' }); }
    let site: DeviceHostedSiteRoute | undefined;
    try {
      site = typeof name === 'string' ? findDeviceHostedSite(name, deviceId,
        readPrivateSitesRuntimeConfig(container.resolve(FileStorageManager), deviceId)) : undefined;
    } catch { return res.status(503).json({ error: 'Private site configuration unavailable' }); }
    if (!site || getLocalSessionDeviceId() !== deviceId) return res.status(403).json({ error: 'Original device site unavailable' });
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
      if (headers.location) {
        const redirect = new URL(headers.location, target);
        if (redirect.origin !== target.origin) return res.status(403).json({ error: 'External site redirect denied' });
        headers.location = redirect.pathname + redirect.search + redirect.hash;
      }
      // The existing remote-channel responder seals these bytes and metadata together.
      // Server-set cookies and credentials never leave the original local server.
      return res.json({ status: upstream.status, headers, bodyBase64: bytes.toString('base64') });
    } catch { return res.status(503).json({ error: 'Original device site unavailable' }); }
    finally { clearTimeout(timer); res.off('close', disconnected); }
  });
  router.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  return router;
}
