import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FileStorageManager } from './core/file-storage-manager';
import { NativeExecutionAdmissionError, type SystemSettingsService } from './system-settings-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readInstalledDeviceEmployee } from './devices/installed-device-employee';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from './user/customer-guest-local-owner';
import { isCustomerVmOnlyHost } from '../middleware/customer-vm-host-boundary';
import { assertIsolatedDevUserDataPath } from '../../../shared/user-data-isolation';

/** Native owner evidence is measured locally; request fields never select composition. */
export class NativeExecutionAdmission {
  private epoch = 0;
  private until = 0;
  private settingsEpoch: number | null = null;
  private signature = '';
  private lastFailureStage = '';
  private failureLoggedAt = 0;
  private pending?: Promise<void>;
  private guestSafetyUntil = 0;
  private guestSafetyPending?: Promise<void>;
  private listeners = new Set<() => void>();
  constructor(private storage: FileStorageManager, private settings: SystemSettingsService) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener); return () => this.listeners.delete(listener);
  }
  private notify(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch { /* Observers cannot prevent authority revocation. */ }
    }
  }
  private revoke(): void {
    if (!this.signature && !this.until) return;
    this.signature = ''; this.until = 0; this.epoch++;
    this.notify();
  }
  getLocalReadEpoch(): number | null {
    if (!this.until || Date.now() >= this.until || this.settings.getExecutionSettingsEpoch() !== this.settingsEpoch) {
      this.revoke(); void this.admitLocalExecution().catch(() => {}); return null;
    }
    return this.epoch;
  }
  async isCustomerGuestSafe(): Promise<boolean> {
    if (process.env.AGLIT_LOCAL_GUEST !== '1' || this.hasDeviceIdentityClaim() || this.hasRemotePublishing()) {
      this.guestSafetyUntil = 0;
      return false;
    }
    if (Date.now() < this.guestSafetyUntil) return true;
    if (!this.guestSafetyPending) this.guestSafetyPending = Promise.resolve().then(() => {
      // Isolation health admits initial setup before any model/agent is configured.
      // Employee execution and history still require their separate receipt below.
      this.customerIsolationStamp();
      this.guestSafetyUntil = Date.now() + 5000;
    }).catch(() => { this.guestSafetyUntil = 0; }).finally(() => { this.guestSafetyPending = undefined; });
    await this.guestSafetyPending;
    return process.env.AGLIT_LOCAL_GUEST === '1' && !this.hasDeviceIdentityClaim() && !this.hasRemotePublishing() &&
      Date.now() < this.guestSafetyUntil;
  }
  admitLocalExecution(): Promise<void> {
    if (this.pending) return this.pending;
    this.pending = this.inspect().catch(error => {
      this.revoke();
      throw error instanceof NativeExecutionAdmissionError ? error : new NativeExecutionAdmissionError();
    })
      .finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private profileStamp(): string {
    const root = this.storage.userDataPath;
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink() ||
        (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)) ||
        fs.realpathSync(root) !== root) throw new NativeExecutionAdmissionError();
    return JSON.stringify([root, stat.dev, stat.ino, stat.uid]);
  }
  private hasDeviceIdentityClaim(): boolean {
    return !!process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  }
  private hasRemotePublishing(): boolean {
    return ['1', 'true', 'yes', 'on'].includes((process.env.AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED || '').trim().toLowerCase());
  }
  private customerIsolationStamp(): { profile: string; owner: NonNullable<ReturnType<typeof readCustomerGuestLocalOwner>> } {
    if (process.env.AGLIT_LOCAL_GUEST !== '1' || this.hasDeviceIdentityClaim()) throw new NativeExecutionAdmissionError();
    const profile = this.profileStamp();
    const owner = readCustomerGuestLocalOwner(this.storage.userDataPath);
    if (!owner || this.profileStamp() !== profile) throw new NativeExecutionAdmissionError();
    return { profile, owner };
  }
  private managedGuestStamp(): string {
    if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_GUEST === '1') throw new NativeExecutionAdmissionError();
    const model = execFileSync('/usr/sbin/sysctl', ['-n', 'hw.model'],
      { encoding: 'utf8', timeout: 2000, maxBuffer: 256 }).trim();
    if (!/^VirtualMac[0-9,]+$/.test(model)) throw new NativeExecutionAdmissionError();
    const root = this.storage.userDataPath;
    const key = fs.lstatSync(path.join(root, 'app-rsa-key.pem'));
    if (!key.isFile() || key.isSymbolicLink() || key.uid !== process.getuid?.() || key.nlink !== 1 ||
        (key.mode & 0o077) !== 0 || key.size < 1 || key.size > 16_384) throw new NativeExecutionAdmissionError();
    const custody = [this.profileStamp(), model, key.dev, key.ino, key.size, key.mtimeMs, key.ctimeMs];
    // Packaged Electron selects `bundled` through shared/runtime/runtime-env before API admission.
    if (process.env.NODE_ENV === 'production' && process.env.AGLIT_RUNTIME_MODE === 'bundled') {
      if (process.env.AGLIT_SUPERVISED_GENERATION !== '1') throw new NativeExecutionAdmissionError();
      const parent = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'lstart=,comm='],
        { encoding: 'utf8', timeout: 2000, maxBuffer: 4096, env: { ...process.env, LC_ALL: 'C' } }).trim();
      const command = execFileSync('/bin/ps', ['-ww', '-p', String(process.ppid), '-o', 'command='],
        { encoding: 'utf8', timeout: 2000, maxBuffer: 8192 }).trim();
      const match = parent.match(/^(.{24})\s+(.+)$/);
      if (!match || !match[2].includes('.app/Contents/MacOS/') ||
          !/(?:^|\s)--aglit-runtime-supervisor(?:\s|$)/.test(command)) throw new NativeExecutionAdmissionError();
      const executable = fs.realpathSync(match[2].trim());
      process.kill(process.ppid, 0);
      return JSON.stringify([...custody, process.ppid, match[1], executable]);
    }
    // The source Dev bridge has its own real launcher/controller lineage.
    // Standalone APIs and claimed environment IDs cannot substitute it.
    if (process.env.NODE_ENV !== 'development' || process.env.AGLIT_RUNTIME_MODE !== 'development')
      throw new NativeExecutionAdmissionError();
    assertIsolatedDevUserDataPath(root, path.join(os.userInfo().homedir, 'Library', 'Application Support', 'Aglit AI'));
    const directory = path.join(process.env.TMPDIR || '/tmp', 'aglit-ai-dev-electron-launch.lock');
    const leasePath = path.join(directory, 'owner.json');
    const directoryStat = fs.lstatSync(directory);
    const fd = fs.openSync(leasePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let lease: fs.Stats; let owner: { pid?: unknown; watcherId?: unknown; controllerPath?: unknown };
    try {
      lease = fs.fstatSync(fd);
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || directoryStat.uid !== key.uid ||
          (directoryStat.mode & 0o022) !== 0 || !lease.isFile() || lease.uid !== key.uid ||
          lease.nlink !== 1 || (lease.mode & 0o022) !== 0 || lease.size < 1 || lease.size > 4096)
        throw new NativeExecutionAdmissionError();
      owner = JSON.parse(fs.readFileSync(fd, 'utf8'));
    } finally { fs.closeSync(fd); }
    const launcher = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'ppid='],
      { encoding: 'utf8', timeout: 2000, maxBuffer: 128 }).trim();
    const entry = process.argv[1];
    if (!/^\d+$/.test(launcher) || Number(launcher) < 2 || owner.pid !== Number(launcher) ||
        typeof owner.watcherId !== 'string' || !owner.watcherId || owner.watcherId !== process.env.AGLIT_DEV_ELECTRON_WATCHER_ID ||
        typeof owner.controllerPath !== 'string' || path.basename(owner.controllerPath) !== 'runtime-supervisor.js' ||
        !entry || path.basename(entry) !== 'main.js') throw new NativeExecutionAdmissionError();
    const candidateEntry = fs.realpathSync(entry);
    const buildRoot = fs.realpathSync(path.resolve(path.dirname(candidateEntry), '../../..'));
    const controller = fs.realpathSync(owner.controllerPath);
    const relative = path.relative(buildRoot, controller);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new NativeExecutionAdmissionError();
    const parentExecutable = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'comm='],
      { encoding: 'utf8', timeout: 2000, maxBuffer: 4096 }).trim();
    const parentCommand = execFileSync('/bin/ps', ['-ww', '-p', String(process.ppid), '-o', 'command='],
      { encoding: 'utf8', timeout: 2000, maxBuffer: 8192 }).trim();
    const parentArguments = parentCommand.startsWith(`${parentExecutable} `)
      ? parentCommand.slice(parentExecutable.length + 1) : '';
    const entryEnd = parentArguments.indexOf('runtime-supervisor.js') + 'runtime-supervisor.js'.length;
    const parentController = entryEnd >= 'runtime-supervisor.js'.length
      ? parentArguments.slice(0, entryEnd) : '';
    const parentRelative = path.relative(buildRoot, parentController);
    // A preserving controller adoption changes the launcher's restart pointer,
    // while the same native parent's original bootstrap remains authoritative.
    // Its retired leaf may be gone; current candidate/lease paths stay realpath-bound.
    if (fs.realpathSync(parentExecutable) !== fs.realpathSync(process.execPath) || !path.isAbsolute(parentController) ||
        path.normalize(parentController) !== parentController ||
        path.basename(parentController) !== 'runtime-supervisor.js' || !parentRelative ||
        parentRelative.startsWith('..') || path.isAbsolute(parentRelative)) throw new NativeExecutionAdmissionError();
    process.kill(Number(launcher), 0);
    return JSON.stringify([...custody,
      lease.dev, lease.ino, lease.size, lease.mtimeMs, lease.ctimeMs, owner.pid, owner.watcherId, controller,
      parentExecutable, parentCommand]);
  }

  private async packagedGenerationStamp(): Promise<string> {
    if (process.env.NODE_ENV !== 'production') return '';
    const id = process.env.AGLIT_DEPLOY_GENERATION_ID;
    if (!id) throw new NativeExecutionAdmissionError();
    const state = await this.storage.get<{ generations?: Record<string, {
      id?: string; pid?: number; appPath?: string; status?: string; developmentEntryPath?: string;
    }> }>('deploy', 'runtime-generations');
    const generation = state?.generations?.[id];
    if (!generation || generation.id !== id || generation.pid !== process.pid || generation.developmentEntryPath ||
        !['starting', 'ready', 'draining'].includes(generation.status || '') || typeof generation.appPath !== 'string' ||
        !path.isAbsolute(generation.appPath)) throw new NativeExecutionAdmissionError();
    const app = fs.realpathSync(generation.appPath);
    const executable = fs.realpathSync(process.execPath);
    if (path.dirname(executable) !== path.join(app, 'Contents', 'MacOS')) throw new NativeExecutionAdmissionError();
    return JSON.stringify([id, generation.pid, app, executable, generation.status]);
  }

  private async inspect(): Promise<void> {
    let stage='settings';
    try {
    await this.settings.getSettings();
    let beforeSettingsEpoch = this.settings.getExecutionSettingsEpoch();
    stage='settings-epoch';
    // No epoch means a settings write is in flight (or the cache expired between
    // the two lines above), not that anything was refused. Refusing here closed
    // every open project share on the source at once (Agle: 40 tunnels on
    // 2026-12-20, 30 on 2026-12-22). Wait for the write to commit; admission
    // still needs a settled epoch that is unchanged at the final check.
    for (const deadline = Date.now() + 2000; beforeSettingsEpoch === null && Date.now() < deadline;) {
      await new Promise(resolve => setTimeout(resolve, 50));
      await this.settings.getSettings();
      beforeSettingsEpoch = this.settings.getExecutionSettingsEpoch();
    }
    if (beforeSettingsEpoch === null) throw new NativeExecutionAdmissionError();
    stage='host-composition';
    if (isCustomerVmOnlyHost()) throw new NativeExecutionAdmissionError();
    // Current enrolled-device authority selects the native proof, never an old
    // VM preference. A claimed managed identity only requires stricter proof.
    const managedNative = this.hasDeviceIdentityClaim();
    const needsNativeProof = process.env.AGLIT_LOCAL_GUEST === '1' || managedNative;
    const profile = needsNativeProof ? this.profileStamp() : this.storage.userDataPath;
    let signature = profile;
    if (process.env.AGLIT_LOCAL_GUEST === '1') {
      stage='native-owner';
      const { owner } = this.customerIsolationStamp();
      stage='configuration-receipt';
      const receipt = await this.storage.get('customer-local-guest-configuration-v1', 'agent');
      // Native Windows verification can outlast the settings cache TTL. Refresh
      // before the final native proof; an unchanged cache expiry is not a policy change.
      await this.settings.getSettings();
      if (!owner || !matchesCustomerGuestLocalConfigurationReceipt(receipt, owner)) throw new NativeExecutionAdmissionError();
      stage='final-native-owner';
      if(JSON.stringify(this.customerIsolationStamp().owner)!==JSON.stringify(owner))throw new NativeExecutionAdmissionError();
      signature += JSON.stringify([owner, receipt]);
    } else if (managedNative) {
      const stamp = this.managedGuestStamp();
      const generation = await this.packagedGenerationStamp();
      const deviceId = getLocalSessionDeviceId();
      const scope = await readInstalledDeviceEmployee(this.storage.getCapacityReadView(), deviceId);
      if (!scope || scope.deviceId !== deviceId || this.managedGuestStamp() !== stamp || getLocalSessionDeviceId() !== deviceId ||
          await this.packagedGenerationStamp() !== generation)
        throw new NativeExecutionAdmissionError();
      // Re-read employee ownership after the final generation-record await.
      const currentScope = await readInstalledDeviceEmployee(this.storage.getCapacityReadView(), deviceId);
      if (JSON.stringify(currentScope) !== JSON.stringify(scope) || this.managedGuestStamp() !== stamp ||
          getLocalSessionDeviceId() !== deviceId) throw new NativeExecutionAdmissionError();
      signature += JSON.stringify([stamp, generation, scope]);
    }
    stage='final-settings-epoch';
    // Native ownership checks can outlive the settings cache. Refresh through
    // its normal read before comparing epochs; actual writes still revoke it.
    await this.settings.getSettings();
    if ((needsNativeProof ? this.profileStamp() : this.storage.userDataPath) !== profile ||
        this.settings.getExecutionSettingsEpoch() !== beforeSettingsEpoch)
      throw new NativeExecutionAdmissionError();
    const changed = this.signature !== signature || this.settingsEpoch !== beforeSettingsEpoch || Date.now() >= this.until;
    this.signature = signature; this.settingsEpoch = beforeSettingsEpoch;
    this.until = Date.now() + 5000;
    if (changed) { this.epoch++; this.notify(); }
    }catch(error){
      if(this.lastFailureStage!==stage||Date.now()-this.failureLoggedAt>30000){this.lastFailureStage=stage;this.failureLoggedAt=Date.now();console.error('[NativeExecutionAdmission] denied',{stage});}
      throw error;
    }
  }
}
