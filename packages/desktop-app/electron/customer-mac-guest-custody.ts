import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Transform, Readable } from 'node:stream';
import { dialog, shell } from 'electron';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, sameLocalOsSession, type CustomerLocalOsPrincipal } from './customer-local-os-owner';
import { readNativePhysicalHostBinding } from '../api/src/services/user/local-host-hardware';
import { CustomerGuestRestoreJournal } from './customer-guest-restore-journal';
import { installCustomerTartRuntime } from './customer-tart-runtime';
import type { NativeCustomerGuestCustody, NativeCustomerGuestEnrollment } from './customer-mac-guest-authority';
import { validateLocalMacGuestOptions } from './local-mac-guest';
import {
  customerGuestSshOptions, customerGuestStopCommand, installCustomerGuestApp,
  restoreCustomerMacGuest, shellQuote, type CustomerGuestArtifact,
} from './customer-mac-guest-provisioning';

const execute = promisify(execFile);
const namespace = 'customer-local-native-guest-enrollments-v2';
const team = '8DVJD3J343';
const name = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const sameIdentity = sameLocalOsIdentity;
const sameOwner = sameLocalOsSession;
interface StoredEnrollment extends NativeCustomerGuestEnrollment {
  kind: 'customer-local-native-guest-v2';
  identitySha256: string;
  knownHostsSha256: string;
  installedAsarSha256: string;
}
export interface CustomerMacGuestCustodyDependencies {
  storage: FileStorageManager;
  profile: string;
  /** Native app.getAppPath()/process.resourcesPath resolution, never a request field. */
  appBundle: string;
  /** Resolves actual local OS ownership in native main-process composition. */
  localPrincipal(): Promise<CustomerLocalOsPrincipal>;
  assertRuntime(): void;
  onProgress?(status: { vmId: string; phase: string; downloadedBytes?: number }): void;
  startLocalBootstrap?(enrollment: NativeCustomerGuestEnrollment, ssh: readonly string[], destination: string,
    signal: AbortSignal): Promise<{ close(): Promise<void>; configuration: Promise<{ agentId?: string; readiness?: 'installed' | 'ready' }> }>;
  startModelTransport?(enrollment: NativeCustomerGuestEnrollment, ssh: readonly string[], destination: string,
    signal: AbortSignal): Promise<{ close(): Promise<void>; configuration: Promise<{ agentId: string }> }>;
}

/** Main-process owner of fresh restore receipts, SSH trust, publisher and cancellation. */
export class CustomerMacGuestCustody implements NativeCustomerGuestCustody {
  private closed = false;
  private busy = false;
  private setupOpening = false;
  private cancellation = new AbortController();
  private readonly setupProcesses = new Map<string, ChildProcess>();
  private readonly modelTransports = new Map<string, { close(): Promise<void> }>();
  private readonly configurationStates = new Map<string, { state: 'installed' | 'bootstrapping' | 'waiting-for-login' | 'ready' | 'error'; agentId?: string }>();
  private pendingVm?: string;
  private tart?: string;
  private tartSha256?: string;
  private readonly setupScopes = new Map<string, () => Promise<void>>();
  private publisherCheckedAt = 0;
  private activeScope?: () => Promise<void>;
  private polling = false;
  private progress?: { vmId: string; phase: string; downloadedBytes?: number };
  private digestCache = new Map<string, { signature: string; digest: string }>();
  private readonly subscriptions = new Set<{ enrollment: NativeCustomerGuestEnrollment; revoke: () => void }>();
  private readonly root: string;
  private artifact?: CustomerGuestArtifact;
  private installedDigest?: string;
  private readonly poll: ReturnType<typeof setInterval>;
  constructor(private readonly deps: CustomerMacGuestCustodyDependencies) {
    this.root = path.join(deps.profile, 'customer-local-native-guests-v2');
    this.poll = setInterval(() => {
      if (this.polling) return;
      this.polling = true;
      void (async () => {
        if (this.activeScope) {
          try { await this.activeScope(); } catch { this.cancellation.abort(); }
        }
        for (const [vmId, scope] of this.setupScopes) {
          try { await scope(); }
          catch { this.setupProcesses.get(vmId)?.kill(); this.setupScopes.delete(vmId); }
        }
        for (const subscription of this.subscriptions) {
          try { await this.assertLive(subscription.enrollment); }
          catch { this.subscriptions.delete(subscription); subscription.revoke(); }
        }
      })().finally(() => { this.polling = false; });
    }, 1000);
    this.poll.unref();
  }
  private async owner() {
    this.deps.assertRuntime();
    if (this.closed || this.cancellation.signal.aborted) throw new Error('Customer VM setup closed or revoked; restart the app');
    const principal = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
    if (principal.uid !== process.getuid?.() || principal.hostBinding !== await readNativePhysicalHostBinding(this.deps.profile))
      throw new Error('Native local OS owner changed');
    return Object.freeze({ ...principal });
  }
  private async scope(owner: CustomerLocalOsPrincipal, host: string) {
    if (!sameOwner(await this.owner(), owner) || await readNativePhysicalHostBinding(this.deps.profile) !== host)
      throw new Error('Local OS owner or physical host changed');
  }
  private async privateDirectory(directory: string) {
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
    const stat = await fs.promises.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077))
      throw new Error('Customer VM custody directory must be private and owned');
  }
  private async digest(file: string, privateFile = false) {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const before = await handle.stat();
      if (!before.isFile() || (privateFile && (before.uid !== process.getuid?.() || (before.mode & 0o077))))
        throw new Error('Invalid native custody file');
      const signature = [before.dev, before.ino, before.size, before.mtimeMs, before.ctimeMs, before.mode].join(':');
      const cached = this.digestCache.get(file);
      if (cached?.signature === signature) return cached.digest;
      const hash = createHash('sha256');
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
      const after = await handle.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
        throw new Error('Native custody file changed');
      const digest = hash.digest('hex'); this.digestCache.set(file, { signature, digest }); return digest;
    } finally { await handle.close(); }
  }
  private async verifyTart(file: string, appBundle?: string) {
    const real = await fs.promises.realpath(file);
    const requirement = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"';
    if (appBundle) {
      await this.command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, appBundle]);
      await this.command('/usr/sbin/spctl', ['--assess', '--type', 'execute', appBundle]);
    }
    await this.command('/usr/bin/codesign', ['--verify', '--strict', '-R', requirement, real]);
    if (!appBundle) await this.command('/usr/sbin/spctl', ['--assess', '--type', 'execute', real]);
    const version = await this.command(real, ['--version']);
    if (!/(?:^|\s)2\.32\.1(?:\s|$)/.test(version))
      throw new Error('This Aglit release requires the reviewed Tart 2.32.1 runtime');
    this.tartSha256 = await this.digest(real); this.tart = real; return real;
  }
  async tartExecutable() {
    if (this.tart) {
      if (await this.digest(this.tart) !== this.tartSha256) throw new Error('Enrolled Tart executable changed; restart setup');
      return this.tart;
    }
    const selected = await this.deps.storage.get<{ appBundle: string }>(namespace, 'tart-runtime');
    if (selected) {
      if (typeof selected.appBundle !== 'string' || !path.isAbsolute(selected.appBundle) || !selected.appBundle.endsWith('/tart.app'))
        throw new Error('Invalid native Tart runtime selection');
      return this.verifyTart(path.join(selected.appBundle, 'Contents/MacOS/tart'), selected.appBundle);
    }
    for (const bundle of [path.join(process.env.HOME ?? '', 'Applications/tart.app'), '/Applications/tart.app']) {
      try { return await this.verifyTart(path.join(bundle, 'Contents/MacOS/tart'), bundle); }
      catch { /* only an intact, publisher-verified application is eligible */ }
    }
    for (const file of [path.join(process.env.HOME ?? '', '.local/bin/tart'), '/opt/homebrew/bin/tart', '/usr/local/bin/tart']) {
      try { return await this.verifyTart(file); }
      catch { /* existing official command-line installations remain eligible */ }
    }
    throw new Error('Install the officially signed Tart application on this Mac before creating a VM.');
  }
  /** Native consent for a pinned official download or native selection of an installed app. */
  private async ensureTartRuntime(vmId: string, assertLive: () => Promise<void>) {
    await assertLive();
    try { return await this.tartExecutable(); }
    catch {
      await assertLive();
      const decision = await dialog.showMessageBox({ type: 'info',
        buttons: ['Cancel', 'View License', 'Download and Install Tart', 'Choose Installed Tart'], defaultId: 0, cancelId: 0,
        message: 'Install the VM runtime before creating your VM',
        detail: 'Aglit uses Tart 2.32.1 to create your VM. View its Fair Source license before continuing. It permits up to 100 CPU cores per entity; that limit does not apply to devices used by one individual. Download and Install verifies the official release checksum, publisher signature and macOS admission, and keeps the runtime with its license in your private Aglit profile. It requires no administrator password and does not copy an employee VM. Continuing confirms you can use Tart under its license.' });
      await assertLive();
      if (decision.response === 1) {
        await shell.openExternal('https://raw.githubusercontent.com/cirruslabs/tart/2.32.1/LICENSE');
        throw new Error('Review the Tart license, install its official application, then create your VM again.');
      }
      if (decision.response === 2) {
        await this.privateDirectory(this.root);
        try {
          await installCustomerTartRuntime({ root: this.root, signal: this.cancellation.signal, assertLive,
            progress: downloadedBytes => this.report({ vmId, phase: 'Installing VM runtime', downloadedBytes }),
            verifyAndSave: async appBundle => {
              await assertLive();
              await this.verifyTart(path.join(appBundle, 'Contents/MacOS/tart'), appBundle);
              await assertLive();
              await this.deps.storage.put(namespace, 'tart-runtime', { appBundle });
            },
          });
          await assertLive();
          return await this.tartExecutable();
        } catch (error) { this.tart = undefined; this.tartSha256 = undefined; throw error; }
      }
      if (decision.response !== 3) throw new Error('VM runtime setup cancelled');
      const owner = await this.owner();
      const host = await readNativePhysicalHostBinding(this.deps.profile);
      const selection = await dialog.showOpenDialog({ title: 'Choose the installed official Tart application',
        defaultPath: path.join(process.env.HOME ?? '', 'Applications'), properties: ['openFile'],
        filters: [{ name: 'Tart application', extensions: ['app'] }] });
      if (selection.canceled || selection.filePaths.length !== 1) throw new Error('Tart selection cancelled');
      const appBundle = await fs.promises.realpath(selection.filePaths[0]);
      if (!appBundle.endsWith('/tart.app')) throw new Error('Choose the complete official tart.app application');
      await this.scope(owner, host);
      const executable = await this.verifyTart(path.join(appBundle, 'Contents/MacOS/tart'), appBundle);
      await this.scope(owner, host);
      await this.deps.storage.put(namespace, 'tart-runtime', { appBundle });
      await this.scope(owner, host);
      return executable;
    }
  }
  private async command(executable: string, args: string[], timeout = 15000) {
    try { return (await execute(executable, args, { timeout, maxBuffer: 65536, encoding: 'utf8' })).stdout.trim(); }
    catch { throw new Error(`Customer setup command failed: ${path.basename(executable)}`); }
  }
  private async verifyPublisher(force = false) {
    const bundle = this.deps.appBundle;
    if (!path.isAbsolute(bundle) || !bundle.endsWith('.app')) throw new Error('Installed signed app required');
    const currentDigest = await this.digest(path.join(bundle, 'Contents/Resources/app.asar'));
    if (this.installedDigest && currentDigest !== this.installedDigest) throw new Error('Installed app changed; restart setup');
    if (!force && Date.now() - this.publisherCheckedAt < 5000) return;
    await this.command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
      `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`, bundle]);
    await this.command('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
    const bundleId = await this.command('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(bundle, 'Contents/Info.plist')]);
    if (bundleId !== 'ai.aglit.desktop') throw new Error('Shared installed Aglit app required');
    const digest = await this.digest(path.join(bundle, 'Contents/Resources/app.asar'));
    if (this.installedDigest && digest !== this.installedDigest) throw new Error('Installed app changed; restart setup');
    this.installedDigest = digest; this.publisherCheckedAt = Date.now();
  }
  private async appArtifact() {
    await this.verifyPublisher(true);
    await this.privateDirectory(this.root);
    if (!this.artifact) {
      const directory = await fs.promises.mkdtemp(path.join(this.root, 'publisher-'));
      const file = path.join(directory, 'Aglit.zip');
      await this.command('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', this.deps.appBundle, file], 180000);
      await fs.promises.chmod(file, 0o600);
      await this.verifyPublisher(true);
      this.artifact = { file, sha256: await this.digest(file, true) };
    }
    if (await this.digest(this.artifact.file, true) !== this.artifact.sha256) throw new Error('Publisher archive changed');
    return this.artifact;
  }
  private report(status: { vmId: string; phase: string; downloadedBytes?: number }) {
    this.progress = status; this.deps.onProgress?.(status);
  }
  private revokeVm(vmId: string) {
    for (const subscription of this.subscriptions) {
      if (subscription.enrollment.options.vmId === vmId) {
        this.subscriptions.delete(subscription); subscription.revoke();
      }
    }
  }
  async create(): Promise<{ vmId: string; restoreId: string }> {
    const vmId = 'aglit-' + randomUUID();
    await this.owner();
    const existing = await this.deps.storage.get<unknown>(namespace, 'current');
    if (await this.deps.storage.get<unknown>('customer-native-guest-enrollments', 'current'))
      throw new Error('An existing account-bound VM setup must be explicitly migrated before creating a local VM; its VM and receipts have been preserved');
    if (existing || this.pendingVm || this.busy) throw new Error('Finish the existing VM setup before creating another VM');
    this.busy = true;
    try {
      const owner = await this.owner();
      const host = await readNativePhysicalHostBinding(this.deps.profile);
      const live = () => this.scope(owner, host);
      this.activeScope = live;
      await this.verifyPublisher(true);
      await this.command(await this.ensureTartRuntime(vmId, live), ['--version']);
      const decision = await dialog.showMessageBox({ type: 'question', buttons: ['Cancel', 'Create VM'], defaultId: 0, cancelId: 0,
        message: 'Create a fresh macOS virtual machine?', detail: `Download Apple's latest supported macOS restore image and create ${vmId} on this Mac. Existing VMs and employee profiles will not be copied or replaced. macOS setup and Remote Login must then be completed inside the new VM.` });
      if (decision.response !== 1) throw new Error('VM creation cancelled');
      await live();
      await this.privateDirectory(this.root);
      const directory = await fs.promises.mkdtemp(path.join(this.root, 'restore-'));
      try {
        await this.verifyPublisher(true);
        const helper = path.join(this.deps.appBundle, 'Contents/Resources/customer-restore-image');
        const url = new URL(await this.command(helper, [], 60000));
        if (url.protocol !== 'https:' || url.username || url.password || url.port ||
            !['updates.cdn-apple.com', 'updates-http.cdn-apple.com'].includes(url.hostname) || !url.pathname.endsWith('.ipsw'))
          throw new Error('Native Apple restore catalog returned an unsupported URL');
        this.report({ vmId, phase: 'Downloading macOS' });
        const response = await fetch(url, { redirect: 'error', signal: this.cancellation.signal });
        if (!response.ok || !response.body) throw new Error('Apple restore download unavailable');
        try {
          const length = response.headers.get('content-length');
          const imageBytes = length && /^[1-9][0-9]*$/.test(length) ? Number(length) : NaN;
          if (!Number.isSafeInteger(imageBytes) || imageBytes <= 0 || imageBytes > 32 * 1024 ** 3 ||
              (response.headers.get('content-encoding') ?? 'identity') !== 'identity')
            throw new Error('Apple restore download size unavailable or exceeds the installer limit; retry before downloading');
          // The verified restore stages a second IPSW in os.tmpdir(). Reserve 64 GiB
          // for the fresh guest and workspace; this is installer policy, not an OS minimum.
          const required = 2 * imageBytes + 64 * 1024 ** 3;
          for (const location of [directory, os.tmpdir(), os.homedir()]) {
            let available: number;
            try {
              await live();
              const capacity = await this.command(helper, ['--important-capacity', location], 10000);
              if (!/^(0|[1-9][0-9]{0,15})$/.test(capacity)) throw new Error('Invalid native capacity');
              available = Number(capacity);
              if (!Number.isSafeInteger(available)) throw new Error('Invalid native capacity');
            } catch {
              // Older helper/unsupported filesystem: retain conservative immediate free space.
              const space = await fs.promises.statfs(location);
              available = space.bavail * space.bsize;
              if (!Number.isSafeInteger(available) || available < 0) throw new Error('Available storage could not be determined');
            }
            await live();
            if (available < required) {
              await live();
              await dialog.showMessageBox({ type: 'warning', buttons: ['OK'],
                message: 'More free space is needed to create your VM',
                detail: `Free at least ${Math.ceil(required / 1024 ** 3)} GiB on this Mac and try again. Setup needs temporary space for two macOS restore-image copies and reserves 64 GiB for the VM and its workspace. No macOS download has been saved.` });
              throw new Error('Not enough free space to create the VM');
            }
          }
        } catch (error) { await response.body.cancel(); throw error; }
        const expectedBytes = Number(response.headers.get('content-length'));
        const file = path.join(directory, 'restore.ipsw');
        let downloadedBytes = 0; let last = 0;
        const hash = createHash('sha256');
        await pipeline(Readable.fromWeb(response.body as never), new Transform({ transform: (chunk, _encoding, callback) => {
          downloadedBytes += chunk.length; hash.update(chunk);
          if (downloadedBytes > expectedBytes) { callback(new Error('Apple restore download exceeded its declared size')); return; }
          if (downloadedBytes - last >= 16 * 1024 * 1024) { last = downloadedBytes; this.report({ vmId, phase: 'Downloading macOS', downloadedBytes }); }
          callback(null, chunk);
        } }), fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: this.cancellation.signal });
        if (downloadedBytes !== expectedBytes) throw new Error('Apple restore download size did not match its declared size');
        await live();
        await this.verifyPublisher(true);
        if (await this.command(helper, [file], 60000) !== 'supported-apple-restore')
          throw new Error('Apple restore image is incompatible with this Mac');
        const journal = new CustomerGuestRestoreJournal(this.deps.storage, owner, host, live);
        this.report({ vmId, phase: 'Creating fresh VM' });
        const restored = await restoreCustomerMacGuest(vmId, { file, sha256: hash.digest('hex') }, live, this.cancellation.signal, journal, await this.tartExecutable());
        this.pendingVm = vmId;
        // Persist the exact receipt lookup; a VM name alone can never be adopted later.
        await this.deps.storage.put(namespace, `restore:${vmId}`, { ...restored, owner, host });
        await this.deps.storage.put(namespace, 'current', { vmId, owner, host });
        await live();
        await this.openSetup();
        this.report({ vmId, phase: 'Complete macOS setup in the VM window' });
        return { vmId, ...restored };
      } finally { await fs.promises.rm(directory, { recursive: true, force: true }); }
    } finally { this.busy = false; this.activeScope = undefined; }
  }
  private async restore(vmId: string) {
    if (!name.test(vmId)) throw new Error('Invalid VM name');
    const owner = await this.owner(); const host = await readNativePhysicalHostBinding(this.deps.profile);
    const saved = await this.deps.storage.get<{ restoreId: string; owner: CustomerLocalOsPrincipal; host: string }>(namespace, `restore:${vmId}`);
    if (!saved || !sameIdentity(saved.owner, owner) || saved.host !== host) throw new Error('Fresh owner-bound restore receipt required');
    const journal = new CustomerGuestRestoreJournal(this.deps.storage, saved.owner, host, () => this.scope(owner, host));
    const receipt = await journal.read(saved.restoreId);
    if (!receipt || receipt.state !== 'created' || receipt.vmId !== vmId) throw new Error('Completed fresh restore required');
    return { owner, host, receipt };
  }
  async openSetup(signal?: AbortSignal): Promise<{ vmId: string }> {
    if (this.setupOpening) throw new Error('VM setup window is already opening');
    this.setupOpening = true;
    try {
      const vmId = await this.currentVm();
      await this.ensureCurrentSession(vmId);
      const { owner, host } = await this.restore(vmId);
      const live = () => this.scope(owner, host);
      await this.verifyPublisher(true);
      const executable = await this.tartExecutable();
      await live();
      await this.verifyPublisher(true);
      if (signal?.aborted) throw new Error('VM setup window request cancelled');
      const existing = this.setupProcesses.get(vmId);
      if (existing && existing.exitCode === null && !existing.killed) return { vmId };
      const child = spawn(executable, ['run', vmId], { stdio: 'ignore', signal: this.cancellation.signal });
      const abort = () => child.kill();
      signal?.addEventListener('abort', abort, { once: true });
      this.setupProcesses.set(vmId, child);
      this.setupScopes.set(vmId, live);
      const cleanup = () => {
        signal?.removeEventListener('abort', abort);
        if (this.setupProcesses.get(vmId) === child) {
          this.setupProcesses.delete(vmId); this.setupScopes.delete(vmId);
        }
      };
      child.once('exit', () => {
        if (this.setupProcesses.get(vmId) === child) this.revokeVm(vmId);
        cleanup();
      });
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', error => { cleanup(); reject(error); });
      });
      try {
        await live();
        if (signal?.aborted) throw new Error('VM setup window request cancelled');
      } catch (error) { child.kill(); throw error; }
      return { vmId };
    } finally { this.setupOpening = false; }
  }
  async setupInstructions(): Promise<{ publicKey: string; command: string; instructions: string }> {
    const vmId = await this.currentVm();
    await this.ensureCurrentSession(vmId);
    const { owner, host } = await this.restore(vmId);
    const directory = path.join(this.root, vmId); await this.privateDirectory(directory);
    const identity = path.join(directory, 'identity');
    try { await fs.promises.lstat(identity); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (await this.deps.storage.get<unknown>(namespace, vmId))
        throw new Error('Enrolled SSH identity is missing; regeneration is refused');
      await this.scope(owner, host);
      await this.command('/usr/bin/ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', `Aglit fresh VM ${vmId}`, '-f', identity]);
    }
    await this.digest(identity, true);
    const publicKey = await this.command('/usr/bin/ssh-keygen', ['-y', '-f', identity]) + ` Aglit fresh VM ${vmId}`;
    if (!/^ssh-ed25519 [A-Za-z0-9+/=]+ Aglit fresh VM [A-Za-z0-9._-]+$/.test(publicKey)) throw new Error('Invalid generated public key');
    await this.scope(owner, host);
    return { publicKey, command: `mkdir -p ~/.ssh && chmod 700 ~/.ssh && printf '%s\\n' ${shellQuote(publicKey)} >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`,
      instructions: 'Complete macOS setup in the new VM. Enable System Settings → General → Sharing → Remote Login for your VM account. Paste this public-key command into Terminal inside the VM, then enter that account username. No password or private key leaves native custody.' };
  }
  async enroll(sshUser: string): Promise<{ vmId: string; enrolled: true }> {
    const vmId = await this.currentVm();
    await this.ensureCurrentSession(vmId);
    if (!name.test(sshUser) || this.busy) throw new Error('Valid VM account username and idle setup required');
    this.busy = true;
    try {
      const { owner, host, receipt } = await this.restore(vmId);
      const live = () => this.scope(owner, host);
      await this.setupInstructions();
      const ip = await this.command(await this.tartExecutable(), ['ip', vmId]);
      if (isIP(ip) !== 4 || !(ip.startsWith('10.') || ip.startsWith('192.168.'))) throw new Error('Fresh VM private network address unavailable');
      const directory = path.join(this.root, vmId);
      const scanned = await this.command('/usr/bin/ssh-keyscan', ['-T', '8', '-t', 'ed25519', ip]);
      const lines = scanned.split('\n').filter(line => line && !line.startsWith('#'));
      if (lines.length !== 1 || !lines[0].startsWith(ip + ' ssh-ed25519 ')) throw new Error('A single fresh VM SSH host key is required');
      const key = lines[0].split(' ')[2];
      if (!/^[A-Za-z0-9+/=]+$/.test(key)) throw new Error('Invalid VM host key');
      const fingerprint = 'SHA256:' + createHash('sha256').update(Buffer.from(key, 'base64')).digest('base64').replace(/=+$/, '');
      const decision = await dialog.showMessageBox({ type: 'question', buttons: ['Cancel', 'Trust VM Key'], defaultId: 0, cancelId: 0,
        message: 'Verify the new VM SSH host key', detail: `Inside ${vmId}, run: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub\n\nOnly trust if it exactly matches:\n${fingerprint}\n\nThis enrolls ${sshUser} on the freshly restored VM, not another computer.` });
      if (decision.response !== 1) throw new Error('VM SSH trust cancelled');
      await live();
      const knownHostsFile = path.join(directory, 'known_hosts');
      const trustedLine = `aglit-guest-${vmId} ssh-ed25519 ${key}\n`;
      try { await fs.promises.writeFile(knownHostsFile, trustedLine, { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' ||
            await fs.promises.readFile(knownHostsFile, 'utf8') !== trustedLine)
          throw new Error('Existing native VM SSH trust changed; enrollment refused');
      }
      const options = validateLocalMacGuestOptions({ vmId, sshUser, sshIdentityFile: path.join(directory, 'identity'), sshKnownHostsFile: knownHostsFile });
      await this.command('/usr/bin/ssh', [...customerGuestSshOptions(options), `${sshUser}@${ip}`, 'test "$(sysctl -n hw.model)" = "VirtualMac2,1" || case "$(sysctl -n hw.model)" in VirtualMac*) exit 0;; *) exit 1;; esac']);
      const enrollment: StoredEnrollment = { kind: 'customer-local-native-guest-v2', owner, hostEnrollmentId: host,
        restoreId: receipt.restoreId, restoreSha256: receipt.ipswSha256, revision: randomUUID(), options,
        artifact: await this.appArtifact(), publisherTeamId: team, expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        identitySha256: await this.digest(options.sshIdentityFile, true), knownHostsSha256: await this.digest(knownHostsFile, true), installedAsarSha256: this.installedDigest! };
      await live(); await this.deps.storage.put(namespace, vmId, enrollment); await live();
      return { vmId, enrolled: true };
    } finally { this.busy = false; }
  }
  /** Immutable restore receipt stays bound to its original native OS session; new capability
   * requires the same local OS owner, original physical host, and native consent. */
  private async ensureCurrentSession(vmId: string) {
    const { owner, host } = await this.restore(vmId);
    const saved = await this.deps.storage.get<{ vmId: string; owner: CustomerLocalOsPrincipal; host: string }>(namespace, 'current');
    if (!saved || saved.vmId !== vmId || saved.host !== host || !sameIdentity(saved.owner, owner))
      throw new Error('Original customer VM owner required');
    if (sameOwner(saved.owner, owner)) return;
    const decision = await dialog.showMessageBox({ type: 'question', buttons: ['Cancel', 'Continue VM Setup'], defaultId: 0, cancelId: 0,
      message: 'Continue your existing VM in this app session?', detail: `Authorize this app session to continue ${vmId} on its original Mac. The original restore receipt, VM, private SSH identity and host-key trust are preserved. Previous app-session activations remain revoked.` });
    if (decision.response !== 1) throw new Error('VM session renewal cancelled');
    await this.scope(owner, host);
    const after = await this.deps.storage.get<unknown>(namespace, 'current');
    if (JSON.stringify(after) !== JSON.stringify(saved)) throw new Error('VM ownership changed during confirmation');
    await this.restore(vmId);
    await this.deps.storage.put(namespace, 'current', { ...saved, owner });
    await this.scope(owner, host);
  }
  private async verifyEnrollmentProvenance(saved: StoredEnrollment) {
    if (saved.kind !== 'customer-local-native-guest-v2' || saved.publisherTeamId !== team ||
        !Number.isSafeInteger(saved.expiresAt) || saved.expiresAt <= 0 ||
        typeof saved.revision !== 'string' || !/^[a-f0-9-]{36}$/.test(saved.revision))
      throw new Error('Original customer enrollment required');
    const { receipt } = await this.restore(saved.options.vmId);
    if (receipt.restoreId !== saved.restoreId || receipt.ipswSha256 !== saved.restoreSha256)
      throw new Error('Customer VM restore provenance changed');
    const options = validateLocalMacGuestOptions(saved.options);
    const directory = path.join(this.root, options.vmId);
    if (options.sshIdentityFile !== path.join(directory, 'identity') || options.sshKnownHostsFile !== path.join(directory, 'known_hosts') ||
        await this.digest(options.sshIdentityFile, true) !== saved.identitySha256 ||
        await this.digest(options.sshKnownHostsFile, true) !== saved.knownHostsSha256)
      throw new Error('Customer VM SSH enrollment changed');
    await this.verifyPublisher();
    await this.tartExecutable();
    if (saved.installedAsarSha256 !== this.installedDigest) throw new Error('VM publisher build differs from the installed app');
    if (path.resolve(saved.artifact.file) !== saved.artifact.file || !saved.artifact.file.startsWith(this.root + path.sep) || await this.digest(saved.artifact.file, true) !== saved.artifact.sha256)
      throw new Error('Customer VM publisher artifact changed');
  }
  /** Called only by the explicit activation action, never background polling or metadata. */
  async renew(): Promise<void> {
    const vmId = await this.currentVm();
    const { owner, host } = await this.restore(vmId);
    const saved = await this.deps.storage.get<StoredEnrollment>(namespace, vmId);
    if (!saved || !sameIdentity(saved.owner, owner) || saved.hostEnrollmentId !== host)
      throw new Error('Complete your original VM enrollment before activation');
    if (sameOwner(saved.owner, owner) && Date.now() < saved.expiresAt) return;
    const current = await this.deps.storage.get<unknown>(namespace, 'current');
    if (this.busy) throw new Error('VM setup is busy');
    this.busy = true;
    try {
      await this.verifyEnrollmentProvenance(saved);
      await this.verifyPublisher(true);
      const decision = await dialog.showMessageBox({ type: 'question', buttons: ['Cancel', 'Renew VM Access'], defaultId: 0, cancelId: 0,
        message: 'Renew access to your existing VM?', detail: `Grant this authenticated login a fresh 24-hour activation for ${vmId} on its original Mac. Keep the same restore receipt, private SSH identity, pinned host key and verified app. Previous activations remain revoked. No new VM or credential transfer is performed.` });
      if (decision.response !== 1) throw new Error('VM activation renewal cancelled');
      await this.scope(owner, host);
      const after = await this.deps.storage.get<unknown>(namespace, vmId);
      if (JSON.stringify(after) !== JSON.stringify(saved) ||
          JSON.stringify(await this.deps.storage.get<unknown>(namespace, 'current')) !== JSON.stringify(current))
        throw new Error('VM enrollment changed during renewal');
      await this.verifyEnrollmentProvenance(saved);
      await this.verifyPublisher(true);
      await this.scope(owner, host);
      const renewed = { ...saved, owner, revision: randomUUID(), expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
      await this.deps.storage.put(namespace, vmId, renewed);
      for (const subscription of this.subscriptions) {
        if (subscription.enrollment.options.vmId === vmId) { this.subscriptions.delete(subscription); subscription.revoke(); }
      }
      await this.deps.storage.put(namespace, 'current', { vmId, owner, host });
      await this.scope(owner, host);
    } finally { this.busy = false; }
  }
  private async currentVm(): Promise<string> {
    const owner = await this.owner();
    const host = await readNativePhysicalHostBinding(this.deps.profile);
    const saved = await this.deps.storage.get<{ vmId: string; owner: CustomerLocalOsPrincipal; host: string }>(namespace, 'current');
    if (!saved || !name.test(saved.vmId) || !sameIdentity(saved.owner, owner) || saved.host !== host)
      throw new Error('Create a new VM in this setup first');
    this.pendingVm = saved.vmId; return saved.vmId;
  }
  async current(): Promise<{ state: 'new' | 'creating' | 'setup' | 'enrolled'; vmId?: string; phase?: string; downloadedBytes?: number; renewalRequired?: boolean; configuration?: { state: 'installed' | 'bootstrapping' | 'waiting-for-login' | 'ready' | 'error'; agentId?: string } }> {
    const owner = await this.owner();
    if (this.busy && this.activeScope && this.progress) return { state: 'creating', ...this.progress };
    const saved = await this.deps.storage.get<unknown>(namespace, 'current');
    if (!saved) return { state: 'new' };
    const vmId = await this.currentVm();
    await this.restore(vmId);
    const enrollment = await this.deps.storage.get<StoredEnrollment>(namespace, vmId);
    const current = await this.deps.storage.get<{ owner: CustomerLocalOsPrincipal }>(namespace, 'current');
    return { state: enrollment ? 'enrolled' : 'setup', vmId,
      ...(enrollment ? { configuration: this.configurationStates.get(enrollment.revision) } : {}), renewalRequired:
      !current || !sameOwner(current.owner, owner) || Boolean(enrollment && (!sameOwner(enrollment.owner, owner) || Date.now() >= enrollment.expiresAt)) };
  }
  async options() { await this.renew(); return (await this.resolve(await this.currentVm())).options; }
  async resolve(vmId: string): Promise<NativeCustomerGuestEnrollment> {
    if (vmId !== await this.currentVm()) throw new Error('Only the native current VM can be activated');
    const stored = await this.deps.storage.get<StoredEnrollment>(namespace, vmId);
    if (!stored || stored.kind !== 'customer-local-native-guest-v2') throw new Error('Complete fresh VM enrollment first');
    await this.assertLive(stored);
    return Object.freeze({ ...stored, owner: Object.freeze({ ...stored.owner }), options: Object.freeze({ ...stored.options }), artifact: Object.freeze({ ...stored.artifact }) });
  }
  async assertLive(enrollment: NativeCustomerGuestEnrollment): Promise<void> {
    await this.scope(enrollment.owner, enrollment.hostEnrollmentId);
    const saved = await this.deps.storage.get<StoredEnrollment>(namespace, enrollment.options.vmId);
    if (!saved || saved.kind !== 'customer-local-native-guest-v2' || saved.revision !== enrollment.revision ||
        JSON.stringify(saved.options) !== JSON.stringify(enrollment.options) || saved.expiresAt !== enrollment.expiresAt ||
        saved.restoreId !== enrollment.restoreId || saved.restoreSha256 !== enrollment.restoreSha256 ||
        saved.publisherTeamId !== team || enrollment.publisherTeamId !== team || Date.now() >= saved.expiresAt ||
        !sameOwner(saved.owner, enrollment.owner)) throw new Error('Customer VM enrollment changed or expired');
    if (saved.artifact.file !== enrollment.artifact.file || saved.artifact.sha256 !== enrollment.artifact.sha256)
      throw new Error('Customer VM publisher artifact changed');
    await this.verifyEnrollmentProvenance(saved);
    await this.scope(enrollment.owner, enrollment.hostEnrollmentId);
  }
  async confirmActivation(enrollment: NativeCustomerGuestEnrollment) {
    await this.assertLive(enrollment);
    await this.verifyPublisher(true);
    const result = await dialog.showMessageBox({ type: 'question', buttons: ['Cancel', 'Finish setup'], defaultId: 0, cancelId: 0,
      message: 'Set up Aglit inside your mini computer?', detail: `Install the verified Aglit app into ${enrollment.options.vmId}. Any selected AI accounts are copied only after a separate confirmation. Anywhere Access stays off. This grants no control of your physical Mac.` });
    await this.assertLive(enrollment);
    await this.verifyPublisher(true);
    return result.response === 1;
  }
  onRevoked(enrollment: NativeCustomerGuestEnrollment, revoke: () => void) {
    const subscription = { enrollment, revoke }; this.subscriptions.add(subscription);
    return () => { this.subscriptions.delete(subscription); };
  }
  async install(enrollment: NativeCustomerGuestEnrollment, ssh: readonly string[], destination: string, signal: AbortSignal) {
    await this.verifyPublisher(true);
    await installCustomerGuestApp(enrollment.options.vmId, enrollment.artifact, enrollment.publisherTeamId, ssh, destination,
      () => this.assertLive(enrollment), signal, enrollment.options.guestApiPort);
    const bootstrap = this.deps.startLocalBootstrap ?? this.deps.startModelTransport;
    if (!bootstrap) {
      await this.assertLive(enrollment);
      this.configurationStates.set(enrollment.revision, { state: 'installed' });
      return; // Local installation is valid without an account-backed model transport.
    }
    const transport = await bootstrap(enrollment, ssh, destination, signal);
    try {
      await this.assertLive(enrollment);
      if (signal.aborted) throw new Error('Customer activation cancelled');
      await this.modelTransports.get(enrollment.revision)?.close();
      this.modelTransports.set(enrollment.revision, transport);
      this.configurationStates.set(enrollment.revision, { state: this.deps.startLocalBootstrap ? 'bootstrapping' : 'waiting-for-login' });
      void transport.configuration.then(async result => {
        await this.assertLive(enrollment);
        if (this.modelTransports.get(enrollment.revision) === transport)
          this.configurationStates.set(enrollment.revision, {
            state: 'readiness' in result && result.readiness === 'installed' ? 'installed' : 'ready',
            ...(result.agentId ? { agentId: result.agentId } : {}),
          });
      }).catch(() => {
        if (!signal.aborted && this.modelTransports.get(enrollment.revision) === transport) {
          this.configurationStates.set(enrollment.revision, { state: 'error' });
          // A reachable dashboard is insufficient when owner/model setup failed.
          // Revoke this activation so Stop/Activate can establish a new transport.
          this.revokeVm(enrollment.options.vmId);
        }
      });
    } catch (error) { await transport.close(); throw error; }
  }
  async stop(enrollment: NativeCustomerGuestEnrollment, ssh: readonly string[], destination: string) {
    // Only authority-owned original transport arrives here, including after OAuth revocation.
    try {
      await this.command('/usr/bin/ssh', [...ssh, destination, customerGuestStopCommand(enrollment.options.vmId)], 15000);
    } finally {
      const transport = this.modelTransports.get(enrollment.revision);
      this.modelTransports.delete(enrollment.revision);
      if (this.configurationStates.get(enrollment.revision)?.state !== 'error')
        this.configurationStates.delete(enrollment.revision);
      await transport?.close();
    }
  }
  dispose() {
    if (this.closed) return;
    this.closed = true; this.cancellation.abort(); clearInterval(this.poll);
    for (const subscription of this.subscriptions) subscription.revoke();
    this.subscriptions.clear();
    for (const transport of this.modelTransports.values()) void transport.close();
    this.modelTransports.clear();
    this.configurationStates.clear();
    for (const child of this.setupProcesses.values()) child.kill();
    this.setupProcesses.clear(); this.setupScopes.clear();
  }
}
