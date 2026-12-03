import { stat } from 'node:fs/promises';
import { publishDeviceChange } from '../core/device-change-bus';
import { AglitProjectDrive } from './aglit-project-drive.cjs';
import { ensureAglitDrive } from './aglit-drive-discovery.cjs';
import { managementRecords } from './folder-sync-management.cjs';
import { AccountFolderSync } from './account-folder-sync';
import { container } from 'tsyringe';
import type { RuntimeApi } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { ProjectSmbMounts } from './project-smb-mounts';
import { ProjectShareRegistry, type FolderSyncScope } from './project-share-registry.cjs';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { SystemSettingsService } from '../system-settings-service';
import { hasHiddenProjectMarker, isHiddenProjectName, nativeHiddenProjectPaths } from '../chat/project-visibility';

// Keep one supervisor per original runtime profile across API/HMR reloads.
const registryKey = Symbol.for('aglit.folder-sync.supervisors.v1');
const registry = globalThis as typeof globalThis & { [registryKey]?: Map<string, FolderSyncService> };

export class FolderSyncService {
  readonly engineVersion = 'project-smb-v3';
  readonly engine: ProjectShareRegistry;
  readonly mounts: ProjectSmbMounts;
  readonly account: AccountFolderSync;
  readonly drive: AglitProjectDrive;
  constructor(private readonly storage: FileStorageManager) {
    this.mounts = new ProjectSmbMounts(storage.userDataPath, storage);
    this.drive = new AglitProjectDrive();
    this.engine = new ProjectShareRegistry({ profile: storage.userDataPath, root:this.drive.stateRoot, layout:this.drive, mounts:this.mounts,
      onChange: () => publishDeviceChange('folder-sync'),
      authorize: scope => this.authorize(scope),
    });
    this.account = new AccountFolderSync(storage,this.engine,async()=>{const deviceId=getLocalSessionDeviceId(),installed=await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId);if(!installed)throw Error('Original installed employee identity required');return this.scope(installed.employeeId,deviceId);},this.drive);
    void ensureAglitDrive().then(result => {
      if (result.status !== 'ready' && result.status !== 'skipped') console.warn('[Aglit Drive] Discovery setup incomplete:', result.status);
    }).catch(() => console.warn('[Aglit Drive] Discovery setup unavailable; synchronization continues'));
    this.engine.start();
    this.account.start();
  }
  async authorize(scope: FolderSyncScope) {
    const owner = await currentModelOwner(this.storage);
    if (owner.ownerId !== scope.ownerId || getLocalSessionDeviceId() !== scope.deviceId) throw Error('Synchronization owner or original device changed');
    await container.resolve(SystemSettingsService).admitLocalExecution();
    const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(scope.deviceId);
    if (!installed || installed.employeeId !== scope.employeeId)
      throw Error('Original installed employee identity required');
  }
  async scope(employeeId: string, deviceId: string): Promise<FolderSyncScope> {
    const owner = await currentModelOwner(this.storage);
    const scope = { employeeId, deviceId, ownerId: owner.ownerId };
    await this.authorize(scope); return scope;
  }
  async configure(scope: FolderSyncScope, folders: RuntimeApi.FolderSyncFolder[], teamId?: string) {
    await this.account.configure(scope,folders,teamId);
  }
  async list(scope: FolderSyncScope, teamId?: string): Promise<RuntimeApi.FolderSyncSettings> {
    const records = managementRecords(await this.engine.records(), scope, teamId);
    const folders: RuntimeApi.FolderSyncFolderView[] = [];
    const fingerprint = records.length ? (await readRemoteDeviceIdentity(this.storage.userDataPath)).fingerprint : undefined;
    const seen = new Set<string>();
    for (const record of records) {
      const key = JSON.stringify(record.scope);
      if (seen.has(key)) continue;
      seen.add(key);
      const visible = records.filter(candidate => JSON.stringify(candidate.scope) === key);
      for (const folder of await this.engine.list(record.scope)) {
        if (!visible.some(candidate => candidate.folder.id === folder.id &&
            candidate.folder.account_group_id === folder.account_group_id && candidate.folder.team_id === folder.team_id)) continue;
        folders.push({...folder, ...(fingerprint ? {connection: {
          device_id:record.scope.deviceId, employee_id:record.scope.employeeId,
          folder_id:folder.id, identity_fingerprint:fingerprint,
        }} : {})});
      }
    }
    const sources = folders.filter(folder => folder.role === 'share').map(folder => folder.local_path);
    const hiddenPaths = await nativeHiddenProjectPaths(sources);
    const projectViews = await Promise.all(folders.map(async folder => {
      const name = folder.local_path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
      let hidden = isHiddenProjectName(folder.name) || isHiddenProjectName(name);
      if (folder.role === 'share' && !hidden) {
        // Keep a removed source in sync settings so its owner can rebind it.
        const unavailable = await stat(folder.local_path).then(
          info => !info.isDirectory(),
          error => error.code === 'ENOENT' || error.code === 'ENOTDIR',
        );
        hidden = unavailable || hiddenPaths.has(folder.local_path) || await hasHiddenProjectMarker(folder.local_path);
      }
      return hidden ? { ...folder, picker_hidden: true } : folder;
    }));
    return {employee_id:scope.employeeId, folders:projectViews,
      ...(this.account.error ? {account_error:this.account.error.slice(0,512)} : {})};
  }
}

export function folderSync(storage: FileStorageManager): FolderSyncService {
  const services = registry[registryKey] ??= new Map();
  let service = services.get(storage.userDataPath);
  if (service && service.engineVersion !== 'project-smb-v3' && service.engine.activeTransfers === 0) { service.account?.stop(); service.engine.stop(); services.delete(storage.userDataPath); service = undefined; }
  if (!service) { service = new FolderSyncService(storage); services.set(storage.userDataPath, service); }
  return service;
}

export function hasCurrentWindowsProjectDrive(storage: FileStorageManager, employeeId: string, groupId: string,
  teamId: string | undefined, directory: string): boolean {
  return registry[registryKey]?.get(storage.userDataPath)?.mounts.hasWindowsDrive?.(employeeId, groupId, teamId, directory) ?? false;
}

/** Native source replacement must not interrupt the engine carrying its update. */
/** Native owner update admission pauses new transfers while existing frames drain. */
export function pauseFolderSyncForUpdate(profile: string): void {
  registry[registryKey]?.get(profile)?.engine.pauseForUpdate();
}

export function activeFolderSyncTransfers(profile: string): number {
  const service = registry[registryKey]?.get(profile);
  return service?.engine.activeTransfers ?? 0;
}
