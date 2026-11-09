/// <reference path="./mobile-folder-sync-engine.d.ts" />
import { useEffect } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { getMobileComputersBridge } from '../../../host-setup-shared/src/contracts/mobile-computers';
import { getRuntimeAPI } from '../api/runtime-api';
import { readVerifiedDeviceFingerprint } from '../api/verified-device-identity';
import { isMobileNativeRuntimeView, mobileNativeRuntimeEmployeeId, isPrivateNativeRuntimeView } from '../api/private-native-runtime';
import { getRemoteDeviceId } from '../config/api';
import { getRemoteUserEmail } from '../config/api-auth-storage';
import type { MobileFolderSyncEngine, MobileFolderSyncRecord, MobileFolderSyncScope } from 'virtual:aglit-mobile-folder-sync';

type Folder = RuntimeApi.FolderSyncFolderView;
type PhoneFolder = RuntimeApi.FolderSyncFolder;
let service: Promise<PhoneSync> | undefined;
let resetting: Promise<void> = Promise.resolve();
const events = new EventTarget();
export type PhoneSyncChange = { employeeId: string; folders: RuntimeApi.FolderSyncFolderView[] };
export const subscribePhoneSync = (listener: (change?: PhoneSyncChange) => void) => {
  const receive = (event: Event) => listener((event as CustomEvent<PhoneSyncChange>).detail);
  events.addEventListener('change', receive); return () => events.removeEventListener('change', receive);
};
export const phoneSyncAvailable = () => Boolean(getMobileComputersBridge()?.syncStorage && (!isPrivateNativeRuntimeView() || isMobileNativeRuntimeView()));
function remote() {
  const deviceId = getRemoteDeviceId(), email = getRemoteUserEmail()?.trim().toLowerCase();
  const fingerprint = deviceId && email ? readVerifiedDeviceFingerprint(deviceId, JSON.stringify([email, deviceId])) : null;
  if (!deviceId || !email || !fingerprint || isPrivateNativeRuntimeView()) throw Error('Connect to your verified computer to synchronize its folders');
  return { deviceId, email, fingerprint };
}
const foreground = () => document.visibilityState !== 'hidden' && (window as Window & { __AGLIT_MOBILE_APP_STATE__?: string }).__AGLIT_MOBILE_APP_STATE__ === 'active';
function scoped(folder: PhoneFolder) { return isMobileNativeRuntimeView() ? !!folder.source : folder.source?.device_id === getRemoteDeviceId(); }
function knownProject(folders: PhoneFolder[], folder: Folder) {
  const connection = folder.connection;
  return Boolean(connection && folders.some(item => folder.account_group_id && item.account_group_id === folder.account_group_id ||
    item.source?.device_id === connection.device_id && item.source.folder_id === folder.id &&
    item.source.employee_id === connection.employee_id && item.source.identity_fingerprint === connection.identity_fingerprint && item.team_id === folder.team_id));
}
class PhoneSync {
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: Promise<void>;
  private closed = false;
  private configurationQueue: Promise<void> = Promise.resolve();
  private transferJobs = new Map<string, Promise<void>>();
  private transferCursor = 0;
  private rerunRequested = false;
  private scheduledAt = 0;
  private constructor(readonly engine: MobileFolderSyncEngine, readonly ownerId: string, readonly deviceId: string, readonly bridge: NonNullable<ReturnType<typeof getMobileComputersBridge>>, private readonly revoke: () => void) {}
  static async open() {
    const bridge = getMobileComputersBridge();
    if (!bridge?.syncStorage) throw Error('Update the phone app to enable file synchronization');
    const native = isMobileNativeRuntimeView();
    const account = native ? null : remote().email;
    const binding = await bridge.syncStorage({ method: 'binding' }) as { ownerId: string; deviceId: string; profile: string };
    if (!binding || typeof binding.ownerId !== 'string' || typeof binding.deviceId !== 'string' || typeof binding.profile !== 'string') throw Error('Phone storage unavailable');
    const { createMobileFolderSyncEngine } = await import('virtual:aglit-mobile-folder-sync');
    let valid = true;
    const current = () => { if (!valid || getMobileComputersBridge() !== bridge || isMobileNativeRuntimeView() !== native || !native && getRemoteUserEmail()?.trim().toLowerCase() !== account) throw Error('Mobile account changed'); };
    const engine = await createMobileFolderSyncEngine({ profile: binding.profile,
      storage: async input => { current(); const result = await bridge.syncStorage!(input); current(); return result; },
      authorize: async scope => { current(); if (scope.ownerId !== binding.ownerId || scope.deviceId !== binding.deviceId) throw Error('Foreign phone storage denied'); },
      request: async (record, _operation, input) => {
        current(); const peer = record.folder.source;
        if (native) {
          if (!peer) throw Error('Verified project source required');
          const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.EXCHANGE_FOLDER_SYNC, {
            input:{employeeId:peer.employee_id,...input},query:{deviceId:peer.device_id,...(record.folder.team_id?{teamId:record.folder.team_id}:{})},signal:AbortSignal.timeout(60000),
          });
          current(); return result;
        }
        const target = remote();
        if (!peer || peer.device_id !== target.deviceId || peer.identity_fingerprint !== target.fingerprint) throw Error('Connect to this folder’s original verified computer');
        // Preserve the existing owner admission and signed/encrypted mobile channel.
        const response = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.EXCHANGE_FOLDER_SYNC, {
          input: { employeeId: peer.employee_id, ...input }, query: { deviceId: peer.device_id }, signal: AbortSignal.timeout(60000),
        });
        current(); const after = remote();
        if (after.deviceId !== target.deviceId || after.email !== target.email || after.fingerprint !== target.fingerprint) throw Error('Synchronization connection changed');
        return response;
      },
    });
    return new PhoneSync(engine, binding.ownerId, binding.deviceId, bridge, () => { valid = false; });
  }
  scope(employeeId: string): MobileFolderSyncScope {
    const nativeEmployee = isMobileNativeRuntimeView() ? mobileNativeRuntimeEmployeeId() : null;
    if (isMobileNativeRuntimeView() && !nativeEmployee) throw Error('Original phone employee unavailable');
    return { ownerId: this.ownerId, deviceId: this.deviceId, employeeId: nativeEmployee ?? employeeId };
  }
  private check() { if (this.closed || getMobileComputersBridge() !== this.bridge) throw Error('Phone synchronization is unavailable'); }
  async list(employeeId: string) {
    this.check(); const scope=this.scope(employeeId);
    return (await this.engine.list(scope)).filter(folder=>scoped(folder)).map(folder=>
      this.transferJobs.has(JSON.stringify([scope,folder.id])) ? {...folder,status:'syncing' as const} : folder);
  }
  private sourceFor(employeeId: string, folder: Folder) {
    this.check(); const native = isMobileNativeRuntimeView(), target = native ? null : remote();
    if (!folder.enabled) throw Error('Resume this folder on the computer before syncing it to your phone');
    const connection = folder.connection;
    if (!connection || connection.employee_id !== employeeId || connection.folder_id !== folder.id || target && (connection.device_id !== target.deviceId || connection.identity_fingerprint !== target.fingerprint)) throw Error('Update the connected computer and refresh its verified folder settings');
    return connection;
  }
  private async configurationFolders(scope: MobileFolderSyncScope) {
    this.check();
    if (scope.ownerId !== this.ownerId || scope.deviceId !== this.deviceId) throw Error('Foreign phone configuration denied');
    const records = await this.engine.records(); this.check();
    const selected = records.filter(record => record.employeeId === scope.employeeId &&
      record.scope.ownerId === scope.ownerId && record.scope.employeeId === scope.employeeId);
    if (selected.some(record => record.scope.deviceId !== scope.deviceId)) throw Error('Phone configuration belongs to another device');
    return selected.map(record => record.folder);
  }
  async add(employeeId: string, folder: Folder, run = true) {
    const connection = this.sourceFor(employeeId, folder), scope = this.scope(employeeId);
    let added = false;
    await this.mutateConfiguration(async () => {
      const before = await this.configurationFolders(scope);
      if (knownProject(before,folder)) return;
      await this.engine.configure(scope, [...before.map(configuration), { id: crypto.randomUUID(), name: folder.name, enabled: true, role: 'follow', excludes: folder.excludes, ...(folder.account_group_id ? { account_group_id: folder.account_group_id } : {}), ...(folder.team_id ? { team_id: folder.team_id } : {}),
        source: { device_id: connection.device_id, employee_id: connection.employee_id, folder_id: connection.folder_id, identity_fingerprint: connection.identity_fingerprint },
      }]);
      added = true;
    });
    if (run && added) await this.run();
  }
  private mutateConfiguration<T>(operation: () => Promise<T>) {
    const pending = this.configurationQueue.catch(() => {}).then(() => { this.check(); return operation(); });
    this.configurationQueue = pending.then(() => {}, () => {});
    return pending;
  }
  async configure(employeeId: string, folderId: string, enabled: boolean | null) {
    this.check(); const scope = this.scope(employeeId);
    const folders = (await this.mutateConfiguration(async () => {
      const before = await this.configurationFolders(scope);
      return this.engine.configure(scope, before.filter(folder => enabled !== null || folder.id !== folderId)
        .map(folder => ({ ...configuration(folder), enabled: folder.id === folderId ? enabled! : folder.enabled })));
    })).filter(scoped);
    this.check();
    events.dispatchEvent(new CustomEvent<PhoneSyncChange>('change', { detail: { employeeId, folders } }));
    this.schedule(500); return folders;
  }
  private async reconcileRegisteredProjects(scope: MobileFolderSyncScope, before: PhoneFolder[], source: RuntimeApi.FolderSyncSettings, teamId?: string) {
    // An omitted registry field means offline/partial authority, never deletion.
    if(!source.registered_project_ids)return;
    const registered=new Set(source.registered_project_ids);
    const initial=new Map(before.filter(folder=>folder.account_group_id&&folder.team_id===teamId).map(folder=>[folder.id,JSON.stringify(configuration(folder))]));
    await this.mutateConfiguration(async()=>{
      const current=await this.configurationFolders(scope);
      const retained=current.filter(folder=>!folder.account_group_id||folder.team_id!==teamId||registered.has(folder.account_group_id)||
        initial.get(folder.id)!==JSON.stringify(configuration(folder)));
      // Core removes the binding only; source bytes and recovery stay intact.
      if(retained.length!==current.length)await this.engine.configure(scope,retained.map(configuration));
    });
  }
  private async metadata(records: { record: MobileFolderSyncRecord; shared: Folder }[]) {
    // Re-read configurations inside the same queue as Pause/Stop/Add, so an
    // earlier catalog read cannot re-enable or recreate a removed phone copy.
    await this.mutateConfiguration(async () => {
      const scopes = new Map<string, { scope: MobileFolderSyncScope; updates: Map<string, Folder> }>();
      for (const { record, shared } of records) {
        if (shared.name === record.folder.name && JSON.stringify(shared.excludes) === JSON.stringify(record.folder.excludes)) continue;
        const key = JSON.stringify(record.scope);
        let value = scopes.get(key);
        if (!value) { value = { scope: record.scope, updates: new Map() }; scopes.set(key, value); }
        value.updates.set(record.folder.id, shared);
      }
      for (const { scope, updates } of scopes.values()) {
        const folders = await this.configurationFolders(scope);
        await this.engine.configure(scope, folders.map(folder => {
          const shared = updates.get(folder.id);
          return { ...configuration(folder), ...(shared ? { name: shared.name, excludes: shared.excludes } : {}) };
        }));
      }
    });
    events.dispatchEvent(new Event('change'));
  }
  private transfer(records: MobileFolderSyncRecord[]) {
    const start = this.transferCursor;
    for (let offset = 0; offset < records.length && this.transferJobs.size < 2; offset++) {
      if (this.closed || !foreground()) break;
      const index = (start + offset) % records.length, record = records[index];
      const key = JSON.stringify([record.scope, record.folder.id]);
      if (this.transferJobs.has(key)) continue;
      this.transferCursor = (index + 1) % records.length;
      // Core keeps its existing per-folder locks and two-job cap. A large
      // initial copy must not hold catalog refresh or another project's slot.
      const job = Promise.resolve().then(async () => {
        this.check();
        if (foreground()) await this.engine.run(record.scope, record.folder.id);
      }).catch(() => { /* Preserve saved bytes and retry through the normal wake. */ }).finally(() => {
        // Core.run is finished: release this slot before any UI status reads.
        this.transferJobs.delete(key);
        if (this.closed) return;
        events.dispatchEvent(new Event('change'));
        if (this.pending) this.rerunRequested = true;
        else this.schedule(30000);
        // Status is only a read-only hint for an earlier partial-transfer wake.
        // It must not keep another project's transfer slot occupied.
        void this.engine.list(record.scope).then(folders => {
          this.check();
          if (folders.some(folder => folder.id === record.folder.id && folder.enabled && folder.status === 'pending')) this.schedule(1000);
        }).catch(() => {});
      });
      this.transferJobs.set(key, job);
    }
    if (this.transferJobs.size) events.dispatchEvent(new Event('change'));
  }
  async resolve(employeeId: string, folderId: string, paths: string[]) {
    this.check(); await this.engine.run(this.scope(employeeId), folderId, undefined, paths.slice(0, 128)); events.dispatchEvent(new Event('change'));
  }
  schedule(delay = 30000) {
    const due = Date.now() + delay;
    if (this.closed || this.timer && this.scheduledAt <= due) return;
    clearTimeout(this.timer); this.scheduledAt = due;
    this.timer = setTimeout(() => { this.timer = undefined; this.scheduledAt = 0; void this.run().catch(() => {}); }, delay);
  }
  run() {
    if (this.pending) { this.rerunRequested = true; return this.pending; }
    clearTimeout(this.timer); this.timer = undefined; this.scheduledAt = 0;
    this.pending = (async () => {
      this.check();
      if (!foreground() || !phoneSyncAvailable()) return;
      if (isMobileNativeRuntimeView()) {
        const employeeId = mobileNativeRuntimeEmployeeId();
        if (!employeeId) return;
        const scope=this.scope(employeeId), initial=await this.configurationFolders(scope);
        const source = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, {
          input:{employeeId},signal:AbortSignal.timeout(20000),
        });
        this.check();
        await this.reconcileRegisteredProjects(scope,initial,source);
        const configured = await this.configurationFolders(scope);
        for (const folder of source.folders) if (folder.enabled && folder.account_group_id && folder.connection && (!source.registered_project_ids || source.registered_project_ids.includes(folder.account_group_id))) {
          this.sourceFor(folder.connection.employee_id,folder);
          if (!knownProject(configured,folder)) await this.add(folder.connection.employee_id,folder,false);
        }
        const ready: { record: MobileFolderSyncRecord; shared: Folder }[] = [];
        for (const record of await this.engine.records()) {
          if (!foreground()) break;
          this.check();
          if (record.scope.ownerId !== this.ownerId || record.scope.employeeId !== employeeId || !record.folder.enabled) continue;
          const peer = record.folder.source;
          const shared = peer && source.folders.find(folder=>folder.id===peer.folder_id && folder.team_id===record.folder.team_id && folder.connection?.employee_id===peer.employee_id && folder.connection.device_id===peer.device_id && folder.connection.identity_fingerprint===peer.identity_fingerprint);
          if (shared?.enabled) ready.push({ record, shared });
        }
        await this.metadata(ready);
        this.transfer(ready.map(value => value.record));
        events.dispatchEvent(new Event('change')); return;
      }
      const target = remote();
      // Registered account projects are followed by default.
      const roster = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.LIST_AGENTS, {
        input:{},query:{deviceId:target.deviceId},signal:AbortSignal.timeout(15000),
      });
      this.check();
      const installed = roster.installedEmployeeId;
      if (roster.success && installed && roster.agents?.some(agent => agent.id === installed)) {
        const preferences = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, {
          input:{employeeId:installed},query:{deviceId:target.deviceId},signal:AbortSignal.timeout(15000),
        });
        const after = remote();
        if (after.deviceId !== target.deviceId || after.email !== target.email || after.fingerprint !== target.fingerprint) throw Error('Synchronization connection changed');
        const configured = await this.configurationFolders(this.scope(installed));
        for (const folder of preferences.folders) {
          if (!folder.account_group_id || !folder.enabled) continue;
          this.sourceFor(installed,folder);
          if (!knownProject(configured,folder)) await this.add(installed,folder,false);
        }
      }
      const settings = new Map<string, RuntimeApi.FolderSyncSettings>();
      const ready: { record: MobileFolderSyncRecord; shared: Folder }[] = [];
      for (const record of await this.engine.records()) {
        this.check(); if (!foreground()) break;
        if (record.scope.ownerId !== this.ownerId || !scoped(record.folder) || record.folder.source?.identity_fingerprint !== target.fingerprint) continue;
        const employeeId = record.folder.source.employee_id;
        const teamId = record.folder.team_id;
        const key = JSON.stringify([employeeId, teamId]);
        let source = settings.get(key);
        if (!source) {
          source = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, { input: { employeeId }, query: { deviceId: target.deviceId, ...(teamId ? { teamId } : {}) }, signal: AbortSignal.timeout(15000) });
          this.check(); const after = remote();
          if (after.deviceId !== target.deviceId || after.email !== target.email || after.fingerprint !== target.fingerprint) throw Error('Synchronization connection changed');
          settings.set(key, source);
        }
        const shared = source.folders.find(folder => folder.id === record.folder.source?.folder_id && folder.team_id === teamId && folder.connection?.employee_id === employeeId && folder.connection?.device_id === target.deviceId && folder.connection?.identity_fingerprint === target.fingerprint);
        if (!shared?.enabled || !record.folder.enabled) continue;
        ready.push({ record, shared });
      }
      // Every project's name/exclusions are reconciled before any new transfer.
      await this.metadata(ready);
      this.transfer(ready.map(value => value.record));
      events.dispatchEvent(new Event('change'));
    })().finally(() => {
      this.pending = undefined;
      const again = this.rerunRequested; this.rerunRequested = false;
      if (!this.closed) this.schedule(again ? 1000 : 30000);
    });
    return this.pending;
  }
  async close() { this.closed = true; this.revoke(); clearTimeout(this.timer); this.engine.stop(); await this.pending?.catch(() => {}); await this.configurationQueue; await Promise.allSettled([...this.transferJobs.values()]); }
}
function configuration(folder: Folder | RuntimeApi.FolderSyncFolder): PhoneFolder {
  return { id: folder.id, name: folder.name, role: 'follow', enabled: folder.enabled, excludes: folder.excludes, source: folder.source, ...(folder.account_group_id ? { account_group_id: folder.account_group_id } : {}), ...(folder.team_id ? { team_id: folder.team_id } : {}) };
}
export async function phoneFolderSync() {
  await resetting;
  if (!service) {
    const opening = PhoneSync.open(); service = opening;
    void opening.catch(() => { if (service === opening) service = undefined; });
  }
  return service;
}
/** Resume saved phone copies on ordinary app launches without visiting Settings. */
export function useMobileFolderSync() {
  useEffect(() => {
    let alive = true;
    const wake = () => { if (alive && phoneSyncAvailable() && foreground()) void phoneFolderSync().then(value => value.run()).catch(() => {}); };
    const invalidate = () => {
      const previous = service; service = undefined;
      resetting = resetting.then(async () => { try { await (await previous)?.close(); } catch { /* A revoked open can already have failed. */ } });
      void resetting.then(wake);
    };
    window.addEventListener('aglit-mobile-computers-changed', invalidate);
    window.addEventListener('aglit-native-projects-changed', wake);
    window.addEventListener('aglit-native-desktop-return-to-chat', wake);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('aglitMobileAppStateChange', wake);
    const discovery = setInterval(wake, 30000); wake();
    return () => {
      alive = false; clearInterval(discovery);
      window.removeEventListener('aglit-native-projects-changed', wake);
      window.removeEventListener('aglit-native-desktop-return-to-chat', wake);
      window.removeEventListener('aglit-mobile-computers-changed', invalidate); document.removeEventListener('visibilitychange', wake); window.removeEventListener('aglitMobileAppStateChange', wake);
      invalidate();
    };
  }, []);
}
