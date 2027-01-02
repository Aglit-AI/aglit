import path from 'node:path';
import { OfflineWorld, worldGroup } from './offline-world';
import { stat } from 'node:fs/promises';
import { publishDeviceChange } from '../core/device-change-bus';
import { AglitProjectDrive } from './aglit-project-drive.cjs';
import { ensureAglitDrive } from './aglit-drive-discovery.cjs';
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
// Registered project shares used to mount only when someone opened the project, so a mount
// worker that gave up (sleep, network change, account API outage) or an app restart left
// the project path empty until a person reopened it. Keep every enabled share mounted.
const KEEP_MOUNTED_INTERVAL_MS = 60_000;

export class FolderSyncService {
  private readonly offline: OfflineWorld;
  async offlineWorld(employeeId: string, group: string, team?: string) {
    if (group !== worldGroup || !this.keepMountedTimer) return;
    const scope = await this.scope(employeeId, getLocalSessionDeviceId());
    const matches = (await this.engine.records()).filter(({ scope: s, folder: f }) =>
      s.ownerId === scope.ownerId && s.employeeId === employeeId && s.deviceId === scope.deviceId &&
      f.enabled && f.account_group_id === group && f.team_id === team);
    if (matches.length !== 1 || !this.mounts.supports(matches[0])) return;
    const record = matches[0];
    const directory = await this.offline.ready(this.mounts.binding(record));
    const live = this.mounts.status(record);
    return { directory, connected: !!live.directory && !live.failure };
  }
  readonly engineVersion = 'project-smb-v3';
  readonly engine: ProjectShareRegistry;
  readonly mounts: ProjectSmbMounts;
  readonly account: AccountFolderSync;
  readonly drive: AglitProjectDrive;
  private keepMountedTimer?: ReturnType<typeof setInterval>;
  private keepMountedRunning = false;
  constructor(private readonly storage: FileStorageManager) {
    this.offline = new OfflineWorld(storage.userDataPath);
    this.mounts = new ProjectSmbMounts(storage.userDataPath, storage, async binding => {
      // A transport close is not permission to reopen a stale registration.
      const timer = this.keepMountedTimer;
      if (!timer) return;
      const matches = (await this.engine.records()).filter(record => record.folder.enabled &&
        this.mounts.supports(record) && this.mounts.binding(record) === binding);
      if (matches.length !== 1) return;
      const [record] = matches;
      await this.authorize(record.scope);
      if (timer !== this.keepMountedTimer || this.mounts.isOpen(record) || this.mounts.status(record).failure) return;
      await this.mounts.open(record);
    });
    this.drive = new AglitProjectDrive();
    this.engine = new ProjectShareRegistry({ profile: storage.userDataPath, root:this.drive.stateRoot, layout:this.drive, mounts:this.mounts,
      onChange: () => publishDeviceChange('folder-sync'),
      authorize: scope => this.authorize(scope),
    });
    this.account = new AccountFolderSync(storage,this.engine,async()=>{const deviceId=getLocalSessionDeviceId(),installed=await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId);if(!installed)throw Error('Original installed employee identity required');return this.scope(installed.employeeId,deviceId);},this.drive);
    void this.applyPreference().catch(error => console.warn('[Project Sync] Startup paused', error));
  }
  private preferenceGeneration = 0;
  async applyPreference() {
    const generation = ++this.preferenceGeneration;
    const settings = await container.resolve(SystemSettingsService).getSettings();
    if (generation !== this.preferenceGeneration) return;
    if (settings.projectSyncEnabled === false) {
      clearInterval(this.keepMountedTimer);
      this.keepMountedTimer = undefined;
      this.account.stop();
      this.engine.stop();
      const { sshTunnels } = await import('../remote/ssh-tunnel-service');
      await Promise.all([this.mounts.stopAll(), sshTunnels(this.storage).stopProjects()]);
      return;
    }
    if (this.keepMountedTimer) return;
    void ensureAglitDrive().then(result => {
      if (result.status !== 'ready' && result.status !== 'skipped') console.warn('[Aglit Drive] Discovery setup incomplete:', result.status);
    }).catch(() => console.warn('[Aglit Drive] Discovery setup unavailable; synchronization continues'));
    this.engine.start();
    this.account.start(() => this.keepProjectsMounted());
    this.keepMountedTimer = setInterval(() => void this.keepProjectsMounted(), KEEP_MOUNTED_INTERVAL_MS);
    this.keepMountedTimer.unref?.();
  }
  /**
   * Reopen every enabled project share of this device's installed employee that has no
   * mount worker. Background opens never answer a device confirmation: a pending
   * challenge stays cached by ProjectSmbMounts until the person confirms it.
   */
  async keepProjectsMounted(): Promise<void> {
    if (!this.keepMountedTimer || this.keepMountedRunning) return;
    this.keepMountedRunning = true;
    try {
      const deviceId = getLocalSessionDeviceId();
      const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId);
      if (!installed) return;
      const scope = await this.scope(installed.employeeId, deviceId);
      const records = await this.engine.records();
      if (!this.keepMountedTimer) return;
      await this.mounts.reconcileWindows(records, scope);
      if (!this.keepMountedTimer) return;
      for (const record of records) {
        const {folder,scope: s} = record;
        if (s.ownerId !== scope.ownerId || s.deviceId !== scope.deviceId || s.employeeId !== scope.employeeId ||
            !folder.enabled || folder.account_group_id !== worldGroup || !this.mounts.supports(record)) continue;
        const root = this.mounts.status(record).directory;
        if (!root) continue;
        const key = this.mounts.binding(record);
        const target = this.mounts.projectWriteTarget(path.join(root, 'tools', '_local', 'offline-v1', 'revision'));
        if (target?.key !== key) continue;
        void this.offline.refresh(key, root, async () => {
          await this.authorize(scope);
          const {groups} = await this.account.snapshot();
          return !!this.keepMountedTimer && groups.some(g => g.id === worldGroup && g.team_id === folder.team_id &&
            g.enabled && !g.deleted && g.source.device_id === folder.source?.device_id &&
            g.source.employee_id === folder.source?.employee_id && g.source.folder_id === folder.source?.folder_id &&
            g.source.identity_fingerprint === folder.source?.identity_fingerprint) &&
            (await this.engine.records()).some(r => r.folder.enabled && this.mounts.binding(r) === key) &&
            await target.ready();
        }).catch(error => console.warn('[World offline] Refresh deferred', error.message));
      }
      const pending = records.filter(record =>
        record.scope.ownerId === scope.ownerId && record.scope.deviceId === scope.deviceId &&
        record.scope.employeeId === scope.employeeId && record.folder.enabled &&
        this.mounts.supports(record) && (process.platform === 'win32' || !this.mounts.isOpen(record)) &&
        (!this.mounts.status(record).failure || this.mounts.retryNetworkFailure(record)));
      // Revalidate Windows mappings in place. A connected worker can outlive a broken link.
      // open() resolves once mounted; do not hold this pass while a slow share connects.
      for (const record of pending) {
        void this.mounts.open(record).catch(
          error => console.warn('[Project Sync] Remount of ' + record.folder.account_group_id + ' failed: ' + (error?.message || error)));
      }
    } catch (error) {
      console.warn('[Project Sync] Keep-mounted pass skipped: ' + ((error as Error)?.message || error));
    } finally {
      this.keepMountedRunning = false;
    }
  }
  async authorize(scope: FolderSyncScope) {
    const owner = await currentModelOwner(this.storage);
    if (owner.ownerId !== scope.ownerId || getLocalSessionDeviceId() !== scope.deviceId) throw Error('Synchronization owner or original device changed');
    const settings = container.resolve(SystemSettingsService);
    if ((await settings.getSettings()).projectSyncEnabled === false) throw Error('Project Sync is off');
    await settings.admitLocalExecution();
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
    const visible = (await this.engine.list(scope)).filter(folder => folder.team_id === teamId);
    const fingerprint = visible.length ? (await readRemoteDeviceIdentity(this.storage.userDataPath)).fingerprint : undefined;
    const folders = visible.map(folder => ({ ...folder, ...(fingerprint ? { connection: {
      device_id: scope.deviceId, employee_id: scope.employeeId,
      folder_id: folder.id, identity_fingerprint: fingerprint,
    }} : {}) }));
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

export function waitForMacProjectRemount(storage: FileStorageManager, file: string) {
  return registry[registryKey]?.get(storage.userDataPath)?.mounts.waitForMacRemount?.(file);
}

export function folderSync(storage: FileStorageManager): FolderSyncService {
  const services = registry[registryKey] ??= new Map();
  let service = services.get(storage.userDataPath);
  if (service && service.engineVersion !== 'project-smb-v3' && service.engine.activeTransfers === 0) { service.account?.stop(); service.engine.stop(); services.delete(storage.userDataPath); service = undefined; }
  if (!service) { service = new FolderSyncService(storage); services.set(storage.userDataPath, service); }
  return service;
}

export async function hasCurrentWindowsProjectDrive(storage: FileStorageManager, employeeId: string, groupId: string,
  teamId: string | undefined, directory: string, subdirectory = ''): Promise<boolean> {
  return registry[registryKey]?.get(storage.userDataPath)?.mounts.hasWindowsDrive?.(
    employeeId, groupId, teamId, directory, subdirectory) ?? false;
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

export function projectWriteTarget(storage: FileStorageManager, file: string) {
  return registry[registryKey]?.get(storage.userDataPath)?.mounts.projectWriteTarget(file);
}
