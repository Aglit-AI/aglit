import { createHash, randomBytes, verify } from 'node:crypto';
import path from 'node:path';
import type { FileStorageManager } from '../core/file-storage-manager';
import { folderSync, type FolderSyncService } from './folder-sync-service';
import { serveProject } from './project-smb-host.cjs';

export type PhoneProjectProof = {device_id:string; expires:number; signature:string};

export async function openProjectShare(storage: FileStorageManager, groupId: string, peerKey: string, platform: string, phone?: {proof:PhoneProjectProof; token:string}) {
  if (process.platform !== 'darwin' || !['darwin','win32','ios','android'].includes(platform) ||
      !/^[0-9a-f-]{36}$/.test(groupId) || !peerKey) throw Error('Invalid project share request');
  let fingerprint = createHash('sha256').update(Buffer.from(peerKey, 'base64')).digest('hex');
  const service: FolderSyncService = folderSync(storage);
  // Mount admission prepares the local project once. Heartbeats only need the
  // current registry and the originally admitted record, never every replica.
  const initial = await service.account.admission(groupId);
  if (phone) {
    const {proof,token} = phone;
    const now = Math.floor(Date.now()/1000);
    if (!['ios','android'].includes(platform) || !/^mobile-[a-f0-9-]{36}$/.test(proof.device_id) ||
        !Number.isSafeInteger(proof.expires) || proof.expires < now || proof.expires > now+90 ||
        !/^[A-Za-z0-9+/=]{300,768}$/.test(proof.signature)) throw Error('Invalid phone project proof');
    const registry = await service.account.snapshot(true);
    const device = registry.devices.find(row=>row.device_id === proof.device_id);
    const digest = createHash('sha256').update(token).digest('hex');
    const message = ['aglit-project-smb-v1',proof.device_id,initial.record.scope.deviceId,groupId,digest,String(proof.expires)].join('\n');
    if (!device || !verify('RSA-SHA256',Buffer.from(message),device.public_key,Buffer.from(proof.signature,'base64')))
      throw Error('Enrolled phone signature required');
    fingerprint = device.identity_fingerprint;
    initial.registry = registry;
  }
  async function admittedSource({ registry, record }: typeof initial) {
    const group = registry.groups.find(item => item.id === groupId && item.enabled && !item.deleted);
    const peer = registry.devices.find(device => device.identity_fingerprint === fingerprint && (!phone || device.device_id === phone.proof.device_id));
    if (!record.folder.enabled || record.folder.account_group_id !== groupId ||
        record.scope.ownerId !== initial.record.scope.ownerId ||
        !group || !registry.devices.some(device => device.device_id === group.source.device_id &&
          device.identity_fingerprint === group.source.identity_fingerprint) || !peer || peer.device_id === record.scope.deviceId ||
        group.source.device_id !== record.scope.deviceId || group.source.employee_id !== record.employeeId ||
        group.source.folder_id !== record.folder.id || record.folder.role !== 'share' || !record.folder.path ||
        group.team_id && !registry.teams.some(team => team.team_id === group.team_id && team.device_ids.includes(peer.device_id) && team.device_ids.includes(record.scope.deviceId)))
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
  const host = await serveProject({ binary, root: source.path, share: groupId, user, password, platform, excludes: source.excludes });
  return {
    port: host.port, user, password, groupId,
    close: host.close, closed: host.closed,
    async assertCurrent() {
      const [registry, record] = await Promise.all([
        service.account.snapshot(),
        service.engine.registeredFolder(initial.record.employeeId, initial.record.folder.id),
      ]);
      const current = await admittedSource({ registry, record });
      if (current.path !== source.path || JSON.stringify(current.excludes) !== JSON.stringify(source.excludes))
        throw Error('Project source or sharing policy changed');
    },
  };
}
export type ProjectShareSession = Awaited<ReturnType<typeof openProjectShare>>;
