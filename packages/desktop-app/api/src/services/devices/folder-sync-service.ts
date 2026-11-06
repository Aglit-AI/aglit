import { managementRecords, folderWorkspace } from './folder-sync-management.cjs';
import { AccountFolderSync } from './account-folder-sync';
import { container } from 'tsyringe';
import type { RuntimeApi } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { FolderSyncCore, type FolderSyncScope } from './folder-sync-core.cjs';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import { SystemSettingsService } from '../system-settings-service';
import { AgentManagementService } from '../agent/agent-management-service';

// Keep one supervisor per original runtime profile across API/HMR reloads.
const registryKey = Symbol.for('aglit.folder-sync.supervisors.v1');
const registry = globalThis as typeof globalThis & { [registryKey]?: Map<string, FolderSyncService> };

export class FolderSyncService {
  readonly engineVersion = 'automerge-account-disk-v11';
  readonly engine: FolderSyncCore;
  readonly account: AccountFolderSync;
  private inventory?: { ownerId: string; sessionId: string; expires: number; devices: Set<string> };
  constructor(private readonly storage: FileStorageManager) {
    if (process.env.AGLIT_FOLDER_SYNC_PAUSED === '1') throw Error('Folder synchronization is paused for migration (AGLIT_FOLDER_SYNC_PAUSED=1)');
    this.engine = new FolderSyncCore({ profile: storage.userDataPath,
      authorize: scope => this.authorize(scope),
      connection: async (scope, folderId) => ({ device_id: scope.deviceId, employee_id: scope.employeeId, folder_id: folderId,
        identity_fingerprint: (await readRemoteDeviceIdentity(storage.userDataPath)).fingerprint, ...(scope.workspaceId ? { workspace_id: scope.workspaceId } : {}) }),
      request: async (record, _operation, input, authentication) => {
        if(record.folder.account_group_id)return this.account.request(record,input);
        const source = record.folder.source;
        if (!source) throw Error('Source connection is missing');
        const response = await requestPrivateDevice({
          endpoint: source, origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(),
          routeParameters: { employeeId: source.employee_id, ...(source.workspace_id ? { workspaceId: source.workspace_id } : {}) },
          identity: async () => { await this.authorize(record.scope); return currentModelOwner(storage); },
          assertDevice: async deviceId => {
            const owner = await currentModelOwner(storage), client = createDesktopPublicApiClient();
            if (this.inventory?.ownerId === owner.ownerId && this.inventory.sessionId === owner.sessionId && this.inventory.expires > Date.now()) {
              if (!this.inventory.devices.has(deviceId)) throw Error('Source computer is not authorized');
              return;
            }
            const inventory = await fetch(client.resolveUrl('/users/me/devices', {}), {
              headers: createBearerAuthHeaders(owner.token), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
            });
            if (!inventory.ok) throw Error('Authorized source computer inventory is unavailable');
            const reader = inventory.body?.getReader(); if (!reader) throw Error('Source inventory is unavailable');
            const chunks: Uint8Array[] = []; let size = 0;
            try { for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength;
              if (size > 4 * 1024 * 1024) throw Error('Source inventory exceeds limits'); chunks.push(next.value); } }
            finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (!Array.isArray(data.devices)) throw Error('Invalid source inventory');
            const current = await currentModelOwner(storage);
            if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Synchronization account changed');
            const devices = new Set<string>(data.devices.filter((device: { deviceId: string; enabled?: boolean; localOnly?: boolean; registrationType?: string }) =>
              typeof device.deviceId === 'string' && device.enabled !== false && !device.localOnly && device.registrationType === 'personal')
              .map((device: { deviceId: string }) => device.deviceId));
            this.inventory = { ownerId: owner.ownerId, sessionId: owner.sessionId, expires: Date.now() + 5000, devices };
            if (!devices.has(deviceId)) throw Error('Source must be an authorized personal computer on the same account');
          },
        }, 'exchangeFolderSync', input, AbortSignal.timeout(60000), authentication);
        const reader = response.body?.getReader(); if (!reader) throw Error('Missing source response');
        let size = 0; const chunks: Uint8Array[] = [];
        try { for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength;
          if (size > 512 * 1024) throw Error('Source response exceeds synchronization limits'); chunks.push(next.value); } }
        finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!response.ok) throw Error(typeof result.error === 'string' && /budget/i.test(result.error)
          ? 'Source daily transfer budget reached; resumes tomorrow' : 'Source denied folder synchronization');
        return result;
      },
    });
    this.account = new AccountFolderSync(storage,this.engine,()=>this.scope('root-agent',getLocalSessionDeviceId()));
    this.engine.start();
    this.account.start();
  }
  async authorize(scope: FolderSyncScope) {
    const owner = await currentModelOwner(this.storage);
    if (owner.ownerId !== scope.ownerId || getLocalSessionDeviceId() !== scope.deviceId) throw Error('Synchronization owner or original device changed');
    await container.resolve(SystemSettingsService).admitLocalExecution();
    if (scope.workspaceId) {
      const assignments = await getManagedWorkspaceDeviceAssignments(this.storage, scope.workspaceId);
      if (!assignments.some(assignment => assignment.employeeId === scope.employeeId && assignment.primaryLaptopDeviceId === scope.deviceId))
        throw Error('Employee assignment changed');
    } else if (!await container.resolve(AgentManagementService).getAgent(scope.employeeId, { skipProviderHydration: true })) {
      throw Error('Local employee is unavailable');
    }
  }
  async scope(employeeId: string, deviceId: string, workspaceId?: string): Promise<FolderSyncScope> {
    const owner = await currentModelOwner(this.storage);
    if (workspaceId) {
      const assignments = await getManagedWorkspaceDeviceAssignments(this.storage, workspaceId);
      const assignment = assignments.find(value => value.employeeId === employeeId && value.primaryLaptopDeviceId === deviceId);
      if (!assignment) throw Error('Original employee assignment required');
    }
    const scope = {  employeeId, deviceId, ownerId: owner.ownerId, ...(workspaceId ? { workspaceId } : {}) };
    await this.authorize(scope); return scope;
  }
  async configure(scope: FolderSyncScope, folders: RuntimeApi.FolderSyncFolder[]) {
    await this.account.configure(scope,folders);
  }
  async list(scope: FolderSyncScope): Promise<RuntimeApi.FolderSyncSettings> {
    const records = managementRecords(await this.engine.records(), scope);
    const folders: RuntimeApi.FolderSyncFolderView[] = [];
    const seen = new Set<string>();
    for (const record of records) {
      const key = JSON.stringify(record.scope);
      if (seen.has(key)) continue;
      seen.add(key);
      const listed = await this.engine.list(record.scope);
      folders.push(...listed.filter(folder => records.some(candidate => candidate.folder.id === folder.id &&
        (candidate.folder.role === 'share' ? candidate.folder.path : this.engine.locations(candidate.employeeId, candidate.folder.id).source) === folder.local_path)));
    }
    const fingerprint = folders.length > 0 ? (await readRemoteDeviceIdentity(this.storage.userDataPath)).fingerprint : undefined;
    return { employee_id: scope.employeeId, ...(this.account.error ? { account_error: this.account.error.slice(0,512) } : {}), folders: folders.map(folder => {
      const record = records.find(record => record.scope.ownerId === scope.ownerId && record.scope.employeeId === scope.employeeId &&
        record.folder.id === folder.id && (record.folder.role === 'share' ? record.folder.path : this.engine.locations(record.employeeId, folder.id).source) === folder.local_path);
      if (!record) throw Error('Folder configuration changed; refresh synced folders');
      return { ...folder, ...(fingerprint ? { connection: { device_id: record.scope.deviceId, employee_id: record.scope.employeeId, folder_id: folder.id, identity_fingerprint: fingerprint,
        ...(folderWorkspace(record) ? { workspace_id: folderWorkspace(record) } : {}),
      } } : {}) };
    }) };
  }
}

export function folderSync(storage: FileStorageManager) {
  const services = registry[registryKey] ??= new Map();
  if (process.env.AGLIT_FOLDER_SYNC_PAUSED === '1') {
    const active = services.get(storage.userDataPath);
    if (active) { active.account.stop(); active.engine.stop(); services.delete(storage.userDataPath); }
    throw Error('Folder synchronization is paused for migration (AGLIT_FOLDER_SYNC_PAUSED=1)');
  }
  let service = services.get(storage.userDataPath);
  if (service && service.engineVersion !== 'automerge-account-disk-v11') { service.account?.stop(); service.engine.stop(); services.delete(storage.userDataPath); service = undefined; }
  if (!service) { service = new FolderSyncService(storage); services.set(storage.userDataPath, service); }
  return service;
}
