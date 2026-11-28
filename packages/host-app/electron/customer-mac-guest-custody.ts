import type { ComputerSetupResources } from '../../host-setup-shared/src/contracts/customer-computer-resources';
import {readFactoryHostGuestState,readVendorHostGuestState,readReopenedVendorHostGuestState,factoryEnrollmentDigest,type FactoryHostGuestState} from './customer-mac-host-update-guest';
import {observeVendorGuestPresence} from './customer-vendor-guest-reopen';
import {generationHash,generationProcess,generationRead,currentGeneration} from './customer-host-generation-native';
import type {HostGenerationTicket,HostGenerationReady,VendorWarmRecord,VendorWarmIdentity} from './customer-host-generation-contract';
import {vendorWarmTicket,readVendorWarm,writeVendorWarm,vendorWarmCanonical,sameVendorWarm,vendorWarmActiveAcknowledged} from './customer-vendor-host-warm';
import type {CustomerTartUpdateTarget,CustomerTartWarmTarget} from './customer-tart-lifetime';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { CustomerMacFactoryConsumer } from './customer-mac-factory-consumer';
import { CustomerMacVendorConsumer, type VendorRecord } from './customer-mac-vendor-consumer';
import { customerMacVendorImage, isCustomerVendorPackage, parseCustomerVendorProvenance, type CustomerMacVendorProvenance } from './customer-mac-vendor-contract';
import { sealCustomerMacPublisherBundle } from './customer-mac-publisher-custody';
import { canonicalDesktopJson } from './customer-mac-desktop-credential-store';
import { validateCustomerMacFactoryRuntimeProvenance, type NativeCustomerMacFactoryRuntime, type CustomerMacFactoryRuntimeProvenance } from './customer-mac-factory-runtime-handoff';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { dialog, shell, safeStorage, type BrowserWindow } from 'electron';
import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, sameLocalOsSession, type CustomerLocalOsPrincipal } from '../../desktop-app/electron/customer-local-os-owner';
import { readNativePhysicalHostBinding } from '../../host-setup-shared/src/native/local-host-hardware';
import { CustomerGuestRestoreJournal } from './customer-guest-restore-journal';
import { installCustomerTartRuntime, customerTartRelease, customerVendorTartRelease, type CustomerTartRelease } from './customer-tart-runtime';
import { isCustomerControllerPackage } from '../../desktop-app/electron/customer-host-package';
import {acquireCustomerCliBootstrap} from '../../desktop-app/electron/customer-cli-bootstrap';
import {parseCustomerCliBootstrap} from '../../host-setup-shared/src/contracts/customer-cli-bootstrap.cjs';
import {installCustomerGuestLocalOwner} from './customer-guest-local-owner';
import {customerMacHostTransportCommand} from './customer-mac-cli-bootstrap';
import type { NativeCustomerGuestCustody, NativeCustomerGuestEnrollment } from '../../desktop-app/electron/customer-mac-guest-authority';
import { validateLocalMacGuestOptions, type LocalMacGuestOptions } from '../../desktop-app/electron/local-mac-guest';
import {
  customerGuestSshOptions, customerGuestStopCommand, installCustomerGuestApp,
  shellQuote,runCustomerGuestCommand,type CustomerGuestArtifact,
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
  restoreSha256: string;
}
interface StoredFactoryEnrollment extends NativeCustomerGuestEnrollment {
  kind: 'customer-local-factory-runtime-v1'; factoryProvenance: Readonly<CustomerMacFactoryRuntimeProvenance>;
  installedAsarSha256: string; restoreSha256?: never;
}
const factoryRuntimeNamespace = 'customer-local-factory-runtime-v1';
interface StoredVendorEnrollment extends NativeCustomerGuestEnrollment {
  kind: 'customer-local-vendor-runtime-v1'; vendorProvenance: Readonly<CustomerMacVendorProvenance>;
  installedAsarSha256: string; restoreSha256?: never; factoryProvenance?: never;
}
const vendorRuntimeNamespace='customer-local-vendor-runtime-v1';
export interface CustomerMacGuestCustodyDependencies {
  storage: Pick<FileStorageManager, 'get' | 'put'>;
  profile: string;
  /** Native app.getAppPath()/process.resourcesPath resolution, never a request field. */
  appBundle: string;
  /** Resolves actual local OS ownership in native main-process composition. */
  localPrincipal(): Promise<CustomerLocalOsPrincipal>;
  assertRuntime(): void;
  /** Source-held public qualification only; native caller revalidates its root scope. */
  qualificationConsent?():Promise<boolean>;
  onProgress?(status: { vmId: string; phase: string; downloadedBytes?: number }): void;
  startLocalBootstrap?(enrollment: NativeCustomerGuestEnrollment, ssh: readonly string[], destination: string,
    signal: AbortSignal): Promise<{ close(): Promise<void>; configuration: Promise<{ employeeId?: string; readiness?: 'installed' | 'ready' }> }>;
  startModelTransport?(enrollment: NativeCustomerGuestEnrollment, ssh: readonly string[], destination: string,
    signal: AbortSignal): Promise<{ close(): Promise<void>; configuration: Promise<{ employeeId: string }> }>;
}

/** Main-process owner of fresh restore receipts, SSH trust, publisher and cancellation. */
export class CustomerMacGuestCustody implements NativeCustomerGuestCustody {
  private closed = false;
  private busy = false;
  private setupOpening = false;
  private cancellation = new AbortController();
  private readonly setupProcesses = new Map<string, ChildProcess>();
  private readonly modelTransports = new Map<string, { close(): Promise<void> }>();
  private readonly configurationStates = new Map<string, { state: 'installed' | 'bootstrapping' | 'waiting-for-login' | 'ready' | 'error'; employeeId?: string }>();
  private pendingVm?: string;
  private tart?: string;
  private tartSha256?: string;
  private tartVersion?: string;
  private readonly setupScopes = new Map<string, () => Promise<void>>();
  private publisherBundle?: Promise<Awaited<ReturnType<typeof sealCustomerMacPublisherBundle>>>;
  private publisherCheck?: Promise<void>;
  private publisherAdmitted = false;
  private publisherFailed = false;
  private activeScope?: () => Promise<void>;
  private polling = false;
  private progress?: { vmId: string; phase: string; downloadedBytes?: number };
  private digestCache = new Map<string, { signature: string; digest: string }>();
  private readonly subscriptions = new Set<{ enrollment: NativeCustomerGuestEnrollment; revoke: () => void }>();
  private readonly root: string;
  private artifact?: CustomerGuestArtifact;
  private installedDigest?: string;
  private readonly poll: ReturnType<typeof setInterval>;
  private readonly factory: CustomerMacFactoryConsumer;
  private readonly vendor?: CustomerMacVendorConsumer;
  private vendorIssued?: {record: VendorRecord; saved: StoredVendorEnrollment};
  private vendorIssuing?: Promise<StoredVendorEnrollment>;
  private vendorReopening?:StoredVendorEnrollment;
  private vendorReopened?:FactoryHostGuestState;
  private vendorCleanup?:{record:VendorRecord;owner:CustomerLocalOsPrincipal};
  private vendorWarm?: {ticket:HostGenerationTicket;prepared:VendorWarmRecord;previous:StoredVendorEnrollment;incumbent:boolean;phase:'prepared'|'committed'|'active';activeProof?:HostGenerationReady};
  private hostUpdateHeld=false;
  private hostUpdateAttempted=false;
  private continuedPrevious?:StoredFactoryEnrollment;
  private continuedComplete=false;
  private continuationPublishing=false;
  private factoryIssued?: { runtime: NativeCustomerMacFactoryRuntime; saved: StoredFactoryEnrollment };
  private factoryIssuing?: Promise<StoredFactoryEnrollment | undefined>;
  constructor(private readonly deps: CustomerMacGuestCustodyDependencies) {
    this.root = path.join(deps.profile, 'customer-local-native-guests-v2');
    this.factory = new CustomerMacFactoryConsumer({ storage: deps.storage, profile: deps.profile, appBundle: deps.appBundle,
      localPrincipal: () => this.owner(), verifyPublisher: () => this.verifyPublisher(),
      protectedStorage: safeStorage,
      tartExecutable: (vmId, live, signal) => this.ensureTartRuntime(vmId, live, signal),
      progress: status => this.report(status), signal: this.cancellation.signal });
    if(isCustomerVendorPackage(path.join(deps.appBundle,'Contents/Resources')))
      this.vendor=new CustomerMacVendorConsumer({storage:deps.storage,profile:deps.profile,resources:path.join(deps.appBundle,'Contents/Resources'),
        signal:this.cancellation.signal,owner:()=>this.owner(),assertPublisher:()=>this.verifyPublisher(),
        tart:async(vmId,live,signal,existing)=>{
          if(!existing)return this.ensureTartRuntime(vmId,live,signal,customerVendorTartRelease);
          await live();if(signal.aborted)throw Error('VM runtime setup cancelled');
          const bundle=existing.tart.endsWith('/Contents/MacOS/tart')?path.resolve(existing.tart,'../../..'):undefined;
          const executable=await this.verifyTart(existing.tart,bundle,[customerTartRelease.version,customerVendorTartRelease.version],false);
          if(await this.digest(executable)!==existing.tartSha256)throw Error('Original enrolled Tart executable changed');
          await live();return executable;
        },progress:value=>this.report(value)});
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
    const physicalFs = require('original-fs') as typeof fs;
    const handle = await physicalFs.promises.open(file, physicalFs.constants.O_RDONLY | physicalFs.constants.O_NOFOLLOW);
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
  private async verifyTart(file: string, appBundle?: string, versions:readonly string[]=[customerTartRelease.version], save=true) {
    const real = await fs.promises.realpath(file);
    const requirement = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"';
    if (appBundle) {
      await this.command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, appBundle]);
      await this.command('/usr/sbin/spctl', ['--assess', '--type', 'execute', appBundle]);
    }
    await this.command('/usr/bin/codesign', ['--verify', '--strict', '-R', requirement, real]);
    if (!appBundle) await this.command('/usr/sbin/spctl', ['--assess', '--type', 'execute', real]);
    const version = await this.command(real, ['--version']);
    const matched=versions.find(value=>new RegExp('(?:^|\\s)'+value.replaceAll('.','\\.')+'(?:\\s|$)').test(version));
    if (!matched) throw new Error('This Aglit release requires the reviewed Tart '+versions.join(' or ')+' runtime');
    if(save){this.tartSha256 = await this.digest(real); this.tart = real;this.tartVersion=matched;}return real;
  }
  async tartExecutable(release:CustomerTartRelease=customerTartRelease) {
    const key=release===customerTartRelease?'tart-runtime':'tart-runtime-'+release.version;
    if (this.tart&&this.tartVersion===release.version) {
      if (await this.digest(this.tart) !== this.tartSha256) throw new Error('Enrolled Tart executable changed; restart setup');
      return this.tart;
    }
    const selected = await this.deps.storage.get<{ appBundle: string }>(namespace, key);
    if (selected) {
      if (typeof selected.appBundle !== 'string' || !path.isAbsolute(selected.appBundle) || !selected.appBundle.endsWith('/tart.app'))
        throw new Error('Invalid native Tart runtime selection');
      return this.verifyTart(path.join(selected.appBundle, 'Contents/MacOS/tart'), selected.appBundle,[release.version]);
    }
    for (const bundle of [path.join(process.env.HOME ?? '', 'Applications/tart.app'), '/Applications/tart.app']) {
      try { return await this.verifyTart(path.join(bundle, 'Contents/MacOS/tart'), bundle,[release.version]); }
      catch { /* only an intact, publisher-verified application is eligible */ }
    }
    for (const file of [path.join(process.env.HOME ?? '', '.local/bin/tart'), '/opt/homebrew/bin/tart', '/usr/local/bin/tart']) {
      try { return await this.verifyTart(file,undefined,[release.version]); }
      catch { /* existing official command-line installations remain eligible */ }
    }
    throw new Error('Install the officially signed Tart application on this Mac before creating a VM.');
  }
  /** Native consent for a pinned official download or native selection of an installed app. */
  private async ensureTartRuntime(vmId: string, assertLive: () => Promise<void>, signal = this.cancellation.signal,release:CustomerTartRelease=customerTartRelease) {
    const key=release===customerTartRelease?'tart-runtime':'tart-runtime-'+release.version;
    await assertLive();
    try { return await this.tartExecutable(release); }
    catch {
      await assertLive();
      const decision = await this.deps.qualificationConsent?.()?{response:2}:await dialog.showMessageBox({ type: 'info',
        buttons: ['Cancel', 'View License', 'Download and Install Tart', 'Choose Installed Tart'], defaultId: 0, cancelId: 0,
        message: 'Install the VM runtime before creating your VM',
        detail: 'Aglit uses Tart '+release.version+' to create your mini computer. Review its license before continuing. Download and Install verifies the official release checksum, publisher signature and macOS admission, and keeps the runtime with its license in your private Aglit profile. It requires no administrator password. Continuing confirms you can use Tart under its license.' });
      await assertLive();
      if (decision.response === 1) {
        await shell.openExternal('https://raw.githubusercontent.com/openai/tart/'+release.version+'/LICENSE');
        throw new Error('Review the Tart license, install its official application, then create your VM again.');
      }
      if (decision.response === 2) {
        await this.privateDirectory(this.root);
        try {
          await installCustomerTartRuntime({ root: this.root, signal, release, assertLive,
            progress: downloadedBytes => this.report({ vmId, phase: 'Installing VM runtime', downloadedBytes }),
            verifyAndSave: async appBundle => {
              await assertLive();
              await this.verifyTart(path.join(appBundle, 'Contents/MacOS/tart'), appBundle,[release.version]);
              await assertLive();
              await this.deps.storage.put(namespace, key, { appBundle });
            },
          });
          await assertLive();
          return await this.tartExecutable(release);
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
      const executable = await this.verifyTart(path.join(appBundle, 'Contents/MacOS/tart'), appBundle,[release.version]);
      await this.scope(owner, host);
      await this.deps.storage.put(namespace, key, { appBundle });
      await this.scope(owner, host);
      return executable;
    }
  }
  private async command(executable: string, args: string[], timeout = 15000) {
    try { return (await execute(executable, args, { timeout, maxBuffer: 65536, encoding: 'utf8' })).stdout.trim(); }
    catch { throw new Error(`Customer setup command failed: ${path.basename(executable)}`); }
  }
  private async verifyPublisher(force = false) {
    const rejected = () => new Error('Installed app changed or publisher admission unavailable; restart setup');
    try {
      this.deps.assertRuntime();
      if (this.closed || this.publisherFailed || this.cancellation.signal.aborted) throw rejected();
      const bundle = this.deps.appBundle;
      if (!path.isAbsolute(bundle) || !bundle.endsWith('.app')) throw rejected();
      const physicalFs = require('original-fs') as typeof fs;
      const sealed = await (this.publisherBundle ??= sealCustomerMacPublisherBundle(physicalFs, bundle, rejected));
      await sealed.stable();
      const currentDigest = await this.digest(path.join(bundle, 'Contents/Resources/app.asar'));
      if (this.installedDigest && currentDigest !== this.installedDigest) throw rejected();
      if (force || !this.publisherAdmitted) {
        // Existing explicit setup/activation gates still assess native policy.
        // Owner/guardian checks prove the same admitted code while one runs.
        const checking = this.publisherCheck ??= (async () => {
          await this.command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
            `=anchor apple generic and certificate leaf[subject.OU] = "${team}" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (${team})"`, bundle]);
          await this.command('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
          const bundleId = await this.command('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(bundle, 'Contents/Info.plist')]);
          if (bundleId !== 'ai.aglit.desktop') throw rejected();
          await sealed.stable();
          const digest = await this.digest(path.join(bundle, 'Contents/Resources/app.asar'));
          if (digest !== currentDigest || this.publisherFailed || this.cancellation.signal.aborted) throw rejected();
          this.installedDigest = digest; this.publisherAdmitted = true;
        })();
        try { await checking; } finally { if (this.publisherCheck === checking) this.publisherCheck = undefined; }
      }
      await sealed.stable();
      if (this.publisherFailed || this.cancellation.signal.aborted) throw rejected();
    } catch (error) {
      this.publisherFailed = true; this.publisherAdmitted = false; this.cancellation.abort(); throw error;
    }
  }
  private async appArtifact() {
    await this.verifyPublisher(true);
    await this.privateDirectory(this.root);
    if (!this.artifact) {
      const directory = await fs.promises.mkdtemp(path.join(this.root, 'publisher-'));
      if (isCustomerControllerPackage(path.join(this.deps.appBundle, 'Contents/Resources'))) {
        // The thin Host supplies only the qualified CLI bootstrap. The CLI
        // selects the published Desktop runtime inside the original guest.
        const owner = await this.owner();
        this.artifact = await acquireCustomerCliBootstrap(directory,
          () => this.scope(owner, owner.hostBinding));
        await this.verifyPublisher(true);
        return this.artifact;
      }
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
  async create(resources?: ComputerSetupResources): Promise<{ vmId: string; restoreId: string }> {
    await this.owner();
    if (await this.deps.storage.get<unknown>('customer-native-guest-enrollments', 'current'))
      throw new Error('Your existing account-bound VM has been preserved; continue its original setup before creating another mini computer');
    if (await this.deps.storage.get<unknown>(namespace, 'current') || this.pendingVm || this.busy)
      throw new Error('Finish the existing VM setup before creating another mini computer');
    this.busy = true;
    try {
      const owner = await this.owner(); const host = await readNativePhysicalHostBinding(this.deps.profile);
      this.activeScope = () => this.scope(owner, host);
      await this.verifyPublisher(true);
      if(this.vendor){
        if(await this.factory.current())throw new Error('Your existing mini computer is preserved; continue its original setup');
        const created=await this.vendor.create(resources);await this.ensureVendorEnrollment();return created;
      }
      if(resources)throw Error('Advanced creation settings require the current macOS installer');
      const created = await this.factory.create();
      if (!await this.ensureFactoryEnrollment()) throw new Error('Original factory desktop requires native runtime handoff');
      return created;
    } finally { this.busy = false; this.activeScope = undefined; }
  }
  async chooseDownloadedFactory(parent: BrowserWindow): Promise<{ selected: boolean }> {
    if(this.vendor)throw new Error('This installer downloads its fresh image directly from the official vendor');
    const owner = await this.owner();
    if (this.closed || this.busy || this.pendingVm || this.setupOpening ||
        await this.deps.storage.get<unknown>('customer-native-guest-enrollments', 'current') ||
        await this.deps.storage.get<unknown>(namespace, 'current'))
      throw new Error('Choose the setup image before starting mini computer setup');
    this.busy = true;
    try {
      const host = await readNativePhysicalHostBinding(this.deps.profile);
      this.activeScope = () => this.scope(owner, host);
      await this.verifyPublisher(true);
      const selected = await this.factory.chooseDownloadedArchive(parent);
      await this.scope(owner, host);
      return selected;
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
  readResources() { return this.vendor ? this.vendor.readResources() : this.factory.readResources(); }
  /** The original in-memory factory operation selects its exact child internally. */
  async cancelFactorySetup(): Promise<boolean> { return this.vendor ? this.vendor.cancelOwnedSetup() : this.factory.cancelOwnedSetup(); }
  async openSetup(signal?: AbortSignal): Promise<{ vmId: string }> {
    if(this.vendor)return this.vendor.openSetup(signal);
    if (await this.factory.current()) return this.factory.openSetup(signal);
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
    if (await this.factory.current()) throw new Error('Mini computer account and private connection setup is automatic; continue its first desktop sign-in');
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
    if (await this.factory.current()) throw new Error('Mini computer account enrollment is automatic; native desktop readiness is still required');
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
  private async vendorWarmIdentity(saved:StoredVendorEnrollment,employeeId:string):Promise<VendorWarmIdentity>{
    await this.assertVendorLive(saved);const issued=this.vendorIssued!,vendor=this.vendor!;
    const ip=await vendor.privateAddress(issued.record,this.cancellation.signal);
    const observed=await readVendorHostGuestState({enrollment:saved,ssh:customerGuestSshOptions(saved.options),destination:saved.options.sshUser+'@'+ip,employeeId,signal:this.cancellation.signal,assertLive:()=>this.assertVendorLive(saved)});
    const vm=await vendor.warmIdentity(issued.record,saved.owner),o=saved.owner;
    const enrollmentIdentitySha256=generationHash(vendorWarmCanonical({owner:{uid:o.uid,hostBinding:o.hostBinding,installationId:o.installationId},hostEnrollmentId:saved.hostEnrollmentId,restoreId:saved.restoreId,revision:saved.revision,options:saved.options,artifact:saved.artifact,publisherTeamId:saved.publisherTeamId,vendorProvenance:saved.vendorProvenance}));
    await this.assertVendorLive(saved);
    return{vmId:saved.options.vmId,restoreId:saved.restoreId,enrollmentIdentitySha256,bootSessionUuid:observed.bootSessionUuid,guestStateSha256:observed.guestStateSha256,rootEmployeeId:observed.employeeId,generation:observed.generation,vm};
  }
  private vendorTicketMatches(ticket:HostGenerationTicket){
    const actual=vendorWarmTicket(this.deps.profile);
    if(vendorWarmCanonical(actual)!==vendorWarmCanonical(ticket))throw Error('Original vendor Host ticket changed');
  }
  private async standbyVendorHost(requestId:string):Promise<StoredVendorEnrollment>{
    if(!this.vendor||this.vendorIssued||this.vendorWarm||this.busy)throw Error('Original vendor standby required');
    const ticket=vendorWarmTicket(this.deps.profile),prepared=readVendorWarm(this.deps.profile,ticket,'prepared');
    const entry=JSON.parse(generationRead(path.join(this.deps.appBundle,'Contents/Resources/customer-host-entry.json'),16384).toString('utf8'));
    if(ticket.requestId!==requestId||ticket.previousPid!==process.ppid||ticket.sourceCommit!==entry.sourceCommit||ticket.version!==entry.version||entry.hostUpdateProtocol!=='warm-generation-v2')throw Error('Original vendor candidate source required');
    const previous=await this.deps.storage.get<StoredVendorEnrollment>(vendorRuntimeNamespace,prepared.identity.vmId),owner=await this.owner();await this.verifyPublisher(true);
    const record=await this.vendor.current();
    if(!record||!previous||previous.kind!=='customer-local-vendor-runtime-v1'||Date.now()>=previous.expiresAt||!sameIdentity(parseCustomerLocalOsPrincipal(previous.owner),owner)||
        generationHash(vendorWarmCanonical(previous))!==prepared.previousEnrollmentSha256||previous.restoreId!==record.restoreId||previous.publisherTeamId!==team||
        vendorWarmCanonical(previous.vendorProvenance)!==vendorWarmCanonical(this.vendor.provenance(record))||vendorWarmCanonical(previous.options)!==vendorWarmCanonical(this.vendor.options(record)))throw Error('Original vendor enrollment required');
    const saved:StoredVendorEnrollment={...previous,owner,expiresAt:Date.now()+24*60*60*1000,installedAsarSha256:this.installedDigest!};
    this.vendorWarm={ticket,prepared,previous,incumbent:false,phase:'prepared'};this.vendorIssued={record,saved};
    this.configurationStates.set(saved.revision,{state:'ready',employeeId:prepared.identity.rootEmployeeId});
    this.vendorTicketMatches(ticket);await this.assertVendorLive(saved);
    if(vendorWarmCanonical(await this.vendorWarmIdentity(saved,prepared.identity.rootEmployeeId))!==vendorWarmCanonical(prepared.identity))throw Error('Original vendor guest changed before standby');
    return saved;
  }
  private async prepareVendorWarm(target:CustomerTartWarmTarget,assertAdmission:()=>Promise<void>){
    const saved=await this.inspectHostUpdate() as StoredVendorEnrollment,ticket=vendorWarmTicket(this.deps.profile);
    if(ticket.previousPid!==process.pid||ticket.previousBirth!==await generationProcess(process.pid,fs.realpathSync(process.execPath))||ticket.sourceCommit!==target.sourceCommit||ticket.version!==target.version||ticket.requestId!==target.requestId||ticket.receiptSha256!==target.receiptSha256)throw Error('Original vendor update target required');
    const identity=await this.readWarmHostIdentity() as VendorWarmIdentity;
    const prepared:VendorWarmRecord={kind:'aglit-vendor-host-warm-v2',requestId:ticket.requestId,sourceCommit:ticket.sourceCommit,version:ticket.version,receiptSha256:ticket.receiptSha256,previousPid:process.pid,previousBirth:ticket.previousBirth,previousEnrollmentSha256:generationHash(vendorWarmCanonical(saved)),identity,phase:'prepared',candidatePid:null,proofSha256:null,activeEnrollmentSha256:null};
    if(generationHash(vendorWarmCanonical(identity))!==ticket.identitySha256)throw Error('Original vendor identity changed');
    await assertAdmission();this.vendorWarm={ticket,prepared,previous:saved,incumbent:true,phase:'prepared'};this.hostUpdateHeld=true;
    writeVendorWarm(this.deps.profile,ticket,prepared);clearInterval(this.poll);return identity;
  }
  private async commitVendorWarm(candidatePid:number,proofSha256:string){
    const held=this.vendorWarm;if(!held?.incumbent||held.phase!=='prepared'||!Number.isSafeInteger(candidatePid)||candidatePid<2||!/^[a-f0-9]{64}$/.test(proofSha256))throw Error('Original vendor transfer required');
    this.vendorTicketMatches(held.ticket);
    await generationProcess(candidatePid,path.join(this.deps.profile,'host-generations',held.ticket.sourceCommit,'Aglit AI.app/Contents/MacOS/Aglit AI'));
    if(!sameVendorWarm(held.prepared,readVendorWarm(this.deps.profile,held.ticket,'prepared'))||vendorWarmCanonical(await this.readWarmHostIdentity())!==vendorWarmCanonical(held.prepared.identity))throw Error('Original vendor guest changed before commit');
    writeVendorWarm(this.deps.profile,held.ticket,{...held.prepared,phase:'committed',candidatePid,proofSha256});held.phase='committed';
  }
  private async completeVendorWarm(enrollment:NativeCustomerGuestEnrollment){
    const held=this.vendorWarm,issued=this.vendorIssued;
    if(!held||held.incumbent||held.phase==='active'||!issued||vendorWarmCanonical(enrollment)!==vendorWarmCanonical(issued.saved))return;
    this.vendorTicketMatches(held.ticket);const committed=readVendorWarm(this.deps.profile,held.ticket,'committed'),catalog=currentGeneration(this.deps.profile)?.value;
    if(!sameVendorWarm(held.prepared,committed)||committed.candidatePid!==process.pid||catalog?.kind!=='aglit-host-generation-current-v2'||catalog.requestId!==held.ticket.requestId||catalog.sourceCommit!==held.ticket.sourceCommit||catalog.pid!==process.pid||catalog.identitySha256!==held.ticket.identitySha256)throw Error('Original vendor commit required');
    const t=held.ticket,proof:HostGenerationReady={kind:'aglit-host-generation-ready-v2',requestId:t.requestId,capability:t.capability,sourceCommit:t.sourceCommit,receiptSha256:t.receiptSha256,resourcesSha256:t.resourcesSha256,identitySha256:t.identitySha256,accountSha256:t.accountSha256,accountState:t.accountState,pid:process.pid,birth:await generationProcess(process.pid,fs.realpathSync(process.execPath)),phase:'standby'};
    if(generationHash(vendorWarmCanonical(proof))!==committed.proofSha256||vendorWarmCanonical(await this.readWarmHostIdentity())!==vendorWarmCanonical(held.prepared.identity)||generationHash(vendorWarmCanonical(await this.deps.storage.get(vendorRuntimeNamespace,enrollment.options.vmId)))!==held.prepared.previousEnrollmentSha256)throw Error('Original vendor standby proof changed');
    held.activeProof={...proof,phase:'active'};
    this.continuationPublishing=true;
    await this.deps.storage.put(vendorRuntimeNamespace,enrollment.options.vmId,issued.saved);
    writeVendorWarm(this.deps.profile,t,{...committed,phase:'active',activeEnrollmentSha256:generationHash(vendorWarmCanonical(issued.saved))});
    held.phase='active';this.continuationPublishing=false;this.hostUpdateHeld=false;await this.assertVendorLive(issued.saved);
  }
  private ensureVendorEnrollment(): Promise<StoredVendorEnrollment> {
    if(this.vendorIssuing)return this.vendorIssuing;
    this.vendorIssuing=(async()=>{
      if(this.vendorIssued){
        try{await this.assertVendorLive(this.vendorIssued.saved);return this.vendorIssued.saved;}
        catch(error){if(this.subscriptions.size)throw error;this.vendorIssued=undefined;}
      }
      if(!this.vendor)throw new Error('Official vendor setup unavailable');
      const owner=await this.owner();await this.verifyPublisher(true);
      const record=await this.vendor.activate(owner), provenance=this.vendor.provenance(record);
      this.vendorCleanup={record,owner};
      const previous=await this.deps.storage.get<StoredVendorEnrollment>(vendorRuntimeNamespace,record.vmId);
      if(previous && (previous.kind!=='customer-local-vendor-runtime-v1'||!sameIdentity(parseCustomerLocalOsPrincipal(previous.owner),owner)||
          previous.hostEnrollmentId!==owner.hostBinding||previous.restoreId!==record.restoreId||previous.publisherTeamId!==team||
          canonicalDesktopJson(parseCustomerVendorProvenance(previous.vendorProvenance))!==canonicalDesktopJson(provenance)||
          canonicalDesktopJson(validateLocalMacGuestOptions(previous.options))!==canonicalDesktopJson(this.vendor.options(record))))
        throw new Error('The original vendor mini computer enrollment changed');
      const live=async()=>{await this.scope(owner,owner.hostBinding);await this.vendor!.assertLive(record,owner);await this.verifyPublisher();};
      const destination='admin@'+await this.vendor.privateAddress(record,this.cancellation.signal),ssh=customerGuestSshOptions(this.vendor.options(record));
      const presence=await observeVendorGuestPresence({vmId:record.vmId,ssh,destination,signal:this.cancellation.signal,assertLive:live});
      if(presence==='present'){
        if(!previous)throw Error('The existing guest needs its original enrollment; it remains running');
        const saved:StoredVendorEnrollment={...previous,owner,expiresAt:Date.now()+24*60*60*1000,installedAsarSha256:this.installedDigest!};
        this.vendorReopening=previous;this.vendorIssued={record,saved};
        try{
          const observed=await readReopenedVendorHostGuestState({enrollment:saved,ssh,destination,signal:this.cancellation.signal,assertLive:()=>this.assertVendorLive(saved)});
          if(canonicalDesktopJson(await this.deps.storage.get(vendorRuntimeNamespace,record.vmId))!==canonicalDesktopJson(previous))throw Error('The original guest enrollment changed');
          await this.deps.storage.put(vendorRuntimeNamespace,record.vmId,saved);this.vendorReopening=undefined;this.vendorReopened=observed;
          this.configurationStates.set(saved.revision,{state:'ready',employeeId:observed.employeeId});await this.assertVendorLive(saved);return saved;
        }catch(error){this.vendorReopening=undefined;this.vendorIssued=undefined;throw error;}
      }
      const artifact=await this.appArtifact();await this.vendor.assertLive(record,owner);
      const saved:StoredVendorEnrollment={kind:'customer-local-vendor-runtime-v1',owner,hostEnrollmentId:owner.hostBinding,
        restoreId:record.restoreId,revision:randomUUID(),options:Object.freeze(this.vendor.options(record)),artifact:Object.freeze({...artifact}),
        publisherTeamId:team,expiresAt:Date.now()+24*60*60*1000,vendorProvenance:provenance,installedAsarSha256:this.installedDigest!};
      if(canonicalDesktopJson(await this.deps.storage.get(vendorRuntimeNamespace,record.vmId)??null)!==canonicalDesktopJson(previous??null))
        throw new Error('The mini computer connection changed while opening');
      await this.deps.storage.put(vendorRuntimeNamespace,record.vmId,saved);
      this.vendorIssued={record,saved};await this.assertVendorLive(saved);return saved;
    })();
    return this.vendorIssuing.finally(()=>{this.vendorIssuing=undefined;});
  }
  private async assertVendorLive(saved:StoredVendorEnrollment){
    const issued=this.vendorIssued;
    if(!issued||issued.saved!==saved||!this.vendor||Date.now()>=saved.expiresAt)throw new Error('Original vendor activation expired; reconnect your mini computer');
    await this.scope(saved.owner,saved.hostEnrollmentId);await this.vendor.assertLive(issued.record,saved.owner);
    const stored=await this.deps.storage.get(vendorRuntimeNamespace,saved.options.vmId),warm=this.vendorWarm;
    if(this.vendorReopening){
      if(canonicalDesktopJson(stored)!==canonicalDesktopJson(this.vendorReopening))throw Error('Original vendor reconnect enrollment changed');
    }else if(warm&&!warm.incumbent&&warm.phase!=='active'){
      this.vendorTicketMatches(warm.ticket);
      if(!sameVendorWarm(warm.prepared,readVendorWarm(this.deps.profile,warm.ticket,'prepared'))||
          vendorWarmCanonical(stored)!==vendorWarmCanonical(this.continuationPublishing?saved:warm.previous))throw Error('Original vendor standby enrollment changed');
    }else if(canonicalDesktopJson(stored)!==canonicalDesktopJson(saved))throw new Error('Original vendor enrollment changed');
    await this.verifyPublisher();
    if(saved.installedAsarSha256!==this.installedDigest||path.resolve(saved.artifact.file)!==saved.artifact.file||!saved.artifact.file.startsWith(this.root+path.sep)||
        await this.digest(saved.artifact.file,true)!==saved.artifact.sha256)throw new Error('Original vendor publisher artifact changed');
  }
  /** Native Stop retains only an occurrence observed during real activation. */
  async stopVendorGuestExplicitly(intent:'shutdown'|'suspend'='shutdown'):Promise<void>{
    if(!this.vendor)return;
    const issued=this.vendorIssued,cleanup=this.vendorCleanup??(issued?{record:issued.record,owner:issued.saved.owner}:undefined);
    if(!cleanup)return;
    const owner=await this.owner();if(!sameOwner(owner,cleanup.owner))throw Error('Original native Stop owner required');
    const warm=this.vendorWarm;
    if(warm&&(warm.incumbent||warm.phase!=='active'||!vendorWarmActiveAcknowledged(this.deps.profile,warm.ticket,warm.activeProof)))throw Error('The original warm transfer remains held');
    if(intent==='suspend')await this.vendor.suspendOriginal(cleanup.record);else await this.vendor.shutdownOriginal(cleanup.record);
    if(issued){this.revokeVm(issued.saved.options.vmId);this.configurationStates.delete(issued.saved.revision);}
    this.vendorIssued=undefined;this.vendorCleanup=undefined;this.vendorReopened=undefined;this.vendorWarm=undefined;
  }
  async suspendVendorGuestExplicitly():Promise<void>{await this.stopVendorGuestExplicitly('suspend');}
  async completeExplicitVendorStart(options:LocalMacGuestOptions):Promise<void>{
    const issued=this.vendorIssued;
    if(!this.vendor)return;
    if(!issued)throw Error('Original mini computer start unavailable');
    if(issued.saved.options.vmId!==options.vmId)throw Error('Original mini computer start changed');
    await this.assertLive(issued.saved);
    await this.vendor.completeExplicitStart(issued.record);
    await this.assertLive(issued.saved);
  }
  async readVendorDownloadBootstrap(enrollment:NativeCustomerGuestEnrollment):Promise<string>{
    await this.assertLive(enrollment);
    if(!enrollment.vendorProvenance||!this.vendorIssued?.record.bootstrapReceipt)throw new Error('Original vendor bootstrap receipt required');
    const raw=JSON.stringify(this.vendorIssued.record.bootstrapReceipt);
    if(createHash('sha256').update(raw).digest('hex')!==enrollment.vendorProvenance.bootstrapReceiptSha256)throw new Error('Original vendor bootstrap receipt changed');
    await this.assertLive(enrollment);return raw;
  }
  private ensureFactoryEnrollment(): Promise<StoredFactoryEnrollment | undefined> {
    if (this.factoryIssuing) return this.factoryIssuing;
    this.factoryIssuing = (async () => {
      if (this.factoryIssued) { await this.assertFactoryLive(this.factoryIssued.saved); return this.factoryIssued.saved; }
      const runtime = await this.factory.runtimeHandoff();
      if (!runtime) return undefined;
      await runtime.assertLive(); await this.scope(runtime.owner, runtime.owner.hostBinding);
      const previous = await this.deps.storage.get<StoredFactoryEnrollment>(factoryRuntimeNamespace, runtime.vmId);
      // Only the fresh native recovery capability can renew an earlier activation.
      // Persisted IDs/metadata never adopt a lost or still-running child.
      if (previous != null) {
        if ((!runtime.recovered&&!runtime.continuedForUpdate) || Object.keys(previous).sort().join(',') !== 'artifact,expiresAt,factoryProvenance,hostEnrollmentId,installedAsarSha256,kind,options,owner,publisherTeamId,restoreId,revision' ||
            previous.kind !== 'customer-local-factory-runtime-v1' || !sameIdentity(parseCustomerLocalOsPrincipal(previous.owner), runtime.owner) ||
            previous.hostEnrollmentId !== runtime.owner.hostBinding || previous.restoreId !== runtime.restoreId || previous.publisherTeamId !== team ||
            !Number.isSafeInteger(previous.expiresAt) || previous.expiresAt <= 0 || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(previous.revision) ||
            !/^[a-f0-9]{64}$/.test(previous.installedAsarSha256) || !previous.artifact || !['file,sha256','file,nativeBaseline,sha256','cliBootstrap,file,sha256'].includes(Object.keys(previous.artifact).sort().join(',')) ||
            typeof previous.artifact.file !== 'string' || !previous.artifact.file.startsWith(this.root + path.sep) || path.resolve(previous.artifact.file) !== previous.artifact.file ||
            !/^[a-f0-9]{64}$/.test(previous.artifact.sha256) || canonicalDesktopJson(validateLocalMacGuestOptions(previous.options)) !== canonicalDesktopJson(runtime.options) ||
            canonicalDesktopJson(validateCustomerMacFactoryRuntimeProvenance(previous.factoryProvenance)) !== canonicalDesktopJson(runtime.provenance))
          throw new Error('The original mini computer could not be reopened');
        if(previous.artifact.cliBootstrap&&parseCustomerCliBootstrap(previous.artifact.cliBootstrap).archiveSha256!==previous.artifact.sha256)
          throw new Error('The original CLI bootstrap artifact changed');
      }
      if(runtime.continuedForUpdate&&(!previous||!runtime.continuation||factoryEnrollmentDigest(previous)!==runtime.continuation.enrollmentSha256||Date.now()>=previous.expiresAt))throw new Error('Original native update enrollment changed');
      await this.verifyPublisher(true);
      const artifact = runtime.continuedForUpdate?previous!.artifact:await this.appArtifact(); await runtime.assertLive();
      const saved: StoredFactoryEnrollment = { kind: 'customer-local-factory-runtime-v1', owner: runtime.owner,
        hostEnrollmentId: runtime.owner.hostBinding, restoreId: runtime.restoreId, revision: runtime.continuedForUpdate?previous!.revision:randomUUID(),
        options: Object.freeze(validateLocalMacGuestOptions(runtime.options)), artifact: Object.freeze({ ...artifact }),
        publisherTeamId: team, expiresAt: runtime.continuedForUpdate?previous!.expiresAt:Date.now() + 24 * 60 * 60 * 1000,
        factoryProvenance: validateCustomerMacFactoryRuntimeProvenance(runtime.provenance), installedAsarSha256: this.installedDigest! };
      await this.scope(runtime.owner, runtime.owner.hostBinding); await runtime.assertLive();
      const current = await this.deps.storage.get<unknown>(factoryRuntimeNamespace, runtime.vmId);
      if (canonicalDesktopJson(current ?? null) !== canonicalDesktopJson(previous ?? null)) throw new Error('The mini computer connection changed while opening');
      if (previous != null&&!runtime.continuedForUpdate) {
        const historyKey = `previous:${runtime.vmId}:${previous.revision}`;
        const history = await this.deps.storage.get<unknown>(factoryRuntimeNamespace, historyKey);
        if (history != null && canonicalDesktopJson(history) !== canonicalDesktopJson(previous)) throw new Error('The original mini computer connection history changed');
        if (history == null) await this.deps.storage.put(factoryRuntimeNamespace, historyKey, previous);
        await runtime.assertLive(); await this.scope(runtime.owner, runtime.owner.hostBinding);
        if (canonicalDesktopJson(await this.deps.storage.get(factoryRuntimeNamespace, runtime.vmId)) !== canonicalDesktopJson(previous)) throw new Error('The mini computer connection changed while opening');
      }
      if(runtime.continuedForUpdate)this.continuedPrevious=previous!;else await this.deps.storage.put(factoryRuntimeNamespace, runtime.vmId, saved);
      this.factoryIssued = { runtime, saved }; await this.assertFactoryLive(saved); return saved;
    })();
    void this.factoryIssuing.catch(() => undefined);
    return this.factoryIssuing.finally(() => { this.factoryIssuing = undefined; });
  }
  private async assertFactoryLive(saved: StoredFactoryEnrollment) {
    const issued = this.factoryIssued;
    if (!issued || issued.saved !== saved || saved.kind !== 'customer-local-factory-runtime-v1' || saved.restoreSha256 !== undefined ||
        !Number.isSafeInteger(saved.expiresAt) || Date.now() >= saved.expiresAt || saved.publisherTeamId !== team ||
        saved.options.vmId !== issued.runtime.vmId || saved.restoreId !== issued.runtime.restoreId ||
        !sameOwner(saved.owner, issued.runtime.owner) || canonicalDesktopJson(saved.options) !== canonicalDesktopJson(issued.runtime.options) ||
        canonicalDesktopJson(validateCustomerMacFactoryRuntimeProvenance(saved.factoryProvenance)) !== canonicalDesktopJson(issued.runtime.provenance))
      throw new Error('Original live factory enrollment required; stopped or expired VMs remain preserved');
    await this.scope(saved.owner, saved.hostEnrollmentId); await issued.runtime.assertLive();
    const current = await this.deps.storage.get<unknown>(factoryRuntimeNamespace, issued.runtime.vmId);
    if (canonicalDesktopJson(current) !== canonicalDesktopJson(this.continuedPrevious??saved)&&!(this.continuationPublishing&&canonicalDesktopJson(current)===canonicalDesktopJson(saved))) throw new Error('Original factory activation metadata changed');
    await this.verifyPublisher();
    if (saved.installedAsarSha256 !== this.installedDigest || saved.artifact.file !== path.resolve(saved.artifact.file) ||
        !saved.artifact.file.startsWith(this.root + path.sep) || await this.digest(saved.artifact.file, true) !== saved.artifact.sha256)
      throw new Error('Original factory publisher artifact changed');
    await issued.runtime.assertLive(); await this.scope(saved.owner, saved.hostEnrollmentId);
  }
  async continueHostUpdate():Promise<Readonly<NativeCustomerGuestEnrollment>|undefined>{
    if(this.vendor)return undefined;
    if(!await this.factory.continueHostUpdate())return undefined;
    const enrollment=await this.ensureFactoryEnrollment();if(!enrollment||!this.factoryIssued?.runtime.continuedForUpdate)throw new Error('Original native update capability required');return enrollment;
  }
  async standbyHostUpdate(requestId:string):Promise<Readonly<NativeCustomerGuestEnrollment>>{
    if(this.vendor)return this.standbyVendorHost(requestId);
    if(!await this.factory.standbyHostUpdate(requestId))throw new Error('Original warm native update required');
    const enrollment=await this.ensureFactoryEnrollment();if(!enrollment||!this.factoryIssued?.runtime.warmForUpdate)throw new Error('Original warm native update required');return enrollment;
  }
  isWarmHostUpdate(enrollment:NativeCustomerGuestEnrollment):boolean{return Boolean(this.vendorWarm&&!this.vendorWarm.incumbent&&this.vendorIssued&&canonicalDesktopJson(enrollment)===canonicalDesktopJson(this.vendorIssued.saved)||this.factoryIssued?.runtime.warmForUpdate&&canonicalDesktopJson(enrollment)===canonicalDesktopJson(this.factoryIssued.saved));}
  async readWarmHostIdentity(){
    if(this.vendor){const issued=this.vendorIssued;if(!issued)throw Error('Original vendor enrollment required');const employeeId=this.vendorWarm?.prepared.identity.rootEmployeeId??this.configurationStates.get(issued.saved.revision)?.employeeId;if(!employeeId)throw Error('Original configured vendor guest required');return this.vendorWarmIdentity(issued.saved,employeeId);}
    const issued=this.factoryIssued;if(!issued)throw new Error('Original live factory enrollment required');
    await this.assertFactoryLive(issued.saved);
    const state=this.configurationStates.get(issued.saved.revision),employeeId=issued.runtime.continuation?.rootEmployeeId??state?.employeeId;
    if(!employeeId)throw new Error('Original configured guest required');
    const observed=await this.observeHostUpdate(issued.saved,employeeId);
    const saved=issued.saved,owner=saved.owner;
    // Native session and controller app.asar legitimately change at transfer;
    // original VM/account/revision/artifact/provenance and guest state do not.
    const enrollmentIdentitySha256=createHash('sha256').update(canonicalDesktopJson({owner:{uid:owner.uid,hostBinding:owner.hostBinding,installationId:owner.installationId},hostEnrollmentId:saved.hostEnrollmentId,restoreId:saved.restoreId,revision:saved.revision,options:saved.options,artifact:saved.artifact,publisherTeamId:saved.publisherTeamId,factoryProvenance:saved.factoryProvenance})).digest('hex');
    return {vmId:issued.runtime.vmId,restoreId:issued.runtime.restoreId,enrollmentIdentitySha256,bootSessionUuid:observed.bootSessionUuid,guestStateSha256:observed.guestStateSha256,rootEmployeeId:observed.employeeId};
  }
  async prepareWarmHostUpdate(target:CustomerTartWarmTarget,assertAdmission:()=>Promise<void>){
    if(this.vendor)return this.prepareVendorWarm(target,assertAdmission);
    const enrollment=await this.inspectHostUpdate();await this.factory.assertWarmHostUpdateSupported();
    const identity=await this.readWarmHostIdentity();
    const held=await this.factory.prepareWarmHostUpdate(target,{bootSessionUuid:identity.bootSessionUuid,enrollmentSha256:factoryEnrollmentDigest(enrollment),guestStateSha256:identity.guestStateSha256,rootEmployeeId:identity.rootEmployeeId},async()=>{await assertAdmission();this.hostUpdateAttempted=true;});
    this.hostUpdateHeld=true;clearInterval(this.poll);return held;
  }
  async assertWarmHostUpdateSupported(){if(this.vendor){const entry=JSON.parse(generationRead(path.join(this.deps.appBundle,'Contents/Resources/customer-host-entry.json'),16384).toString('utf8'));if(entry.hostUpdateProtocol!=='warm-generation-v2')throw Error('Vendor warm Host protocol required');await this.inspectHostUpdate();await this.readWarmHostIdentity();return;}await this.factory.assertWarmHostUpdateSupported();}
  async warmHostStatus(){
    if(this.vendor){const held=this.vendorWarm;if(!held)throw Error('Original vendor warm transfer required');
      const committed=readVendorWarm(this.deps.profile,held.ticket,'committed');let active:VendorWarmRecord;
      try{active=readVendorWarm(this.deps.profile,held.ticket,'active');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return{phase:committed.phase,requestId:committed.requestId,candidatePid:committed.candidatePid};throw error;}
      if(!sameVendorWarm(committed,active)||active.candidatePid!==committed.candidatePid||active.proofSha256!==committed.proofSha256||generationHash(vendorWarmCanonical(await this.deps.storage.get(vendorRuntimeNamespace,active.identity.vmId)))!==active.activeEnrollmentSha256)throw Error('Original vendor active transfer changed');
      return{phase:active.phase,requestId:active.requestId,candidatePid:active.candidatePid};
    }return this.factory.warmHostStatus();
  }
  async commitWarmHostUpdate(candidatePid:number,proofSha256:string){if(this.vendor)return this.commitVendorWarm(candidatePid,proofSha256);await this.factory.commitWarmHostUpdate(candidatePid,proofSha256);}
  isPreservedHostUpdate(enrollment:NativeCustomerGuestEnrollment):boolean{
    if(enrollment.vendorProvenance!==undefined)return Boolean(this.vendorWarm&&this.vendorIssued&&canonicalDesktopJson(enrollment)===canonicalDesktopJson(this.vendorIssued.saved)&&(this.vendorWarm.incumbent||this.vendorWarm.phase!=='active'||!vendorWarmActiveAcknowledged(this.deps.profile,this.vendorWarm.ticket,this.vendorWarm.activeProof)));
    return Boolean(this.factoryIssued&&canonicalDesktopJson(enrollment)===canonicalDesktopJson(this.factoryIssued.saved)&&(this.hostUpdateHeld||this.hostUpdateAttempted||this.factoryIssued.runtime.continuedForUpdate&&!this.continuedComplete));
  }
  async completeHostUpdate(enrollment:NativeCustomerGuestEnrollment){
    if(enrollment.vendorProvenance!==undefined)return this.completeVendorWarm(enrollment);
    const issued=this.factoryIssued;
    if(!issued?.runtime.continuedForUpdate||!this.continuedPrevious||this.continuedComplete||canonicalDesktopJson(enrollment)!==canonicalDesktopJson(issued.saved))return;
    await this.assertLive(enrollment);
    const observed=await this.observeHostUpdate(enrollment,issued.runtime.continuation!.rootEmployeeId);
    if(observed.bootSessionUuid!==issued.runtime.continuation!.bootSessionUuid||observed.guestStateSha256!==issued.runtime.continuation!.guestStateSha256)throw new Error('Original guest changed during native update; VM remains held');
    const previous=this.continuedPrevious;
    if(canonicalDesktopJson(await this.deps.storage.get(factoryRuntimeNamespace,enrollment.options.vmId))!==canonicalDesktopJson(previous))throw new Error('Original enrollment changed during native update');
    this.continuationPublishing=true;
    await this.deps.storage.put(factoryRuntimeNamespace,enrollment.options.vmId,issued.saved);
    try{await this.factory.completeHostUpdate();this.continuedPrevious=undefined;this.continuedComplete=true;this.continuationPublishing=false;}
    catch(error){if(!issued.runtime.warmForUpdate&&canonicalDesktopJson(await this.deps.storage.get(factoryRuntimeNamespace,enrollment.options.vmId))===canonicalDesktopJson(issued.saved))await this.deps.storage.put(factoryRuntimeNamespace,enrollment.options.vmId,previous);throw error;}
  }
  async inspectHostUpdate(){
    if(this.vendor){const issued=this.vendorIssued;if(!issued||this.busy||this.setupOpening||this.hostUpdateHeld||this.hostUpdateAttempted)throw Error('Original vendor guest is not idle');await this.assertVendorLive(issued.saved);const state=this.configurationStates.get(issued.saved.revision);if(!state?.employeeId||state.state!=='ready')throw Error('Original configured vendor guest required');return issued.saved;}
    const issued=this.factoryIssued;if(!issued||this.busy||this.setupOpening||this.hostUpdateHeld||this.hostUpdateAttempted)throw new Error('Original factory guest is not idle');
    await this.assertFactoryLive(issued.saved);await this.factory.runtimeHandoff();
    const state=this.configurationStates.get(issued.saved.revision);if(!state?.employeeId||!['ready','installed'].includes(state.state))throw new Error('Original configured guest required');
    return issued.saved;
  }
  private async observeHostUpdate(enrollment:NativeCustomerGuestEnrollment,employeeId:string):Promise<FactoryHostGuestState>{
    const ip=await this.factoryIssued!.runtime.privateAddress(this.cancellation.signal);
    return readFactoryHostGuestState({enrollment,ssh:customerGuestSshOptions(enrollment.options),destination:enrollment.options.sshUser+'@'+ip,employeeId,signal:this.cancellation.signal,assertLive:()=>this.assertLive(enrollment)});
  }
  async prepareHostUpdate(target:CustomerTartUpdateTarget,assertAdmission:()=>Promise<void>){
    const enrollment=await this.inspectHostUpdate();const state=this.configurationStates.get(enrollment.revision)!;
    const observed=await this.observeHostUpdate(enrollment,state.employeeId!);await this.assertLive(enrollment);
    const held=await this.factory.prepareHostUpdate(target,{bootSessionUuid:observed.bootSessionUuid,enrollmentSha256:factoryEnrollmentDigest(enrollment),guestStateSha256:observed.guestStateSha256,rootEmployeeId:observed.employeeId},async()=>{await assertAdmission();this.hostUpdateAttempted=true;});
    this.hostUpdateHeld=true;clearInterval(this.poll);return held;
  }
  async detachForHostUpdate(enrollment:NativeCustomerGuestEnrollment){
    if(!this.hostUpdateHeld||!this.factoryIssued||canonicalDesktopJson(enrollment)!==canonicalDesktopJson(this.factoryIssued.saved))throw new Error('Original armed native update required');
    await this.factory.detachHostUpdate();
  }
  async ownedVm(enrollment: NativeCustomerGuestEnrollment) {
    if(enrollment.vendorProvenance!==undefined){
      await this.assertLive(enrollment);const issued=this.vendorIssued!,vendor=this.vendor!;
      return Object.freeze({privateAddress:async(signal:AbortSignal)=>{await this.assertLive(enrollment);return vendor.privateAddress(issued.record,signal);},
        stopOriginal:async()=>{if(!this.isPreservedHostUpdate(enrollment))await vendor.stopOriginal(issued.record);},
        shutdownOriginal:async()=>{if(!this.isPreservedHostUpdate(enrollment))await vendor.shutdownOriginal(issued.record);},
        suspendOriginal:async()=>{if(!this.isPreservedHostUpdate(enrollment))await vendor.suspendOriginal(issued.record);}});
    }
    if (enrollment.factoryProvenance === undefined) return undefined;
    await this.assertLive(enrollment); const issued = this.factoryIssued;
    if (!issued) throw new Error('Original owned factory VM required');
    return Object.freeze({
      privateAddress: async (signal: AbortSignal) => { await this.assertLive(enrollment); return issued.runtime.privateAddress(signal); },
      stopOriginal: () => issued.runtime.stopOriginal(),
    });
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
    if(this.vendor){await this.ensureVendorEnrollment();return;}
    if (await this.factory.current()) {
      const saved = await this.ensureFactoryEnrollment();
      if (!saved) throw new Error('The original factory VM is preserved; native restart recovery is not yet available');
      await this.assertFactoryLive(saved);
      return;
    }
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
    if(this.vendor){const record=await this.vendor.current();if(!record)throw new Error('Create your mini computer first');return record.vmId;}
    const factory = await this.factory.current();
    if (factory) return factory.vmId;
    const owner = await this.owner();
    const host = await readNativePhysicalHostBinding(this.deps.profile);
    const saved = await this.deps.storage.get<{ vmId: string; owner: CustomerLocalOsPrincipal; host: string }>(namespace, 'current');
    if (!saved || !name.test(saved.vmId) || !sameIdentity(saved.owner, owner) || saved.host !== host)
      throw new Error('Create a new VM in this setup first');
    this.pendingVm = saved.vmId; return saved.vmId;
  }
  async current(): Promise<{ state: 'new' | 'creating' | 'setup' | 'enrolled'; vmId?: string; imageDigest?:string; tartVersion?:string; phase?: string; downloadedBytes?: number; renewalRequired?: boolean; setupMethod?: 'factory'|'vendor'; manuallyStopped?: boolean; factoryCheckpoint?: 'preparing' | 'account-enrolled' | 'desktop-verified' | 'interrupted'; configuration?: { state: 'installed' | 'bootstrapping' | 'waiting-for-login' | 'ready' | 'error'; employeeId?: string } }> {
    const owner = await this.owner();
    if (!this.vendor && this.busy && this.activeScope && this.progress) return { state: 'creating', ...this.progress, setupMethod: 'factory' };
    if(this.vendor){
      const record=await this.vendor.current();if(!record)return{state:this.busy?'creating':'new',setupMethod:'vendor',imageDigest:customerMacVendorImage.digest,tartVersion:customerVendorTartRelease.version};
      const manuallyStopped=record.state==='enrolled'&&await this.vendor.manuallyStopped(record);
      return{state:record.state==='enrolled'?'enrolled':this.busy?'creating':'setup',vmId:record.vmId,setupMethod:'vendor',imageDigest:record.imageDigest,tartVersion:await this.vendor.runtimeVersion(record),
        ...(manuallyStopped?{manuallyStopped:true}:{}),
        phase:record.state==='enrolled'?undefined:this.busy?this.progress?.phase:'Setup was interrupted. Your mini computer is preserved.',
        renewalRequired:!this.vendorIssued,...(this.vendorIssued?{configuration:this.configurationStates.get(this.vendorIssued.saved.revision)}:{})};
    }
    const factory = await this.factory.current();
    if (factory) {
      if (factory.state === 'creating' || factory.factoryCheckpoint !== 'desktop-verified') return factory;
      const issued = await this.ensureFactoryEnrollment();
      if (!issued) return { ...factory, phase: 'The original mini computer is preserved; native restart recovery is still required' };
      await this.assertFactoryLive(issued);
      return { ...factory, state: 'enrolled', configuration: this.configurationStates.get(issued.revision) };
    }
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
    if(this.vendor){const saved=this.vendorIssued?.saved;if(!saved)throw new Error('Reconnect your original mini computer first');await this.assertVendorLive(saved);return Object.freeze({...saved});}
    if (await this.factory.current()) {
      const saved = await this.ensureFactoryEnrollment();
      if (!saved) throw new Error('Original live factory runtime capability required');
      await this.assertFactoryLive(saved);
      return Object.freeze({ ...saved, owner: Object.freeze({ ...saved.owner }), options: Object.freeze({ ...saved.options }), artifact: Object.freeze({ ...saved.artifact }), factoryProvenance: Object.freeze({ ...saved.factoryProvenance }) });
    }
    const stored = await this.deps.storage.get<StoredEnrollment>(namespace, vmId);
    if (!stored || stored.kind !== 'customer-local-native-guest-v2') throw new Error('Complete fresh VM enrollment first');
    await this.assertLive(stored);
    return Object.freeze({ ...stored, owner: Object.freeze({ ...stored.owner }), options: Object.freeze({ ...stored.options }), artifact: Object.freeze({ ...stored.artifact }) });
  }
  async assertLive(enrollment: NativeCustomerGuestEnrollment): Promise<void> {
    if(enrollment.vendorProvenance!==undefined){
      if(!this.vendorIssued||canonicalDesktopJson(enrollment)!==canonicalDesktopJson(this.vendorIssued.saved))throw new Error('Original issued vendor enrollment required');
      await this.assertVendorLive(this.vendorIssued.saved);return;
    }
    if (enrollment.factoryProvenance !== undefined) {
      if (!this.factoryIssued || canonicalDesktopJson(enrollment) !== canonicalDesktopJson(this.factoryIssued.saved)) throw new Error('Original issued factory runtime enrollment required');
      await this.assertFactoryLive(this.factoryIssued.saved); return;
    }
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
    if(enrollment.vendorProvenance&&this.vendorWarm&&!this.vendorWarm.incumbent)return true;
    if(enrollment.vendorProvenance&&this.vendorReopened){
      const result=await dialog.showMessageBox({type:'question',buttons:['Cancel','Connect mini computer'],defaultId:0,cancelId:0,
        message:'Reconnect to your running mini computer?',detail:'Aglit verified the original guest, Codex selection and running app. Your existing apps, settings and work stay running.'});
      await this.assertLive(enrollment);return result.response===1;
    }
    if(this.factoryIssued?.runtime.continuedForUpdate&&canonicalDesktopJson(enrollment)===canonicalDesktopJson(this.factoryIssued.saved))return true;
    await this.assertLive(enrollment);
    if (enrollment.factoryProvenance && await this.factory.runtimeHandoff() !== this.factoryIssued?.runtime)
      throw new Error('Original factory desktop must be reverified before activation');
    await this.verifyPublisher(true);
    const result = await dialog.showMessageBox({ type: 'question', buttons: ['Cancel', 'Finish setup'], defaultId: 0, cancelId: 0,
      message: 'Set up Aglit inside your mini computer?', detail: `Install the verified Aglit app into ${enrollment.options.vmId}. Any selected AI accounts are copied only after a separate confirmation. Anywhere Access stays off. This grants no control of your physical Mac.` });
    await this.assertLive(enrollment);
    if (enrollment.factoryProvenance && await this.factory.runtimeHandoff() !== this.factoryIssued?.runtime)
      throw new Error('Original factory desktop changed during confirmation');
    await this.verifyPublisher(true);
    return result.response === 1;
  }
  onRevoked(enrollment: NativeCustomerGuestEnrollment, revoke: () => void) {
    const subscription = { enrollment, revoke }; this.subscriptions.add(subscription);
    return () => { this.subscriptions.delete(subscription); };
  }
  async install(enrollment: NativeCustomerGuestEnrollment, ssh: readonly string[], destination: string, signal: AbortSignal) {
    await this.verifyPublisher(true);
    if(enrollment.vendorProvenance&&this.vendorReopened){
      const before=this.vendorReopened;
      const observed=await readVendorHostGuestState({enrollment,ssh,destination,employeeId:before.employeeId,signal,assertLive:()=>this.assertLive(enrollment)});
      if(observed.bootSessionUuid!==before.bootSessionUuid||observed.guestStateSha256!==before.guestStateSha256)throw Error('The running guest changed; reconnect without stopping it');
      this.vendorReopened=observed;this.configurationStates.set(enrollment.revision,{state:'ready',employeeId:observed.employeeId});return;
    }
    if(enrollment.vendorProvenance&&this.vendorWarm&&!this.vendorWarm.incumbent){
      if(signal.aborted||!this.vendorIssued||canonicalDesktopJson(enrollment)!==canonicalDesktopJson(this.vendorIssued.saved)||vendorWarmCanonical(await this.readWarmHostIdentity())!==vendorWarmCanonical(this.vendorWarm.prepared.identity))throw Error('Original vendor standby guest changed');
      this.configurationStates.set(enrollment.revision,{state:'ready',employeeId:this.vendorWarm.prepared.identity.rootEmployeeId});return;
    }
    const issued=this.factoryIssued;
    if(issued?.runtime.continuedForUpdate){
      if(canonicalDesktopJson(enrollment)!==canonicalDesktopJson(issued.saved)||!issued.runtime.continuation||signal.aborted)throw new Error('Original native continuation required');
      const observed=await readFactoryHostGuestState({enrollment,ssh,destination,employeeId:issued.runtime.continuation.rootEmployeeId,signal,assertLive:()=>this.assertLive(enrollment)});
      if(observed.bootSessionUuid!==issued.runtime.continuation.bootSessionUuid||observed.guestStateSha256!==issued.runtime.continuation.guestStateSha256)throw new Error('Original guest changed during native update; VM remains held');
      this.configurationStates.set(enrollment.revision,{state:'ready',employeeId:observed.employeeId});return;
    }
    if(enrollment.artifact.cliBootstrap){
      await runCustomerGuestCommand('ssh',[...ssh,destination,customerMacHostTransportCommand()],()=>this.assertLive(enrollment),signal,6*60000,'install');
      await installCustomerGuestLocalOwner({enrollment,sshArgs:ssh,destination,signal,assertLive:()=>this.assertLive(enrollment)});
    }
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
            ...(result.employeeId ? { employeeId: result.employeeId } : {}),
          });
      }).catch(() => {
        if (!signal.aborted && this.modelTransports.get(enrollment.revision) === transport) {
          this.configurationStates.set(enrollment.revision, { state: 'error' });
          // A reachable dashboard is insufficient when owner/model setup failed.
          // Revoke the failed transport. Legacy guests can renew normally;
          // factory guests need native recovery after the one-use child stops.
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
    this.closed = true; this.cancellation.abort(); clearInterval(this.poll); this.factory.dispose();void this.vendor?.dispose().catch(()=>undefined);
    for (const subscription of this.subscriptions) subscription.revoke();
    this.subscriptions.clear();
    for (const transport of this.modelTransports.values()) void transport.close();
    this.modelTransports.clear();
    this.configurationStates.clear();
    for (const child of this.setupProcesses.values()) child.kill();
    this.setupProcesses.clear(); this.setupScopes.clear();
  }
}
