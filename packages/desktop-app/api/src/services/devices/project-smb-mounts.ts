import { container } from 'tsyringe';
import { SystemSettingsService } from '../system-settings-service';
import { execFile, fork } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { openSync, closeSync } from 'node:fs';
import { WindowsProjectProjections } from './windows-project-projection';
import { realpath, mkdir, opendir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { readableMacVolume } from './project-smb-probe';
import os from 'node:os';
import path from 'node:path';
import { PathManager } from '../../utils/path-manager';
import type { FolderSyncRecord } from './project-share-registry.cjs';

// Keep this list in sync with the project-smb/client resources in electron-builder.config.cjs.
// A versioned installation path changes on every Desktop deploy. Only a change
// to the client bundle needs a different worker on the next transport drop.
async function mountClientRevision(script: string): Promise<string> {
  const hash = createHash('sha256');
  for (const name of ['project-mount-worker.cjs', 'control.cjs', 'ssh.cjs', 'ssh-proxy.cjs',
    'smb-project-mount.cjs', 'smb-project-login.exp']) {
    const bytes = await readFile(path.join(path.dirname(script), name));
    hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes);
  }
  return 'client-sha256:' + hash.digest('hex');
}

type Authentication = { challenge_id: string; code: string };
type Mount = { ready: Promise<string>; reconnecting?: Promise<void>; directory?: string; volume?: number; remote?: string; closeWindows?: () => void; workerPid?: number; record: FolderSyncRecord };
type ChallengePhase = 'catalog' | 'transport';
type Challenge = { networkGroup?: string; message: string; requiresPairing?: boolean; challengeId?: string; consoleUrl?: string; phase?: ChallengePhase; until: number };

export const projectPairingMessage = 'The project source must confirm this computer. Select the project to request a security code.';
export function needsProjectPairing(error: unknown): boolean {
  return (error as {code?: unknown})?.code === 'MODEL_AUTHENTICATION_REQUIRED' ||
    error instanceof Error && (
      error.message.startsWith('Private device authentication denied (HTTP 401: enrollment_pairing_required)') ||
      error.message === 'Private device request unauthorized (enrollment_pairing_required); reconnect the endpoint'
    );
}

// A mapped drive can retain its root metadata while its SMB tunnel is down.
export async function canReadProjectDirectory(directory: string): Promise<boolean> {
  try {
    const handle = await opendir(directory);
    try {
      await handle.read();
      return true;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

// Use the same transient failures for immediate Windows recovery and the
// maintenance pass after that short retry window expires.
const windowsRetryableFailures = ['Project stream disconnected', 'Project volume is unavailable',
  'Windows could not connect the encrypted project share (Windows error 53)',
  'Windows SMB mapping timed out', 'Windows project connection timed out'];

export class ProjectSmbMounts {
  private mounts = new Map<string, Mount>();
  private failures = new Map<string, Challenge>();
  // Consecutive failed opens per share. The remount pass runs every minute; a fixed 5 s
  // block let it start a new worker (three tunnels and SMB logins) per failing share each pass.
  private failureCounts = new Map<string, number>();
  private readonly reconnectAfter = new Map<string, number>();
  constructor(private profile: string, private storage: import('../core/file-storage-manager').FileStorageManager,
      private readonly recoverWindows?: (binding: string) => Promise<void>) {
    if (process.platform === 'win32') this.views = new WindowsProjectProjections(profile);
  }
  private readonly views?: WindowsProjectProjections;
  private localViews = new Map<string,{stamp: string; record: FolderSyncRecord}>();

  async reconcileWindows(records: FolderSyncRecord[], scope: FolderSyncRecord['scope']) {
    if (!this.views) return;
    const generation = this.generation;
    const inScope = (r: FolderSyncRecord) => r.scope.ownerId === scope.ownerId &&
      r.scope.employeeId === scope.employeeId && r.scope.deviceId === scope.deviceId;
    const enabled = new Map(records.filter(r => inScope(r) && r.folder.enabled && r.folder.account_group_id)
      .map(r => [this.key(r), r] as const));
    for (const [key, mount] of this.mounts) {
      if (!inScope(mount.record)) continue;
      if (enabled.get(key)?.folder.name !== mount.record.folder.name) {
        this.mounts.delete(key);
        mount.closeWindows?.();
      }
    }
    for (const [key, local] of this.localViews) {
      if (inScope(local.record) && !enabled.has(key)) this.localViews.delete(key);
    }
    await this.views.prune(new Set([...this.mounts.keys(), ...this.localViews.keys()]));
    for (const [key, record] of enabled) {
      if (generation !== this.generation) return;
      if (record.folder.role !== 'share' || !record.folder.path) continue;
      if (!path.isAbsolute(record.folder.path) || record.folder.path.startsWith('\\\\')) continue;
      const stamp = JSON.stringify([record.folder.name, record.folder.path]);
      if (this.localViews.get(key)?.stamp === stamp) continue;
      await this.views.show(record,key,record.folder.path).then(view => {
        if (view && generation === this.generation) this.localViews.set(key,{stamp,record});
      }, () => console.warn('[Aglit Drive] Local project link unavailable'));
    }
  }

  // Group only transport failures. A successful sibling says nothing about
  // permissions, credentials or the existence of another project.
  private networkGroup(record: FolderSyncRecord, reason?: string) {
    const { scope, folder } = record;
    const source = folder.source;
    if (!source?.identity_fingerprint || !source.device_id ||
        (reason !== undefined &&
          !(process.platform === 'win32' && windowsRetryableFailures.includes(reason)) &&
          !/^(?:fetch failed$|The operation was aborted due to timeout$|Direct WireGuard connection unavailable[. (]|Windows project connection timed out$|Project stream disconnected$)/.test(reason))) return;
    return createHash('sha256').update(JSON.stringify([scope.ownerId, scope.employeeId, scope.deviceId, folder.team_id,
      source.device_id, source.employee_id, source.identity_fingerprint])).digest('hex');
  }
  private mounted(key: string, record: FolderSyncRecord) {
    this.failureCounts.delete(key);
    const group = this.networkGroup(record);
    if (!group) return;
    for (const failure of this.failures.values()) {
      if (failure.networkGroup === group && !failure.requiresPairing && !failure.challengeId)
        failure.until = 0;
    }
  }
  // One early retry per disconnected source on the existing minute tick.
  // open() still performs the full authenticated admission for each share.
  private readonly nextNetworkRetry = new Map<string, number>();
  retryNetworkFailure(record: FolderSyncRecord) {
    const key = this.key(record);
    const failure = this.failures.get(key);
    if (!failure?.networkGroup || failure.requiresPairing || failure.challengeId ||
        this.mounts.has(key) || (this.nextNetworkRetry.get(failure.networkGroup) ?? 0) > Date.now()) return false;
    this.nextNetworkRetry.set(failure.networkGroup, Date.now() + 60_000);
    failure.until = 0;
    return true;
  }
  private rememberFailure(key: string, failure: Omit<Challenge, 'until'>, confirmation = Boolean(failure.challengeId)) {
    const count = (this.failureCounts.get(key) ?? 0) + 1;
    this.failureCounts.set(key, count);
    const delay = confirmation ? 180000 : Math.min(5000 * 2 ** (count - 1), 600000);
    this.failures.set(key, { ...failure, until: Date.now() + delay });
  }
  supports(record: FolderSyncRecord) {
    return ['darwin','win32'].includes(process.platform) && record.folder.role === 'follow' &&
      Boolean(record.folder.account_group_id && record.folder.source);
  }
  binding(record: FolderSyncRecord) {
    const {scope, folder} = record;
    const source = folder.source;
    return createHash('sha256').update(JSON.stringify([scope.ownerId, scope.employeeId, scope.deviceId,
      folder.account_group_id, folder.team_id, source?.device_id, source?.employee_id,
      source?.folder_id, source?.identity_fingerprint])).digest('hex');
  }
  private key(record: FolderSyncRecord) {
    return this.binding(record);
  }
  /** True while a mount worker (connecting, mounted or reconnecting) owns this project share. */
  isOpen(record: FolderSyncRecord) {
    return this.mounts.has(this.key(record));
  }
  status(record: FolderSyncRecord) {
    const key = this.key(record);
    const failure = this.failures.get(key);
    // The Mac mount point is stable across workers. Its name is useful to
    // callers during startup, but only a ready worker can confirm availability.
    const mountPoint = process.platform === 'darwin' && record.folder.enabled && this.supports(record)
      ? this.fixedDirectory(record) : undefined;
    return { directory: this.mounts.get(key)?.directory, mountPoint,
      failure: failure && failure.until > Date.now() ? failure : undefined };
  }
  // Catalog confirmation used the same enrolled device and source as this
  // Windows share. Keep backoff for every other type of mount failure.
  sourceConfirmed(record: FolderSyncRecord) {
    const key = this.key(record);
    if (!this.failures.get(key)?.requiresPairing) return;
    this.failures.delete(key);
    this.failureCounts.delete(key);
  }
  // Pin a queued edit to the original enrollment and source, including across
  // worker replacement. A drive letter or a mount directory alone is insufficient.
  projectWriteTarget(file: string) {
    for (const [key, mount] of this.mounts) {
      const { record } = mount;
      if (!record.folder.enabled || record.folder.role !== 'follow') continue;
      const root = process.platform === 'darwin' ? this.fixedDirectory(record) : mount.directory;
      if (!root) continue;
      const relative = path.relative(root, file);
      if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
      return { key, root, ready: async () => {
        const current = this.mounts.get(key);
        if (!current?.directory || !current.record.folder.enabled || this.status(current.record).failure ||
            path.relative(root, current.directory)) return false;
        const available = process.platform === 'darwin'
          ? await readableMacVolume(root) !== undefined
          : !!current.remote && await this.hasWindowsDrive(record.scope.employeeId,
              record.folder.account_group_id!, record.folder.team_id, root);
        return available && this.mounts.get(key) === current;
      }};
    }
    return undefined;
  }
  // An unmounted share leaves an empty folder at the same path. Only wait
  // for an already supervised share, never open one on behalf of a file read.
  async waitForMacRemount(file: string): Promise<boolean> {
    if (process.platform !== 'darwin') return false;
    for (const [key, mount] of this.mounts) {
      const directory = this.fixedDirectory(mount.record);
      if (!file.startsWith(directory + path.sep)) continue;
      const mounted = async () => {
        const current = this.mounts.get(key);
        if (!current || this.fixedDirectory(current.record) !== directory) return false;
        return await readableMacVolume(directory) !== undefined && this.mounts.get(key) === current;
      };
      const deadline = Date.now() + 10_000;
      if (await mounted()) return false;
      // During handoff a new worker may take over the same registered key.
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (await mounted()) return true;
      }
      throw Error('Project share is reconnecting. Retry the file operation shortly.');
    }
    return false;
  }
  async hasWindowsDrive(employeeId: string, groupId: string, teamId: string | undefined, directory: string, subdirectory = '') {
    if (!this.views) return false;
    for (const [key,mount] of this.mounts) {
      const { record, remote, directory: root } = mount;
      if (!remote || !root || record.scope.employeeId !== employeeId ||
          record.folder.account_group_id !== groupId || record.folder.team_id !== teamId) continue;
      const parts = subdirectory ? subdirectory.split('/') : [];
      if (parts.some(part => !part || part === '.' || part === '..' || /[:\\]/.test(part))) return false;
      if (path.relative(path.join(root,...parts),directory) && path.relative(path.join(remote,...parts),directory)) continue;
      const canonical = await realpath(directory).catch(() => undefined);
      return !!canonical && !path.relative(path.join(remote,...parts),canonical) &&
        await canReadProjectDirectory(directory) && this.mounts.get(key) === mount;
    }
    return false;
  }
  private generation = 0;
  async stopAll() {
    this.generation++;
    this.reconnectAfter.clear();
    const mounts = [...this.mounts.values()];
    this.mounts.clear();
    this.failures.clear();
    this.failureCounts.clear();
    this.nextNetworkRetry.clear();
    this.localViews.clear();
    const stopped = new Set<number>();
    for (const mount of mounts) {
      mount.closeWindows?.();
      if (mount.workerPid) {
        stopWorker(mount.workerPid);
        stopped.add(mount.workerPid);
      }
    }
    await this.views?.prune(new Set());
    if (process.platform !== 'darwin') return;
    // A detached worker can predate startup or have no binding to adopt.
    // Its PID file alone is never authority to signal a process group.
    const root = this.profileDirectory();
    const entries = await readdir(root, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const run = promisify(execFile);
    for (const file of entries) {
      const group = /^aglit-smb-([a-zA-Z0-9._-]+)\.worker\.json$/.exec(file.name)?.[1];
      if (!file.isFile() || !group) continue;
      const directory = path.join(root, 'aglit-smb-' + group);
      const worker = await this.runningWorker(directory);
      if (!worker || stopped.has(worker.pid)) continue;
      const { pid, script } = worker;
      if (!script || path.basename(script) !== 'project-mount-worker.cjs') continue;
      const options = { encoding: 'utf8' as const, timeout: 3000 };
      const info: string[] = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', '2', '-Fpgufn'], options)
        .then(result => result.stdout.split('\n'), () => []);
      if (!info.includes('p' + pid) || !info.includes('g' + pid) || !info.includes('u' + process.getuid?.()) ||
          !info.includes('n' + directory + '.worker.log')) continue;
      if ((await container.resolve(SystemSettingsService).getSettings()).projectSyncEnabled !== false) return;
      const command = await run('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], options)
        .then(result => result.stdout.trim(), () => '');
      if (command.endsWith(' ' + script)) stopWorker(pid);
    }
  }
  async open(record: FolderSyncRecord, authentication?: Authentication, foreground = false): Promise<string> {
    const generation = this.generation;
    const assertEnabled = () => {
      if (generation !== this.generation) throw Error('Project Sync stopped during mount');
    };
    if ((await container.resolve(SystemSettingsService).getSettings()).projectSyncEnabled === false)
      throw Error('Project Sync is off');
    assertEnabled();
    if (!this.supports(record) || !record.folder.enabled) throw Error('Enabled SMB project required');
    const key = this.key(record);
    const existing = this.mounts.get(key);
    if (existing) {
      const directory = await existing.ready;
      // The macOS mount worker reconnects a dropped share at the same folder; wait for it.
      const mac = process.platform === 'darwin';
      const deadline = Date.now() + 30_000;
      for (let waited = 0; ; waited += 1000) {
        const own = mac ? await readableMacVolume(directory)
          : await stat(directory).then(info => info.dev, () => undefined);
        if (own !== undefined && (mac || own === existing.volume)) {
          if (existing.closeWindows && !await this.hasWindowsDrive(record.scope.employeeId,
              record.folder.account_group_id!,record.folder.team_id,directory)) {
            // A transient SMB enumeration error is not proof the drive disappeared.
            // Never return an unverified directory or close a successor's mapping.
            if (waited >= 2000 || this.mounts.get(key) !== existing) break;
            await new Promise(resolve => setTimeout(resolve, 1000));
            assertEnabled();
            continue;
          }
          if (this.mounts.get(key) !== existing) break;
          existing.volume = own;
          return directory;
        }
        // Only the Mac worker remounts in place. A Windows worker owns a single
        // mapping and must be replaced if the drive disappears or changes volume.
        if (this.mounts.get(key) !== existing || (mac ? Date.now() >= deadline : waited >= 2000)) break;
        if (existing.closeWindows && own !== undefined && own !== existing.volume) break;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (this.mounts.get(key) !== existing) {
        assertEnabled();
        if (existing.closeWindows && !this.mounts.has(key)) {
          // Only a dropped established volume can schedule this authorized
          // re-open. Never resurrect a removed registration or replay a code.
          await existing.reconnecting;
          assertEnabled();
          const replacement = this.mounts.get(key);
          if (!replacement || authentication) throw Error('Project mount changed');
          const next = await replacement.ready;
          assertEnabled();
          if (this.mounts.get(key) !== replacement || next !== replacement.directory)
            throw Error('Project mount changed');
          return next;
        }
        return this.open(record, authentication, foreground);
      }
      if (existing.closeWindows) {
        this.mounts.delete(key);
        existing.closeWindows();
        return this.open(record, authentication, foreground);
      }
      throw Error('Project share disconnected. Open it again.');
    }
    assertEnabled();
    const failure = this.status(record).failure;
    if (failure && !authentication && (!foreground || failure.challengeId)) throw Error(failure.message);
    if (authentication && authentication.challenge_id !== failure?.challengeId) throw Error('Project confirmation expired');
    this.failures.delete(key);
    if (process.platform === 'win32') {
      const pending = Promise.resolve().then(async () => {
        const {sshTunnels} = await import('../remote/ssh-tunnel-service');
        if (this.mounts.get(key) !== mount) throw Error('Project mount cancelled');
        const volume = await sshTunnels(this.storage).mountWindowsProject(record, authentication, foreground);
        let view: Awaited<ReturnType<WindowsProjectProjections['show']>>;
        let disconnected = false;
        const current = () => !disconnected && generation === this.generation && this.mounts.get(key) === mount;
        const release = () => {
          const dropped = current() && !!mount.directory;
          disconnected = true;
          // Failed setup stays owned by pending.catch so its challenge/backoff is recorded.
          if (dropped) this.mounts.delete(key);
          void view?.close().catch(() => console.warn('[Aglit Drive] Link cleanup deferred'));
          // One bounded recovery sequence per dropped binding per minute.
          // The first attempt often races the source's own restart.
          if (!dropped || !this.recoverWindows || (this.reconnectAfter.get(key) ?? 0) > Date.now()) return;
          this.reconnectAfter.set(key, Date.now() + 60_000);
          const recover = this.recoverWindows;
          mount.reconnecting = (async () => {
            const deadline = Date.now() + 45_000;
            let delay = 1000;
            for (let attempt = 0; attempt < 3; attempt++) {
              await new Promise<void>(resolve => setTimeout(resolve, delay).unref());
              if (generation !== this.generation || this.mounts.has(key) || Date.now() >= deadline) return;
              try {
                // Recheck current registration and authorization on every attempt.
                await recover(key);
                return;
              } catch (error) {
                const failure = this.failures.get(key);
                const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
                if (!failure || failure.requiresPairing || failure.challengeId || !(cause instanceof Error) ||
                    !windowsRetryableFailures.includes(cause.message))
                  throw error;
                delay = Math.max(0, failure.until - Date.now()) + 250 + Math.floor(Math.random() * 750);
                if (attempt === 2 || Date.now() + delay >= deadline) throw error;
              }
            }
          })().catch(() => console.warn('[Project Sync] Windows reconnect deferred to the next mount pass'));
        };
        void volume.closed.then(release, release);
        mount.closeWindows = volume.close;
        try {
          if (!current() || !await canReadProjectDirectory(volume.directory) || !current())
            throw Error('Project volume is unavailable');
          view = await this.views!.show(record,key,volume.directory).catch(() => {
            console.warn('[Aglit Drive] Project link unavailable');
            return undefined;
          });
          const directory = view?.directory ?? volume.directory;
          const stats = await stat(directory);
          if (!stats.isDirectory() || path.relative(volume.directory,await realpath(directory)) || !current())
            throw Error('Windows project target changed');
          mount.volume = stats.dev;
          mount.remote = volume.directory;
          mount.directory = directory;
          this.mounted(key, record);
          return directory;
        } catch (error) {
          volume.close();
          await view?.close().catch(() => undefined);
          throw error;
        }
      });
      // A foreground open can join a background attempt. Publish the same
      // sanitized result to every waiter and count this failure only once.
      const ready: Promise<string> = pending.catch(async (error: unknown): Promise<never> => {
        const {RemoteModelAuthenticationRequired} = await import('../provider/remote-model-connection-client');
        // A closed volume can already have a successor. Never delay that new mount.
        const current = this.mounts.get(key);
        const remember = generation === this.generation && current === mount;
        if (current === mount) this.mounts.delete(key);
        const challenge = error instanceof RemoteModelAuthenticationRequired ? error : undefined;
        if (needsProjectPairing(error)) {
          const message = projectPairingMessage;
          if (remember) this.rememberFailure(key, { message, requiresPairing: true,
            challengeId: challenge?.challengeId, consoleUrl: challenge?.consoleUrl }, Boolean(challenge));
          throw Error(message);
        }
        // The project picker reads this cached message on later opens. Never
        // expose a raw transport error, which can contain machine-specific data.
        const reason = error instanceof Error ? error.message : '';
        let message = 'Project volume is unavailable. Open the project to retry.';
        if (reason === 'Project source identity changed' || reason === 'Project owner or enrollment changed')
          message = 'Check that this computer and the project source are both approved for the project team.';
        else if (reason === 'Windows SMB mapping timed out' || reason === 'Windows project connection timed out')
          message = 'The Windows project connection timed out. Check the source computer and retry.';
        else if (reason === 'Opening this project requires the Windows SMB client with alternate TCP port support (Windows 11 24H2 or later).' ||
            /^Windows could not connect the encrypted project share( \(Windows error (\d{1,6}|0x[A-F0-9]{8})\))?$/.test(reason))
          message = reason;
        const networkGroup = this.networkGroup(record, reason);
        if (networkGroup) message = 'Project connection interrupted. Retrying automatically.';
        if (remember) this.rememberFailure(key, { message, networkGroup });
        throw Object.defineProperty(Error(message), 'cause', { value: error, configurable: true, writable: true });
      });
      const mount: Mount = { ready, record };
      this.mounts.set(key, mount);
      return ready;
    }
    // One fixed folder per profile and project, kept across reconnects and app restarts.
    const directory = this.fixedDirectory(record);
    const script = this.workerScript();
    await mkdir(path.dirname(directory), { recursive: true, mode: 0o700 });
    const revision = await mountClientRevision(script);
    let adopted = await this.runningWorker(directory);
    const mismatch = adopted && adopted.binding !== key;
    await writeFile(directory + '.worker.want', mismatch ? revision + ':handoff' : revision, { mode: 0o600 });
    if (mismatch)
      throw Error('Existing mount has no matching project and source identity. Leave it in place until disconnected.');
    if (adopted && !adopted.script) {
      // Workers from before the hand-over (5.0.25152-5.0.25163) never read the want file:
      // retire them once, so later fixes reach the share.
      stopWorker(adopted.pid);
      for (let waited = 0; waited < 30_000 && alive(adopted.pid); waited += 500) await new Promise(resolve => setTimeout(resolve, 500));
      adopted = alive(adopted.pid) ? adopted : undefined;
    }
    assertEnabled();
    if (adopted) {
      // A worker started by an earlier app (before a restart or update) still holds this share.
      const pid = adopted.pid;
      const ready = this.waitForMount(directory, pid).then(() => { mount.directory = directory; return directory; });
      const mount: Mount = { ready, record, workerPid: pid };
      this.mounts.set(key, mount);
      const watch = setInterval(() => {
        if (this.mounts.get(key) !== mount) { clearInterval(watch); return; }
        if (!mount.directory || alive(pid)) return;
        clearInterval(watch);
        if (this.mounts.get(key) !== mount) return;
        this.mounts.delete(key);
        // Handed over (or ended): start this app's worker now instead of at the next keep-mounted pass.
        void this.open(record).catch(error => console.warn('[Project Sync] Reopen of ' + record.folder.account_group_id + ' failed: ' + (error?.message || error)));
      }, 5000);
      watch.unref();
      try {
        return await ready;
      } catch (error) {
        clearInterval(watch);
        if (this.mounts.get(key) === mount) {
          this.mounts.delete(key);
          // A retiring worker can exit before the first mount probe succeeds.
          // Its watcher no longer owns the key, so finish that handoff here.
          if (!alive(pid)) return this.open(record);
        }
        throw error;
      }
    }
    const log = openSync(directory + '.worker.log', 'a', 0o600);
    // Detached, logging to its own file: the worker must outlive this app (see project-mount-worker.cjs).
    const child = fork(script, [], {
      execPath: PathManager.getNodeExecutablePath(), execArgv: [], detached: true,
      env: { ...process.env, AGLIT_PROJECT_MOUNT_PROFILE: this.profile },
      stdio: ['ignore', 'ignore', log, 'ipc'],
    });
    closeSync(log);
    child.unref();
    const ready = new Promise<string>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', () => {
        if (this.mounts.get(key) === mount) this.mounts.delete(key);
        reject(Error('Project share closed before it was mounted'));
      });
      child.once('message', async (message: { directory?: string; error?: string; challengeId?: string; consoleUrl?: string; phase?: ChallengePhase }) => {
        if (message.error) {
          this.rememberFailure(key, { message: message.error, challengeId: message.challengeId,
            consoleUrl: message.consoleUrl, phase: message.phase, networkGroup: this.networkGroup(record, message.error) });
          reject(Error(message.error));
          return;
        }
        try {
          if (!message.directory || !path.isAbsolute(message.directory)) throw Error('Missing mounted project directory');
          const volume = await stat(message.directory);
          if (!volume.isDirectory() || volume.dev === (await stat(path.dirname(message.directory))).dev)
            throw Error('Project volume is unavailable');
          assertEnabled();
          mount.directory = message.directory;
          this.mounted(key, record);
          resolve(message.directory);
        } catch (error) { if (child.pid) stopWorker(child.pid); reject(error); }
      });
    });
    const mount: Mount = { ready, record, workerPid: child.pid };
    this.mounts.set(key, mount);
    child.send({ revision, binding: key, groupId: record.folder.account_group_id, directory, authentication, foreground, phase: failure?.phase });
    return ready;
  }
  private profileDirectory() {
    const profile = createHash('sha256').update(this.profile).digest('hex').slice(0, 12);
    return path.join(os.homedir(), '.aglit-ai', 'project-mounts', profile);
  }
  private fixedDirectory(record: FolderSyncRecord) {
    return path.join(this.profileDirectory(), 'aglit-smb-' + record.folder.account_group_id);
  }
  private workerScript() {
    const source = process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_SOURCE_ROOT;
    return source ? path.join(source, 'packages/cli/src/project-mount-worker.cjs')
      : path.join(
        process.resourcesPath || process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT || PathManager.getAppInstallationPath(),
        'project-smb/client/project-mount-worker.cjs',
      );
  }
  private async runningWorker(directory: string): Promise<{ pid: number; binding?: string; script?: string } | undefined> {
    const recorded = await readFile(directory + '.worker.json', 'utf8').then(text => JSON.parse(text) as { pid?: unknown; binding?: unknown; script?: unknown }, () => undefined);
    const pid = Number(recorded?.pid);
    if (!Number.isSafeInteger(pid) || pid <= 1 || !alive(pid)) return undefined;
    return { pid, binding: typeof recorded?.binding === 'string' ? recorded.binding : undefined, script: typeof recorded?.script === 'string' ? recorded.script : undefined };
  }
  /** The adopted worker reconnects on its own; wait until its share answers at the fixed folder. */
  private async waitForMount(directory: string, pid: number) {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      if (await readableMacVolume(directory) !== undefined && alive(pid)) return;
      if (!alive(pid)) throw Error('Project share closed before it was mounted');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw Error('Project share is reconnecting; try again shortly');
  }
}

// A worker only checks for a stop between connections; a healthy session ignores it. The
// worker leads its own process group (detached), so signal the group: its SSH forward ends,
// the session closes and the worker exits (Mike, 2026-12-09: four retired workers stayed up).
function stopWorker(pid: number) {
  try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
}
function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
