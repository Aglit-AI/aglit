import { createHash, randomBytes, verify } from 'node:crypto';
import path from 'node:path';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { folderSync, type FolderSyncService } from './folder-sync-service';
import { assertProjectRoot, serveProject } from './project-smb-host.cjs';

export type PhoneProjectProof = {device_id:string; expires:number; signature:string};

function phoneProjectEnrollment(storage: FileStorageManager, deviceId: string, ownerId: string) {
  let cached: { sessionId: string; until: number; identity: { publicKey: string; publicKeyFingerprint: string; teamId: string | null } } | undefined;
  return async () => {
    const owner = await currentModelOwner(storage);
    if (owner.ownerId !== ownerId) throw Error('Project account changed');
    if (cached?.sessionId === owner.sessionId && cached.until > Date.now()) return cached.identity;
    // Keep the complete authored OpenAPI route as one literal: the release
    // privacy scan admits only whole declared /users/ routes, never prefixes.
    const route = '/api/users/me/project-devices/:deviceId'.replace(':deviceId', () => encodeURIComponent(deviceId));
    const url = new URL(route, getPublicApiBaseUrl());
    const response = await fetch(url, {
      headers: createBearerAuthHeaders(owner.token), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error('Phone project enrollment unavailable');
    }
    const identity = await response.json() as { deviceId: string; publicKey: string; publicKeyFingerprint: string; teamId: string | null };
    if (identity.deviceId !== deviceId || typeof identity.publicKey !== 'string' || identity.publicKey.length > 8192 ||
        !/^[a-f0-9]{64}$/.test(identity.publicKeyFingerprint) || identity.teamId !== null && typeof identity.teamId !== 'string')
      throw Error('Invalid phone project enrollment');
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Project account changed');
    cached = { sessionId: owner.sessionId, until: Date.now() + 15_000, identity };
    return identity;
  };
}

export async function openProjectShare(storage: FileStorageManager, groupId: string, peerKey: string, platform: string, email: string, phone?: {proof:PhoneProjectProof; token:string}) {
  if (process.platform !== 'darwin' || !['darwin','win32','ios','android'].includes(platform) ||
      !/^[0-9a-f-]{36}$/.test(groupId) || !peerKey) throw Error('Invalid project share request');
  let fingerprint = createHash('sha256').update(Buffer.from(peerKey, 'base64')).digest('hex');
  const service: FolderSyncService = folderSync(storage);
  // Mount admission prepares the local project once. Heartbeats only need the
  // current registry and the originally admitted record, never every replica.
  const initial = await service.account.admission(groupId);
  const sameAccount = (await currentModelOwner(storage)).email === email;
  const readPhone = phone && phoneProjectEnrollment(storage, phone.proof.device_id, initial.record.scope.ownerId);
  if (phone) {
    const {proof,token} = phone;
    const now = Math.floor(Date.now()/1000);
    if (!['ios','android'].includes(platform) || !/^mobile-[a-f0-9-]{36}$/.test(proof.device_id) ||
        !Number.isSafeInteger(proof.expires) || proof.expires < now || proof.expires > now+90 ||
        !/^[A-Za-z0-9+/=]{300,768}$/.test(proof.signature)) throw Error('Invalid phone project proof');
    const device = await readPhone!();
    const digest = createHash('sha256').update(token).digest('hex');
    const message = ['aglit-project-smb-v1',proof.device_id,initial.record.scope.deviceId,groupId,digest,String(proof.expires)].join('\n');
    if (!verify('RSA-SHA256',Buffer.from(message),device.publicKey,Buffer.from(proof.signature,'base64')))
      throw Error('Enrolled phone signature required');
    fingerprint = device.publicKeyFingerprint;
  }
  async function admittedSource({ registry, record }: typeof initial) {
    const group = registry.groups.find(item => item.id === groupId && item.enabled && !item.deleted);
    const phoneIdentity = await readPhone?.();
    const matches = registry.devices.filter(device => device.identity_fingerprint === fingerprint);
    const peer = matches.length === 1 ? matches[0] : undefined;
    const peerId = phone ? phone.proof.device_id : peer?.device_id;
    if (!record.folder.enabled || record.folder.account_group_id !== groupId ||
        record.scope.ownerId !== initial.record.scope.ownerId ||
        !group || !registry.devices.some(device => device.device_id === group.source.device_id &&
          device.identity_fingerprint === group.source.identity_fingerprint) || !peerId || peerId === record.scope.deviceId ||
        record.folder.team_id !== group.team_id ||
        !group.team_id && (!sameAccount || (!phone && !peer?.owned)) ||
        phoneIdentity && phoneIdentity.publicKeyFingerprint !== fingerprint ||
        group.source.device_id !== record.scope.deviceId || group.source.employee_id !== record.employeeId ||
        group.source.folder_id !== record.folder.id || record.folder.role !== 'share' || !record.folder.path ||
        group.team_id && !registry.teams.some(team => team.team_id === group.team_id && team.device_ids.includes(record.scope.deviceId) &&
          (phoneIdentity ? phoneIdentity.teamId === team.team_id : team.device_ids.includes(peerId))))
      throw Error('Project source or requesting device is not enrolled');
    await service.authorize(record.scope);
    return { path: record.folder.path, excludes: [...new Set([...record.folder.excludes, ...group.excludes])] };
  }
  const source = await admittedSource(initial);
  const password = randomBytes(32).toString('hex');
  const user = 'projectmember';
  const devRoot = process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_SOURCE_ROOT;
  const binary = devRoot
    ? path.join(devRoot, 'packages/desktop-app/.build/project-smb', process.arch, 'project-smb')
    : path.join(process.resourcesPath, 'project-smb', 'project-smb');
  // Report a missing folder to the requester now; the share itself starts on claim.
  await assertProjectRoot(source.path);
  const stopped = new AbortController();
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  let host: ReturnType<typeof serveProject> | undefined;
  return {
    user, password, groupId, closed,
    /** Start the share process. Only a claimed tunnel needs one: a requester that timed out
     * or queued never came back for its tunnel, yet each of those had started a process
     * (2026-12-22: about 225 in one second on a busy source). */
    async start(port = 0) {
      stopped.signal.throwIfAborted();
      host ??= serveProject({ binary, root: source.path, share: groupId, user, password, platform,
        excludes: source.excludes, port, signal: stopped.signal });
      const running = await host;
      void running.closed.then(finish, finish);
      return running.port;
    },
    async close() {
      stopped.abort();
      const running = await host?.catch(() => undefined);
      await running?.close();
      finish();
    },
    async assertCurrent() {
      const registry = await service.account.snapshot().catch((error: unknown) => {
        const status = error instanceof Error && 'status' in error ? Number(error.status) : 0;
        const transient = error instanceof Error && (error.name === 'TimeoutError' ||
          (error instanceof TypeError && error.message === 'fetch failed') ||
          [408, 429, 500, 502, 503, 504].includes(status));
        if (!transient) throw error;
        // A failed inventory refresh has not answered whether the device is
        // still enrolled. Retry once and require a fresh answer before admission.
        // Failed builds are evicted. Join the retry for this account instead
        // of forcing a separate catalog rebuild for every open mount.
        return service.account.snapshot();
      });
      const record = await service.engine.registeredFolder(initial.record.employeeId, initial.record.folder.id);
      const current = await admittedSource({ registry, record });
      if (current.path !== source.path || JSON.stringify(current.excludes) !== JSON.stringify(source.excludes))
        throw Error('Project source or sharing policy changed');
    },
  };
}
export type ProjectShareSession = Awaited<ReturnType<typeof openProjectShare>>;
