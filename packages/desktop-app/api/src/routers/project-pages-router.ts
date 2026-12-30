import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import { container } from 'tsyringe';
import type { RuntimeApi } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { requireAuthenticatedRemoteChannel } from '../middleware/remote-channel-admission';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { checkTeamEmailAccess } from '../services/auth/team-email-access';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { folderSync } from '../services/devices/folder-sync-service';
import { exchangeProjectControl } from '../services/provider/project-page-control';
import { localPageId, localPagePort, readProjectSurface, surfaceUrls } from '../services/provider/project-surface';
import { currentModelOwner } from '../services/provider/user-model-connections';
import { currentEnrollmentTeam } from '../services/remote/team-enrollment-trust';
import { readBounded, validatePrivateSiteRequest } from './private-sites-router';

/** The local server must send this. Without it a project file could point Aglit at any service on the computer. */
const OPT_IN_HEADER = 'aglit-page';
const RESPONSE_HEADERS = new Set(['content-type', 'content-disposition', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'location']);
/** One page load makes hundreds of reads; the Public API still checks team access on each of them. */
const ACCESS_TTL_MS = 30_000;
const allowed = new Map<string, { directory: string; until: number }>();

/** The project folder behind a page, only for the computer's owner or a current member of the project's team. */
async function pageDirectory(storage: FileStorageManager, email: string, employeeId: string, deviceId: string, pageId: string): Promise<string | null> {
  const owner = await currentModelOwner(storage);
  const key = [owner.ownerId, email, employeeId, pageId].join('\0');
  const known = allowed.get(key);
  if (known && known.until > Date.now()) return known.directory;
  allowed.delete(key);
  const isOwner = email === owner.email;
  if (!isOwner && !await checkTeamEmailAccess(storage, email).catch(() => false)) return null;
  const team = await currentEnrollmentTeam(storage, deviceId, 'required').catch(() => null);
  if (!isOwner && !team) return null;
  const sync = folderSync(storage);
  const scope = await sync.scope(employeeId, deviceId);
  const personalTeam = `personal:${createHash('sha256').update(owner.ownerId).digest('hex')}`;
  const teams = isOwner ? [...new Set([undefined, personalTeam, team?.teamId])] : [team!.teamId];
  const listings: Array<{ folders: RuntimeApi.FolderSyncFolderView[] }> = await Promise.all(teams.map(id => sync.list(scope, id)));
  const folders = listings.flatMap(list => list.folders)
    .filter(folder => isOwner || folder.team_id === team!.teamId);
  // A follower only mounts the files. The page runs on the source computer.
  const folder = folders.find(item => item.role === 'share' && item.enabled && localPageId(deviceId, item.local_path) === pageId);
  if (!folder) return null;
  if (allowed.size >= 256) allowed.clear();
  allowed.set(key, { directory: folder.local_path, until: Date.now() + ACCESS_TTL_MS });
  return folder.local_path;
}

/** Reads one file or page from the project's own server on this computer. */
export async function readLocalPage(port: number, input: { method: string; path: string; headers: Record<string, string> }, signal: AbortSignal) {
  // By name, so servers listening only on the IPv6 loopback answer too.
  const target = new URL(input.path, `http://localhost:${port}`);
  const upstream = await fetch(target, { method: input.method, headers: input.headers, redirect: 'manual', signal });
  if (upstream.headers.get(OPT_IN_HEADER)?.trim().toLowerCase() !== 'allow') {
    await upstream.body?.cancel();
    return null;
  }
  const bytes = await readBounded(upstream);
  const headers: Record<string, string> = {};
  upstream.headers.forEach((value, name) => { if (RESPONSE_HEADERS.has(name)) headers[name] = value; });
  if (headers.location) {
    const redirect = new URL(headers.location, target);
    if (redirect.origin !== target.origin) return null;
    headers.location = redirect.pathname + redirect.search + redirect.hash;
  }
  return { status: upstream.status, headers, bodyBase64: bytes.toString('base64') };
}

export function createProjectPagesRouter(): Router {
  const router = Router();
  router.use(requireAuthenticatedRemoteChannel);
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.post('/:page_id/request', async (req: Request, res) => {
    const remote = req as RemoteAccessRequest & { decryptedBody?: unknown };
    const email = remote.remoteUser?.email?.trim().toLowerCase();
    if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !remote.encryptionKey || !remote.remoteSession ||
        !email || remote.remoteSession.userEmail.trim().toLowerCase() !== email) {
      return res.status(401).json({ error: 'Authenticated encrypted viewer channel required' });
    }
    const pageId = req.params.page_id;
    const deviceId = getLocalSessionDeviceId();
    const employeeId = req.query.employeeId;
    if (typeof pageId !== 'string' || !/^[a-f0-9]{32}$/.test(pageId) || req.query.deviceId !== deviceId ||
        typeof employeeId !== 'string' || !employeeId || Object.keys(req.query).some(key => !['deviceId', 'employeeId'].includes(key))) {
      return res.status(400).json({ error: 'Invalid project page request' });
    }
    let input: ReturnType<typeof validatePrivateSiteRequest>;
    let control: unknown;
    try {
      const body = { ...(remote.decryptedBody ?? req.body) };
      control = body.control;
      delete body.control;
      input = validatePrivateSiteRequest(body);
      if (!['GET', 'HEAD'].includes(input.method)) throw Error('Project pages are read only');
    } catch { return res.status(400).json({ error: 'Invalid project page request' }); }
    const refuse = (status: number, error: string, reason: string) => {
      console.warn(`[project-pages] ${pageId} ${status}: ${reason}`);
      return res.status(status).json({ error });
    };
    const cancellation = new AbortController();
    const timer = setTimeout(() => cancellation.abort(), 30_000);
    const disconnected = () => { if (!res.writableEnded) cancellation.abort(); };
    res.once('close', disconnected);
    try {
      const assignment = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId);
      if (remote.authorizedSessionEventScope?.deviceId !== deviceId || assignment?.deviceId !== deviceId ||
          assignment.employeeId !== employeeId || remote.employeeId !== employeeId) {
        return refuse(403, 'This page is not available on this computer.', 'computer or employee scope');
      }
      const directory = await pageDirectory(container.resolve(FileStorageManager), email, employeeId, deviceId, pageId);
      const surface = directory ? await readProjectSurface(directory) : null;
      const port = surface ? surfaceUrls(surface).map(localPagePort).find(value => value !== null) : undefined;
      if (!surface) return refuse(403, 'This page is not available on this computer.', 'no project surface');
      // Only the outer Console can send control. The file relay copies method, path and headers only.
      if (control !== undefined) {
        const owner = await currentModelOwner(container.resolve(FileStorageManager));
        if (email !== owner.email || input.path !== '/' || input.method !== 'HEAD') {
          return res.status(403).json({ error: 'Owner viewer required' });
        }
        try {
          const command = await exchangeProjectControl(employeeId, pageId, control);
          return res.json({ status: 200, headers: {}, bodyBase64: Buffer.from(JSON.stringify(command)).toString('base64') });
        } catch {
          return res.status(409).json({ error: 'Invalid or conflicting project viewer' });
        }
      }
      if (!port) return refuse(403, 'This page is not available on this computer.', directory ? 'no localhost page configured' : 'no access or not the source computer');
      const answer = await readLocalPage(port, input, cancellation.signal);
      if (!answer) return refuse(403, 'The project server must send "Aglit-Page: allow".', `port ${port} did not opt in`);
      return res.json(answer);
    } catch (error) {
      return refuse(503, 'The project server did not answer.', error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
      res.off('close', disconnected);
    }
  });
  router.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  return router;
}
