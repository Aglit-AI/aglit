import { customerVmResourceLimits, parseCustomerVmResources, type CustomerVmResourceState } from '../../host-setup-shared/src/contracts/customer-vm-resources';
import { isSharedAdmin, customerMacGuestUser } from './customer-mac-credential-policy';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, sameLocalOsSession, type CustomerLocalOsPrincipal } from '../electron/customer-local-os-owner';
import { parseCustomerMacFactoryCatalog, parseCustomerMacFactoryProof, parseFactoryJson,
  validateCustomerMacFactorySourceValue, type CustomerMacFactoryMaterial, type FactoryRequestBinding } from './customer-mac-factory-contract';
import lifetimeSchema from '../../host-app/electron/customer-tart-lifetime.schema.json';
import {currentGeneration,generationDirectoryFor,generationPrivateRead,generationCanonical,generationReceipt} from './customer-host-generation-native';
import recoverySchema from '../../host-app/electron/customer-mac-factory-recovery.schema.json';
import { runCustomerTartBootstrap } from './customer-tart-bootstrap-client';
import { CustomerMacDesktopCredentialStore, desktopStableOwner, canonicalDesktopJson, desktopPublicDigest, checkCustomerMacDesktopContract,
  type CustomerMacDesktopContext, type CustomerMacDesktopEnrollment } from './customer-mac-desktop-credential-store';
import type { MacProtectedStorage } from './local-account-key-store';
import { createPrivateTartVncCapture, CustomerMacFirstDesktop,
  type PrivateTartVncCapture, type PrivateTartVncEndpoint, type CustomerMacDesktopQuery, type CustomerMacDesktopObservation, type CustomerMacFirstDesktopCheckpoint } from './customer-mac-first-desktop';
import { CustomerMacFactoryDesktopSsh } from './customer-mac-factory-desktop-ssh';
import { validateCustomerMacFactoryRuntimeProvenance, type NativeCustomerMacFactoryRuntime } from './customer-mac-factory-runtime-handoff';
import { CustomerTartLifetime, customerTartLifetimeSchemaSha256, type CustomerTartUpdateTarget, type CustomerTartUpdatePreservation } from './customer-tart-lifetime';
import type { BrowserWindow } from 'electron';
import { CustomerMacFactoryLocalArchive } from './customer-mac-factory-local-archive';

const namespace = 'customer-mac-factory-clones-v1';
const unavailable = () => new Error('Mini computer setup is unavailable in this app release. Install the latest Aglit app and retry.');
type State = 'preparing' | 'account-enrolled' | 'desktop-verified' | 'interrupted';
interface Record {
  kind: 'customer-mac-factory-clone-v1'; owner: Readonly<CustomerLocalOsPrincipal>; vmId: string;
  restoreId: string; state: State; catalogSha256: string; archiveSha256: string;
  runtimeReady: false; modelAccountsCopied: false; firstGuiLoginVerified: boolean;
}
export interface CustomerMacFactoryConsumerDependencies {
  storage: Pick<FileStorageManager, 'get' | 'put'>; profile: string; appBundle: string;
  localPrincipal(): Promise<CustomerLocalOsPrincipal>;
  verifyPublisher(): Promise<void>;
  /** Ready native Electron safeStorage; no renderer or key material is accepted. */
  protectedStorage: MacProtectedStorage;
  tartExecutable(vmId: string, assertLive: () => Promise<void>, signal: AbortSignal): Promise<string>;
  progress(status: { vmId: string; phase: string; downloadedBytes?: number }): void;
  signal: AbortSignal;
}
/** Native-only consumer. An installed signed catalog is release authority; IDs never are.
 * No catalog is shipped by this change, and enrollment never grants runtime access. */
export class CustomerMacFactoryConsumer {
  private readonly root: string;
  private child?: ChildProcess;
  private readonly ownedChildren = new Map<ChildProcess, Promise<void>>();
  private readonly lifetimes = new Map<ChildProcess, CustomerTartLifetime>();
  private credential?: Buffer;
  private readonly desktopCredentials: CustomerMacDesktopCredentialStore;
  private desktop?: { context: CustomerMacDesktopContext; enrolled: CustomerMacDesktopEnrollment };
  private display?: { child: ChildProcess; capture: PrivateTartVncCapture };
  private currentChild(): CustomerMacFactoryConsumer['child'] { return this.child; }
  private currentDisplay(): CustomerMacFactoryConsumer['display'] { return this.display; }
  private firstDesktop?: CustomerMacFirstDesktop;
  private desktopDeadline?: number;
  private desktopBusy = false;
  private continuationLifetime?:CustomerTartLifetime;
  private activateWarmView?:()=>Promise<void>;
  private updateHeld=false;
  private updateAttempted=false;
  private updateDetached=false;
  private currentBootSession?:string;
  private retainedMaterial?:string;
  private get materialBundle(){return this.continuationLifetime?.context.originalBundle??this.retainedMaterial??this.deps.appBundle;}
  private verifiedRuntime?: NativeCustomerMacFactoryRuntime;
  private verifyRuntimeDesktop?: () => Promise<void>;
  private runtimeChecking = false;
  private resourceReader?: () => Promise<CustomerVmResourceState>;
  async readResources(): Promise<CustomerVmResourceState> {
    if (!this.resourceReader) throw new Error('Original native VM resources unavailable');
    return this.resourceReader();
  }
  private transition?: { oldChild: ChildProcess; newChild?: ChildProcess; phase: 'requesting' | 'waiting' | 'starting'; deadline: number; closed: boolean };
  private ownedRecord?: Record;
  private operationOwner?: Readonly<CustomerLocalOsPrincipal>;
  private readonly cancellation = new AbortController();
  private readonly signal: AbortSignal;
  private busy = false;
  private choosingArchive = false;
  private downloadedArchive?: { file: CustomerMacFactoryLocalArchive; owner: CustomerLocalOsPrincipal; catalogSha256: string };
  private readonly directories = new Map<string, { dev: number; ino: number }>();
  private pending?: { record: Record; publication?: { original: Record; next: Record; deadline: number }; assertLive(): Promise<void>;
    recoveryClosed?(settled: boolean): Promise<void> };
  private readonly pendingPoll: ReturnType<typeof setInterval>;
  private pendingChecking = false;
  private revoked = false;
  private revoking?: Promise<boolean>;
  private transportPublisherSha256?: string;
  private desktopPublisherSha256?: string;
  private readonly onAbort = () => { void this.revokePending(); };
  constructor(protected readonly deps: CustomerMacFactoryConsumerDependencies) {
    this.root = path.join(deps.profile, 'customer-mac-factory-v1');
    this.desktopCredentials = new CustomerMacDesktopCredentialStore(deps.profile, deps.protectedStorage);
    this.signal = AbortSignal.any([deps.signal, this.cancellation.signal]);
    this.pendingPoll = setInterval(() => {
      if (!this.pending || this.pendingChecking) return;
      this.pendingChecking = true;
      void this.pending.assertLive().catch(() => this.revokePending()).finally(() => { this.pendingChecking = false; });
    }, 2000);
    this.pendingPoll.unref();
    this.signal.addEventListener('abort', this.onAbort, { once: true });
    if (this.signal.aborted) this.onAbort();
  }
  private async directory(directory: string, create = false) {
    if (create) {
      try { await fs.promises.mkdir(directory, { mode: 0o700 }); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    }
    const s = await fs.promises.lstat(directory);
    if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o077) ||
        await fs.promises.realpath(directory) !== directory) throw new Error('Private original factory clone custody required');
    const held = this.directories.get(directory);
    if (held && (held.dev !== s.dev || held.ino !== s.ino)) throw new Error('Original factory custody directory replaced');
    this.directories.set(directory, { dev: s.dev, ino: s.ino });
  }
  private async file(file: string, limit?: number, privateFile = true): Promise<{ bytes?: Buffer; sha256: string; size: number }> {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const s = await handle.stat();
      if (!s.isFile() || s.nlink !== 1 || !Number.isSafeInteger(s.size) ||
          (limit !== undefined && s.size > limit) ||
          (privateFile && (s.uid !== process.getuid?.() || (s.mode & 0o077)))) throw new Error('Intact factory custody file required');
      const hash = createHash('sha256'); const chunks: Buffer[] = [];
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        hash.update(chunk); if (limit !== undefined) chunks.push(Buffer.from(chunk));
      }
      const after = await handle.stat(); const named = await fs.promises.lstat(file);
      if (s.dev !== named.dev || s.ino !== named.ino || s.size !== after.size || s.mtimeMs !== after.mtimeMs || s.ctimeMs !== after.ctimeMs)
        throw new Error('Factory custody file changed');
      return { sha256: hash.digest('hex'), size: s.size, ...(limit !== undefined ? { bytes: Buffer.concat(chunks) } : {}) };
    } finally { await handle.close(); }
  }
  /** Ordinary customer admission always requires the complete qualified catalog.
   * A separately bundled build-only subclass can share the native operations;
   * no IPC input, environment flag or customer fallback selects that subclass. */
  protected async catalog(): Promise<{ catalog: CustomerMacFactoryMaterial; sha256: string }> {
    return this.admitInstalledMaterial('customer-mac-factory.json', parseCustomerMacFactoryCatalog);
  }
  protected async admitInstalledMaterial(leaf: 'customer-mac-factory.json' | 'customer-mac-factory-qualification.json',
    parse: (raw: string) => CustomerMacFactoryMaterial): Promise<{ catalog: CustomerMacFactoryMaterial; sha256: string }> {
    if (!['customer-mac-factory.json', 'customer-mac-factory-qualification.json'].includes(leaf)) throw unavailable();
    await this.deps.verifyPublisher();
    const file = path.join(this.materialBundle, 'Contents/Resources', leaf);
    let data: Awaited<ReturnType<CustomerMacFactoryConsumer['file']>>;
    try { data = await this.file(file, 65536, false); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw unavailable(); throw e; }
    const catalog = parse(data.bytes!.toString('utf8'));
    const helper = path.join(this.materialBundle, 'Contents/Resources/customer-tart-channel');
    try { if ((await this.file(helper, undefined, false)).sha256 !== catalog.transportHelperSha256) throw new Error('Signed native bootstrap transport differs from this release'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw unavailable(); throw e; }
    if (this.transportPublisherSha256 !== catalog.transportHelperSha256) {
      await this.command('/usr/bin/codesign', ['--verify', '--strict', '-R',
        '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"', helper],
        this.root, () => this.deps.verifyPublisher());
      if ((await this.file(helper, undefined, false)).sha256 !== catalog.transportHelperSha256) throw new Error('Native bootstrap transport changed during admission');
      this.transportPublisherSha256 = catalog.transportHelperSha256;
    }
    await this.deps.verifyPublisher();
    if ((await this.file(file, 65536, false)).sha256 !== data.sha256) throw new Error('Installed factory catalog changed');
    await this.verifyDesktopPayload(catalog);
    return { catalog, sha256: data.sha256 };
  }
  private async verifyDesktopPayload(catalog: CustomerMacFactoryMaterial) {
    const payload = catalog.desktopPayload;
    const signature = payload.vncHelperSha256 + payload.observerSha256;
    for (const [leaf, digest, expectedBytes] of [
      ['customer-mac-vnc-client', payload.vncHelperSha256, undefined],
      ['customer-guest-desktop-observer', payload.observerSha256, payload.observerBytes],
    ] as const) {
      const resource = path.join(this.materialBundle, 'Contents/Resources', leaf);
      let actual: Awaited<ReturnType<CustomerMacFactoryConsumer['file']>>;
      try { actual = await this.file(resource, undefined, false); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw unavailable(); throw error; }
      if (actual.sha256 !== digest || (expectedBytes !== undefined && actual.size !== expectedBytes)) throw new Error('Signed desktop payload differs from this release');
      if (this.desktopPublisherSha256 !== signature) {
        await this.command('/usr/bin/codesign', ['--verify', '--strict', '-R',
          '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"', resource],
          this.root, () => this.deps.verifyPublisher());
        if ((await this.file(resource, undefined, false)).sha256 !== digest) throw new Error('Desktop payload changed during admission');
      }
    }
    this.desktopPublisherSha256 = signature;
  }
  private async verifyLifetimePayload(catalog: CustomerMacFactoryMaterial,bundle=this.materialBundle): Promise<string> {
    const binding = catalog.lifetimeHelper;
    if (!binding || binding.schemaSha256 !== customerTartLifetimeSchemaSha256) throw unavailable();
    const helper = path.join(bundle, 'Contents/Resources/customer-tart-lifetime');
    const actual = await this.file(helper, 1048576, false);
    if (actual.sha256 !== binding.sha256 || actual.size !== binding.bytes) throw unavailable();
    await this.command('/usr/bin/codesign', ['--verify', '--strict', '-R',
      '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"', helper],
      this.root, () => this.deps.verifyPublisher());
    if ((await this.file(helper, 1048576, false)).sha256 !== actual.sha256) throw unavailable();
    return helper;
  }
  private async scope(owner: CustomerLocalOsPrincipal) {
    const current = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
    if (this.revoked || this.signal.aborted || !sameLocalOsSession(owner, current)) throw new Error('Factory clone owner or app session changed');
    for (const directory of this.directories.keys()) await this.directory(directory);
    await this.deps.verifyPublisher();
  }
  private env(tartHome: string): NodeJS.ProcessEnv {
    return { HOME: os.homedir(), USER: os.userInfo().username, LOGNAME: os.userInfo().username,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TART_HOME: tartHome };
  }
  private trackOwnedChild(child: ChildProcess): Promise<void> {
    const closed = new Promise<void>(resolve => child.once('close', () => {
      this.ownedChildren.delete(child); resolve();
    }));
    this.ownedChildren.set(child, closed);
    return closed;
  }
  private async settleOwnedChildren() {
    let bound: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.all([...this.ownedChildren.values()]), new Promise<never>((_resolve, reject) => {
        bound = setTimeout(() => reject(new Error('Original native setup children did not close; setup is preserved')), 12000);
      })]);
      if (this.ownedChildren.size) throw new Error('Original native setup children changed during shutdown');
    } finally { clearTimeout(bound); }
  }
  private async command(executable: string, args: string[], tartHome: string, live: () => Promise<void>, timeout = 30000, input?: Buffer, deadline?: number,
    stdoutPolicy = { maxBytes: 65536, trim: true }): Promise<string> {
    if (!Number.isSafeInteger(stdoutPolicy.maxBytes) || stdoutPolicy.maxBytes < 1 || stdoutPolicy.maxBytes > 65536)
      throw new Error('Bounded native factory output required');
    await live();
    const budget = Math.floor(Math.min(timeout, deadline === undefined ? timeout : deadline - performance.now()));
    if (budget < 1 || this.signal.aborted) throw new Error('Native factory command deadline expired');
    const child = spawn(executable, args, { env: this.env(tartHome), stdio: ['pipe', 'pipe', 'ignore'] });
    this.trackOwnedChild(child);
    const output: Buffer[] = []; let bytes = 0; let closed = false; let failure: Error | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let rejectInterrupted!: (error: Error) => void;
    const interrupted = new Promise<never>((_resolve, reject) => { rejectInterrupted = reject; });
    // Every race below owns this rejection; never leave an unobserved cancellation.
    void interrupted.catch(() => undefined);
    const completed = new Promise<number | null>(resolve => {
      child.once('close', code => { closed = true; resolve(code); });
      child.once('error', () => {
        failure ??= new Error('Native factory command did not start');
        rejectInterrupted(failure);
      });
    });
    const terminate = () => {
      if (closed) return;
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      killTimer ??= setTimeout(() => {
        if (!closed && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000);
    };
    const abort = () => {
      failure ??= new Error('Native factory command interrupted');
      terminate(); rejectInterrupted(failure);
    };
    const timer = setTimeout(abort, budget);
    this.signal.addEventListener('abort', abort, { once: true });
    if (this.signal.aborted) abort();
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > stdoutPolicy.maxBytes || failure) { chunk.fill(0); abort(); }
      else output.push(chunk);
    });
    child.stdout.once('error', abort); child.stdin.once('error', abort);
    const ready = new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve); child.once('error', () => reject(new Error('Native factory command did not start')));
    });
    try {
      await Promise.race([ready, interrupted]);
      await Promise.race([live(), interrupted]);
      if (failure || this.revoked || this.signal.aborted || (deadline !== undefined && performance.now() >= deadline)) throw new Error('Native factory command scope expired');
      child.stdin.end(input);
      const code = await Promise.race([completed, interrupted]);
      if (failure || code !== 0 || (deadline !== undefined && performance.now() >= deadline)) throw new Error('Native factory command did not complete');
      await Promise.race([live(), interrupted]);
      if (this.signal.aborted || (deadline !== undefined && performance.now() >= deadline)) throw new Error('Native factory command deadline expired');
      const result = Buffer.concat(output);
      try { const text = result.toString('utf8'); return stdoutPolicy.trim ? text.trim() : text; } finally { result.fill(0); }
    } finally {
      clearTimeout(timer); this.signal.removeEventListener('abort', abort);
      let cleanupBound: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!closed) {
          terminate();
          await Promise.race([completed, new Promise<never>((_resolve, reject) => {
            cleanupBound = setTimeout(() => reject(new Error('Owned native factory command did not settle; setup is preserved')), 5000);
          })]);
        }
      } finally {
        clearTimeout(killTimer); clearTimeout(cleanupBound);
        child.stdin.destroy(); child.stdout.destroy();
        for (const buffer of output) buffer.fill(0);
      }
    }
  }
  private parseRecord(value: unknown): Record {
    const v = value as Record;
    if (!v || typeof v !== 'object' || Array.isArray(v) ||
        Object.keys(v).sort().join(',') !== 'archiveSha256,catalogSha256,firstGuiLoginVerified,kind,modelAccountsCopied,owner,restoreId,runtimeReady,state,vmId' ||
        v.kind !== 'customer-mac-factory-clone-v1' || !/^aglit-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.vmId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.restoreId) ||
        !['preparing', 'account-enrolled', 'desktop-verified', 'interrupted'].includes(v.state) ||
        !/^[0-9a-f]{64}$/.test(v.catalogSha256) || !/^[0-9a-f]{64}$/.test(v.archiveSha256) ||
        v.runtimeReady !== false || v.modelAccountsCopied !== false || typeof v.firstGuiLoginVerified !== 'boolean' ||
        (v.state !== 'interrupted' && v.firstGuiLoginVerified !== (v.state === 'desktop-verified'))) throw new Error('Original native factory clone record required');
    return { ...v, owner: parseCustomerLocalOsPrincipal(v.owner) };
  }
  async current() {
    const stored = await this.deps.storage.get<unknown>(namespace, 'current'); if (!stored) return undefined;
    const record = this.parseRecord(stored); const owner = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
    if (!sameLocalOsIdentity(owner, record.owner)) throw new Error('Factory clone belongs to another native owner');
    await this.directory(this.root);
    const checkpoint = this.verifiedRuntime ? 'desktop-verified' as const : record.state;
    return { state: this.busy ? 'creating' as const : 'setup' as const, vmId: record.vmId, setupMethod: 'factory' as const,
      factoryCheckpoint: checkpoint, phase: checkpoint === 'desktop-verified' ? 'Your mini computer’s desktop and restart are verified' :
        record.firstGuiLoginVerified ? 'Open your mini computer to continue' :
        record.state === 'account-enrolled' ? 'Waiting for the mini computer’s first desktop sign-in' :
        record.state === 'interrupted' ? 'Setup was interrupted; the original mini computer is preserved' : 'Preparing your mini computer',
      renewalRequired: !this.verifiedRuntime && !sameLocalOsSession(owner, record.owner) };
  }
  async openSetup(signal?: AbortSignal): Promise<{ vmId: string }> {
    const record = this.parseRecord(await this.deps.storage.get(namespace, 'current'));
    if (!this.child && record.firstGuiLoginVerified && ['desktop-verified', 'interrupted'].includes(record.state)) {
      await this.recoverOriginal(record, signal); return { vmId: record.vmId };
    }
    await this.scope(record.owner);
    if (signal?.aborted || !['account-enrolled', 'desktop-verified'].includes(record.state) || !this.child ||
        this.child.exitCode !== null || this.child.signalCode !== null)
      throw new Error('Original mini computer window is unavailable; its interrupted setup has been preserved');
    if (record.state === 'account-enrolled') await this.finishDesktop();
    // The retained original/same-clone cold-start Tart child owns the native VM window.
    return { vmId: record.vmId };
  }
  private async readRuntimeResources(runtime: NativeCustomerMacFactoryRuntime, cloneDir: string, configurationSha256: string): Promise<CustomerVmResourceState> {
    await runtime.assertLive();
    const config = await this.config(cloneDir);
    const source = await this.file(path.join(cloneDir, 'config.json'), 32768);
    if (source.sha256 !== config.sha256 || config.sha256 !== configurationSha256) throw new Error('Original VM configuration changed');
    const raw = parseFactoryJson(source.bytes!.toString('utf8')) as { [key: string]: unknown };
    const display = raw.display as { width?: unknown; height?: unknown; unit?: unknown };
    if (!display || !['px', 'pt'].includes(display.unit as string) || !Number.isSafeInteger(raw.cpuCountMin) || !Number.isSafeInteger(raw.memorySizeMin))
      throw new Error('Actual Tart resource values required');
    const limits = { ...customerVmResourceLimits(os.cpus().length, os.totalmem()), cpuMin: Math.max(1, Number(raw.cpuCountMin)),
      memoryMinMiB: Math.max(2048, Number(raw.memorySizeMin) / 1048576) };
    const values = parseCustomerVmResources({ cpuCount: raw.cpuCount, memoryMiB: Number(raw.memorySize) / 1048576,
      display: { width: display.width, height: display.height } }, { cpuMax: 64, memoryMaxMiB: 131072 });
    await runtime.assertLive();
    return { values, limits, stopped: false, editable: false, revision: 0, changeUnavailableReason: 'native-restart-recovery-unavailable' };
  }
  private async recoverOriginal(record: Record, signal?: AbortSignal,continuing=false,warmRequestId?:string): Promise<void> {
    if (this.busy || this.pending || this.child || this.verifiedRuntime || this.revoked || this.signal.aborted || signal?.aborted)
      throw new Error('Finish the current mini computer operation first');
    this.busy = true;
    const abort = () => { void this.revokePending(); };
    signal?.addEventListener('abort', abort, { once: true });
    let recoveryFailed = false;
    let recordAttempt: ((state: 'opening' | 'verified' | 'closed' | 'failed') => Promise<void>) | undefined;
    try {
      const owner = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal()); this.operationOwner = owner;
      if (!sameLocalOsIdentity(owner, record.owner)) throw new Error('Open this mini computer on its original Mac and account');
      let continued:CustomerTartLifetime|undefined,newLifetimeHelper:string|undefined,newLifetimeHash:string|undefined;
      if(continuing){
        const cloneDir=path.join(this.root,record.restoreId,'tart/vms',record.vmId),clone=await this.config(cloneDir);
        const current=await this.catalog();newLifetimeHelper=await this.verifyLifetimePayload(current.catalog);newLifetimeHash=current.catalog.lifetimeHelper!.sha256;
        const lifetimeOptions={helper:newLifetimeHelper,tartExecutable:'',cloneDirectory:cloneDir,configurationSha256:clone.sha256,
          vmId:record.vmId,catalogSha256:record.catalogSha256,signal:this.signal,onOwnedChild:(child:ChildProcess)=>{this.trackOwnedChild(child);},
          assertLive:async()=>{await this.scope(owner);if(canonicalDesktopJson(await this.deps.storage.get(namespace,'current'))!==canonicalDesktopJson(record)||(await this.config(cloneDir)).sha256!==clone.sha256)throw unavailable();}};
        continued=warmRequestId?await CustomerTartLifetime.standbyUpdate(lifetimeOptions,warmRequestId):await CustomerTartLifetime.continueUpdate(lifetimeOptions);
        // Native warm admission already holds the original Tart. From here on,
        // failed standby cleanup is detach-only and cannot mark the clone interrupted.
        if(warmRequestId)this.updateHeld=true;
        this.continuationLifetime=continued;this.child=continued.child;this.lifetimes.set(continued.child,continued);
        await this.command('/usr/bin/codesign',['--verify','--deep','--strict','-R','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',this.materialBundle],this.root,()=>this.scope(owner));
      }
      if(!continuing){
        const installed=await this.catalog();
        if(installed.sha256!==record.catalogSha256){
          const active=currentGeneration(this.deps.profile);if(!active)throw unavailable();
          const generation=generationDirectoryFor(this.deps.profile,active.value.sourceCommit);
          if(generationCanonical(this.deps.appBundle)!==generationCanonical(path.join(generation,'Aglit AI.app')))throw unavailable();
          const ledger=parseFactoryJson(generationPrivateRead(path.join(generation,'guardian-warm-active.json')).toString('utf8')) as {originalBundle:string;catalogPath:string;catalogSha256:string;sourceCommit:string;version:string;receiptSha256:string};
          validateCustomerMacFactorySourceValue(ledger,lifetimeSchema.$defs.warmActiveLedger);
          const receipt=generationReceipt(this.deps.profile,active.value.sourceCommit);
          const originals=[path.join(os.homedir(),'Applications','Aglit AI.app'),'/Applications/Aglit AI.app'];
          const relative=path.relative(path.join(this.deps.profile,'host-generations'),ledger.originalBundle);
          if(!originals.includes(ledger.originalBundle)&&!(/^[a-f0-9]{40}\/Aglit AI\.app$/.test(relative)))throw unavailable();
          if(fs.realpathSync(ledger.originalBundle)!==ledger.originalBundle||ledger.sourceCommit!==active.value.sourceCommit||ledger.version!==active.value.version||ledger.receiptSha256!==active.value.receiptSha256||receipt.sourceCommit!==ledger.sourceCommit||ledger.catalogSha256!==record.catalogSha256||ledger.catalogPath!==path.join(ledger.originalBundle,'Contents/Resources/customer-mac-factory.json'))throw unavailable();
          await this.command('/usr/bin/codesign',['--verify','--deep','--strict','-R','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',ledger.originalBundle],this.root,()=>this.scope(owner));
          newLifetimeHelper=await this.verifyLifetimePayload(installed.catalog,this.deps.appBundle);newLifetimeHash=installed.catalog.lifetimeHelper!.sha256;
          this.retainedMaterial=ledger.originalBundle;
        }
      }
      const admitted = await this.catalog(); const catalog = admitted.catalog;
      if (!isSharedAdmin(catalog) || record.catalogSha256 !== admitted.sha256 || record.archiveSha256 !== catalog.archive.sha256)
        throw new Error('This mini computer needs its matching Aglit release');
      await this.directory(this.root);
      const directory = path.join(this.root, record.restoreId); await this.directory(directory);
      const tartHome = path.join(directory, 'tart'); await this.directory(tartHome); await this.directory(path.join(tartHome, 'vms'));
      const cloneDir = path.join(tartHome, 'vms', record.vmId); const clone = await this.config(cloneDir);
      const checkpointFile = await this.file(path.join(directory, 'first-desktop.json'), 65536);
      const checkpoint = parseFactoryJson(checkpointFile.bytes!.toString('utf8')) as CustomerMacFirstDesktopCheckpoint;
      checkCustomerMacDesktopContract(checkpoint, 'checkpoint');
      const binding = checkpoint.binding;
      if (binding.vmId !== record.vmId || binding.restoreId !== record.restoreId || binding.catalogSha256 !== admitted.sha256 ||
          binding.factoryId !== catalog.manifest.factoryId || binding.workerSourceCommit !== catalog.factorySourceCommit ||
          binding.cloneConfigurationSha256 !== clone.sha256 || binding.cloneVZIdentifierSha256 !== clone.vz || binding.actualMac !== clone.mac ||
          canonicalDesktopJson(binding.owner) !== canonicalDesktopJson(desktopStableOwner(owner)) ||
          canonicalDesktopJson(checkpoint.enrolled.binding) !== canonicalDesktopJson(binding) ||
          checkpoint.firstBoot.bootSessionUuid === checkpoint.coldBoot.bootSessionUuid)
        throw new Error('The original mini computer could not be verified');
      const context: CustomerMacDesktopContext = { owner, catalog, binding };
      const clientIdentity = path.join(directory, 'identity'); const identitySha = (await this.file(clientIdentity)).sha256;
      const knownHosts = path.join(directory, 'known_hosts'); const knownHostsSha = (await this.file(knownHosts)).sha256;
      const enrollmentFile = await this.file(path.join(directory, 'enrollment.json'), 65536);
      const request: FactoryRequestBinding = { factoryId: binding.factoryId, ownerVmId: record.vmId.slice(6), requestNonce: binding.enrollmentNonce,
        workerSourceCommit: binding.workerSourceCommit, expectedMac: clone.mac, expectedSerial: binding.actualSerial,
        cloneVZIdentifierSha256: clone.vz, cloneConfigurationSha256: clone.sha256 };
      const historical = parseCustomerMacFactoryProof(enrollmentFile.bytes!.toString('utf8'), 'enroll', catalog, request, binding.sshClientPublicKey);
      const lifetimeHelper = newLifetimeHelper??await this.verifyLifetimePayload(catalog);
      let tart: string | undefined, tartSha: string | undefined;
      const original = async () => {
        await this.scope(owner); if (signal?.aborted) throw new Error('Opening the mini computer was cancelled');
        if (canonicalDesktopJson(await this.deps.storage.get(namespace, 'current')) !== canonicalDesktopJson(record) ||
            (await this.catalog()).sha256 !== admitted.sha256 || (await this.config(cloneDir)).sha256 !== clone.sha256 ||
            (await this.file(clientIdentity)).sha256 !== identitySha || (await this.file(knownHosts)).sha256 !== knownHostsSha ||
            (await this.file(path.join(directory, 'enrollment.json'), 65536)).sha256 !== enrollmentFile.sha256 ||
            (await this.file(path.join(directory, 'first-desktop.json'), 65536)).sha256 !== checkpointFile.sha256 ||
            (await this.file(lifetimeHelper, 1048576, false)).sha256 !== (newLifetimeHash??catalog.lifetimeHelper!.sha256) ||
            (tart && (await this.file(tart, undefined, false)).sha256 !== tartSha)) throw new Error('The original mini computer changed while opening');
      };
      const enrolled = await this.desktopCredentials.load(context, original);
      if (canonicalDesktopJson(enrolled) !== canonicalDesktopJson(checkpoint.enrolled) || historical.guestGeneratedUid !== enrolled.guestGeneratedUid ||
          historical.sshHostPublicKey !== enrolled.sshHostPublicKey || historical.sshHostFingerprint !== enrolled.sshHostFingerprint ||
          (await this.file(knownHosts, 65536)).bytes!.toString('utf8') !== `aglit-guest-${record.vmId} ${enrolled.sshHostPublicKey}\n`)
        throw new Error('The original mini computer login could not be verified');
      tart = continued?continued.context.tartExecutable:await this.deps.tartExecutable(record.vmId, original, this.signal); tartSha = (await this.file(tart, undefined, false)).sha256;
      if (await this.command('/usr/bin/ssh-keygen', ['-y', '-f', clientIdentity], tartHome, original) !== binding.sshClientPublicKey)
        throw new Error('The original mini computer key changed');
      const metadata = parseFactoryJson(await this.command(tart, ['get', record.vmId, '--format', 'json'], tartHome, original)) as { Running?: unknown };
      const leaves = await fs.promises.readdir(cloneDir);
      if (metadata.Running !== continuing || leaves.some(leaf => !['config.json', 'disk.img', 'nvram.bin', 'control.sock'].includes(leaf)))
        throw new Error('Stop the original mini computer before reopening it');
      for (const leaf of ['disk.img', 'nvram.bin']) {
        const st = await fs.promises.lstat(path.join(cloneDir, leaf));
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.uid !== owner.uid || (st.mode & 0o077)) throw new Error('The original mini computer files are unavailable');
      }
      const attemptId = randomUUID(); const attemptKey = `recovery:${attemptId}`;
      const attempt = { kind: 'aglit-customer-mac-factory-recovery-v1', attemptId, vmId: record.vmId, restoreId: record.restoreId,
        nativeOwnerSha256: desktopPublicDigest(owner), enrollmentSha256: enrollmentFile.sha256, checkpointSha256: checkpointFile.sha256,
        configurationSha256: clone.sha256, startedAtUTC: new Date().toISOString(), state: 'opening',
        bootSessionUuid: null as string | null, guardianPid: null as number | null, tartPid: null as number | null, desktopFrameSha256: null as string | null };
      recordAttempt = async state => { attempt.state = state; validateCustomerMacFactorySourceValue(attempt, recoverySchema); await this.deps.storage.put(namespace, attemptKey, { ...attempt }); };
      await original(); if(!continuing)await recordAttempt('opening');
      const deadline = performance.now() + 360000;
      const lifetime = continued??await (this.retainedMaterial?CustomerTartLifetime.startRetained:CustomerTartLifetime.start).call(CustomerTartLifetime,{ helper: lifetimeHelper, tartExecutable: tart, cloneDirectory: cloneDir,
        configurationSha256: clone.sha256, vmId: record.vmId,catalogSha256:admitted.sha256, signal: this.signal, assertLive: original,
        onOwnedChild: child => { this.trackOwnedChild(child); } });
      const child = lifetime.child; this.child = child; this.lifetimes.set(child, lifetime);
      const channel = async () => {
        await original();
        if (this.child !== child || child.exitCode !== null || child.signalCode !== null) throw new Error('The mini computer stopped while opening');
        await lifetime.assertLive();
        const socket = await fs.promises.lstat(path.join(cloneDir, 'control.sock'));
        if (!socket.isSocket() || socket.uid !== owner.uid || socket.isSymbolicLink()) throw new Error('The mini computer connection is unavailable');
      };
      const capture = createPrivateTartVncCapture(child, channel, this.signal, () => ({ tartPid: lifetime.tartPid, guardianPid: lifetime.guardianPid,...(continued?{transportPid:child.pid,guardianEndpoint:continued.context.endpoint}:{}) }));
      this.display = { child, capture }; lifetime.privateVnc.on('data', (bytes: Buffer) => capture.accept(bytes));
      lifetime.privateVnc.once('error', () => { capture.dispose(); void this.revokePending(); });
      child.once('close', () => { if (this.child === child && !this.revoking) { recoveryFailed = true; void this.revokePending(); } });
      const bootDeadline = Math.min(deadline, performance.now() + 180000);
      for (;;) {
        try { await channel(); break; }
        catch (error) { if (this.signal.aborted || signal?.aborted || performance.now() >= bootDeadline || child.exitCode !== null || child.signalCode !== null) throw error;
          await new Promise(resolve => setTimeout(resolve, Math.min(250, Math.max(1, bootDeadline - performance.now())))); }
      }
      const pending = { record, assertLive: channel, recoveryClosed: async (settled: boolean) => { if(!continuing)await recordAttempt!(settled && !recoveryFailed ? 'closed' : 'failed'); } };
      this.pending = pending; this.desktop = { context, enrolled };
      const assertContext = async (candidate: CustomerMacDesktopContext) => { if (this.pending !== pending || candidate !== context || this.desktop?.context !== context) throw new Error('The mini computer connection changed'); await channel(); };
      const assertOriginal = async (candidate: CustomerMacDesktopContext, actual: CustomerMacDesktopEnrollment) => {
        await assertContext(candidate); if (canonicalDesktopJson(actual) !== canonicalDesktopJson(enrolled)) throw new Error('The mini computer login changed');
      };
      const ssh = new CustomerMacFactoryDesktopSsh({ credentialPolicy: catalog.credentialPolicy, vmId: record.vmId, restoreId: record.restoreId,
        tart, tartHome, identity: clientIdentity, knownHosts, observerSha256: catalog.desktopPayload.observerSha256, observerBytes: catalog.desktopPayload.observerBytes,
        assertOriginal: channel, observerBytesVerified: async () => { await channel(); await this.verifyDesktopPayload(catalog); return (await this.file(path.join(this.materialBundle, 'Contents/Resources/customer-guest-desktop-observer'), 1048576, false)).bytes!; },
        command: (executable, args, timeout, input, end) => this.command(executable, args, tartHome, channel, timeout, input, end) });
      const status = async (_context: CustomerMacDesktopContext, requestNonce: string, end: number) => {
        await channel(); const input = Buffer.from(JSON.stringify({ kind: 'aglit-customer-mac-pristine-enrollment-v3', credentialPolicy: 'shared-admin-v1', setupMode: 'pristine-first-boot', action: 'status', ...request, requestNonce }) + '\n');
        try { return await runCustomerTartBootstrap({ helper: path.join(this.materialBundle, 'Contents/Resources/customer-tart-channel'), cloneDirectory: cloneDir,
          vmChild: child, tartPid: lifetime.tartPid, input, signal: this.signal, deadline: end, onOwnedChild: value => { this.trackOwnedChild(value); }, assertLive: channel }); }
        finally { input.fill(0); }
      };
      this.firstDesktop = new CustomerMacFirstDesktop({ credentialStore: this.desktopCredentials, signal: this.signal, assertContext, assertOriginal, status,
        verifyDesktopPayload: async () => { await channel(); await this.verifyDesktopPayload(catalog); },
        nativeVncHelper: async () => { await channel(); return path.join(this.materialBundle, 'Contents/Resources/customer-mac-vnc-client'); },
        takeDisplayEndpoint: async end => { await channel(); return capture.take(Math.max(1, Math.min(180000, Math.floor(end - performance.now())))); },
        observeGuest: async (candidate, actual, query, password, end) => { await assertOriginal(candidate, actual); return ssh.observe(query, password, end); },
        progress: phase => this.deps.progress({ vmId: record.vmId, phase }) });
      if(continued)await this.desktopCredentials.withCredential(context,enrolled,channel,password=>ssh.admitExistingObserver(password,deadline));
      let observedBoot:string,observedFrame:string|null=null;
      if(warmRequestId){
        // This authenticated observer checks the original Aqua/secure-token/
        // volume-owner/boot tuple without obtaining VNC input authority.
        await this.firstDesktop.verifyContinuedDesktop(context,continued!.context.bootSessionUuid);
        observedBoot=continued!.context.bootSessionUuid;
        this.activateWarmView=async()=>{await continued!.waitWarmActive();const actual=await this.firstDesktop!.continueDesktop(context,observedBoot,performance.now()+180000);if(actual.observation.bootSessionUuid!==observedBoot)throw unavailable();};
      }else{const observed=continued?await this.firstDesktop.continueDesktop(context,continued.context.bootSessionUuid,deadline):await this.firstDesktop.recover(context, checkpoint.coldBoot.bootSessionUuid, deadline);observedBoot=observed.observation.bootSessionUuid;observedFrame=observed.frame;}
      this.currentBootSession=observedBoot;
      const provenance = validateCustomerMacFactoryRuntimeProvenance({ kind: 'aglit-customer-mac-factory-runtime-provenance-v1', vmId: record.vmId,
        cloneId: record.restoreId, factoryId: catalog.manifest.factoryId, workerSourceCommit: catalog.factorySourceCommit,
        catalogSha256: admitted.sha256, archiveSha256: catalog.archive.sha256, enrollmentSha256: enrollmentFile.sha256, checkpointSha256: checkpointFile.sha256,
        cloneConfigurationSha256: clone.sha256, cloneVZIdentifierSha256: clone.vz, knownHostsSha256: knownHostsSha, guestGeneratedUid: enrolled.guestGeneratedUid });
      const runtime: NativeCustomerMacFactoryRuntime = Object.freeze({ vmId: record.vmId, restoreId: record.restoreId, owner, provenance,...(continued?{continuedForUpdate:true as const,continuation:continued.context,...(warmRequestId?{warmForUpdate:true as const}:{})}:{recovered:true as const}), signal: this.signal,
        options: Object.freeze({ vmId: record.vmId, sshUser: customerMacGuestUser(binding), sshIdentityFile: clientIdentity, sshKnownHostsFile: knownHosts, guestApiPort: 49117 }),
        assertLive: async () => { if (this.verifiedRuntime !== runtime || this.pending !== pending) throw new Error('The mini computer connection closed'); await channel(); },
        privateAddress: async (end?:AbortSignal) => { await runtime.assertLive(); if (end?.aborted) throw new Error('Opening the mini computer was cancelled'); const ip = await ssh.privateAddress(performance.now() + 15000); await runtime.assertLive(); return ip; },
        stopOriginal: async () => { if (!await this.revokePending()) throw new Error('The mini computer could not stop cleanly'); } });
      this.verifiedRuntime = runtime;
      this.verifyRuntimeDesktop = async () => {
        await runtime.assertLive();
        if (!this.firstDesktop) throw new Error('The mini computer desktop is unavailable');
        if(continued)await this.firstDesktop.verifyContinuedDesktop(context,observedBoot);else await this.firstDesktop.verifyCurrentDesktop(context,observedBoot);
        await runtime.assertLive();
      };
      await this.verifyRuntimeDesktop();
      attempt.bootSessionUuid = observedBoot; attempt.guardianPid = lifetime.guardianPid; attempt.tartPid = lifetime.tartPid; attempt.desktopFrameSha256 = observedFrame;
      if(!continuing)await recordAttempt('verified'); await runtime.assertLive();
      this.resourceReader = () => this.readRuntimeResources(runtime, cloneDir, clone.sha256);
    } catch (error) {
      recoveryFailed = true;
      const settled = await this.revokePending();
      if (recordAttempt&&!continuing) await recordAttempt('failed');
      if (!settled) throw new Error('The mini computer could not finish closing; keep this app open');
      throw error;
    } finally { signal?.removeEventListener('abort', abort); this.busy = false; this.operationOwner = undefined; }
  }
  async continueHostUpdate():Promise<boolean>{
    const record=await this.deps.storage.get<Record>(namespace,'current');if(!record)return false;
    const file=path.join(this.root,record.restoreId,'update-continuation.json');
    try{await this.file(file,8192);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
    if(record.state!=='desktop-verified'||!record.firstGuiLoginVerified)throw unavailable();
    await this.recoverOriginal(record,undefined,true);return true;
  }
  async standbyHostUpdate(requestId:string):Promise<boolean>{
    const record=await this.deps.storage.get<Record>(namespace,'current');if(!record||record.state!=='desktop-verified'||!record.firstGuiLoginVerified)throw unavailable();
    await this.recoverOriginal(record,undefined,true,requestId);return true;
  }
  async completeHostUpdate(){
    if(!this.continuationLifetime||!this.verifiedRuntime?.continuedForUpdate)throw unavailable();
    await this.runtimeHandoff();if(this.verifiedRuntime.warmForUpdate){if(!this.activateWarmView)throw unavailable();await this.activateWarmView();await this.continuationLifetime.completeWarmContinuation();this.updateHeld=false;this.activateWarmView=undefined;}else await this.continuationLifetime.completeContinuation();
  }
  async assertWarmHostUpdateSupported(){const lifetime=this.child&&this.lifetimes.get(this.child);if(!lifetime?.supportsWarmHostUpdate())throw unavailable();await lifetime.assertLive();}
  async prepareWarmHostUpdate(target:import('./customer-tart-lifetime').CustomerTartWarmTarget,preservation:CustomerTartUpdatePreservation,assertAdmission:()=>Promise<void>){
    const runtime=await this.runtimeHandoff(),child=this.child,lifetime=child&&this.lifetimes.get(child);
    if(!runtime||!child||!lifetime||this.busy||this.desktopBusy||this.transition||this.updateHeld||this.updateAttempted||this.currentBootSession!==preservation.bootSessionUuid)throw unavailable();
    await this.assertWarmHostUpdateSupported();
    const held=await lifetime.prepareWarmUpdate(target,preservation,async()=>{await assertAdmission();this.updateAttempted=true;});this.updateHeld=true;return held;
  }
  async warmHostStatus(){const lifetime=this.child&&this.lifetimes.get(this.child);if(!lifetime)throw unavailable();return lifetime.warmStatus();}
  async commitWarmHostUpdate(candidatePid:number,readyProofSha256:string){const lifetime=this.child&&this.lifetimes.get(this.child);if(!lifetime)throw unavailable();await lifetime.commitWarmUpdate(candidatePid,readyProofSha256);}
  async prepareHostUpdate(target:CustomerTartUpdateTarget,preservation:CustomerTartUpdatePreservation,assertAdmission:()=>Promise<void>){
    const runtime=await this.runtimeHandoff(),child=this.child,lifetime=child&&this.lifetimes.get(child);
    if(!runtime||!child||!lifetime||this.busy||this.desktopBusy||this.transition||this.updateHeld||this.updateAttempted||this.currentBootSession!==preservation.bootSessionUuid)throw unavailable();
    const held=await lifetime.prepareUpdate(target,preservation,async()=>{await assertAdmission();this.updateAttempted=true;});this.updateHeld=true;clearInterval(this.pendingPoll);return held;
  }
  async detachHostUpdate(){
    if(this.updateDetached)return;
    const child=this.child,lifetime=child&&this.lifetimes.get(child);if((!this.updateHeld&&!this.updateAttempted)||!child||!lifetime)throw unavailable();
    await this.firstDesktop?.closeOwnedDisplays();this.display?.capture.dispose();this.display=undefined;
    if(this.updateHeld)lifetime.detachForUpdate();else await lifetime.stop();this.updateDetached=true;this.ownedChildren.delete(child);this.lifetimes.delete(child);this.child=undefined;
    await this.settleOwnedChildren();this.pending=undefined;this.verifiedRuntime=undefined;this.verifyRuntimeDesktop=undefined;this.resourceReader=undefined;
  }
  /** Native-only capability: metadata or persisted IDs cannot recreate it after app loss. */
  async runtimeHandoff(): Promise<NativeCustomerMacFactoryRuntime | undefined> {
    const runtime = this.verifiedRuntime;
    if (!runtime) return undefined;
    if (!this.verifyRuntimeDesktop || this.runtimeChecking) throw new Error('Original factory runtime handoff is unavailable');
    this.runtimeChecking = true;
    try {
      await runtime.assertLive(); await this.verifyRuntimeDesktop(); await runtime.assertLive();
      if (this.verifiedRuntime !== runtime) throw new Error('Original factory runtime handoff changed');
      return runtime;
    } finally { this.runtimeChecking = false; }
  }
  private async finishDesktop() {
    if (this.desktopBusy || !this.desktop || !this.firstDesktop || !this.pending) throw new Error('Original desktop continuation unavailable; setup preserved');
    this.desktopBusy = true;
    const desktop = this.desktop; const pending = this.pending;
    this.desktopDeadline = performance.now() + 360000;
    const timer = setTimeout(() => { void this.revokePending(); }, 360000);
    let rejectInterrupted!: (error: Error) => void;
    const interrupted = new Promise<never>((_resolve, reject) => { rejectInterrupted = reject; });
    void interrupted.catch(() => undefined);
    const abort = () => rejectInterrupted(new Error('Original desktop continuation interrupted'));
    this.signal.addEventListener('abort', abort, { once: true });
    if (this.signal.aborted) abort();
    const continuation = this.firstDesktop.finish(desktop.context);
    const settled = continuation.then(() => undefined, () => undefined);
    try { await Promise.race([continuation, interrupted]); await pending.assertLive(); }
    catch (error) {
      if (!await this.revokePending()) throw new AggregateError([error], 'Original desktop continuation stopped; native shutdown needs attention');
      let bound: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([settled, new Promise<never>((_resolve, reject) => {
          bound = setTimeout(() => reject(new Error('Original desktop continuation cleanup did not settle; setup preserved')), 5000);
        })]);
      } finally { clearTimeout(bound); }
      throw error;
    }
    finally { this.signal.removeEventListener('abort', abort); clearTimeout(timer); this.desktopDeadline = undefined; this.desktopBusy = false; }
  }
  private async config(directory: string) {
    await this.directory(directory);
    const file = await this.file(path.join(directory, 'config.json'), 32768);
    const v = parseFactoryJson(file.bytes!.toString('utf8')) as { os?: unknown; arch?: unknown; macAddress?: unknown; ecid?: unknown; diskFormat?: unknown };
    if (!v || v.os !== 'darwin' || v.arch !== 'arm64' || (v.diskFormat !== undefined && v.diskFormat !== 'raw') ||
        typeof v.macAddress !== 'string' || !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(v.macAddress) ||
        typeof v.ecid !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(v.ecid)) throw new Error('Known Tart macOS configuration required');
    const identifier = Buffer.from(v.ecid, 'base64');
    if (!identifier.length || identifier.length > 8192 || identifier.toString('base64') !== v.ecid) throw new Error('Canonical native VZ machine identity required');
    return { sha256: file.sha256, mac: v.macAddress.toLowerCase(), vz: createHash('sha256').update(identifier).digest('hex') };
  }
  protected async importantUsageCapacity(destination: string, live: () => Promise<void>): Promise<number> {
    await live(); await this.directory(this.root); await this.directory(destination);
    const helper = path.join(this.materialBundle, 'Contents/Resources/customer-restore-image');
    const admitted = await this.file(helper, 1048576, false);
    const stable = async () => {
      await live();
      if ((await this.file(helper, 1048576, false)).sha256 !== admitted.sha256)
        throw new Error('Native storage capacity helper changed');
    };
    await this.command('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R',
      '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"', helper],
      this.root, stable, 15000);
    const dataPath = '/System/Volumes/Data';
    const destinations = [this.root, destination, dataPath];
    // Startup Data's native inode can exceed Number.MAX_SAFE_INTEGER on APFS.
    // Keep directory identity exact rather than rounding it or rejecting this Mac.
    const initial = await Promise.all(destinations.map(directory => fs.promises.stat(directory, { bigint: true })));
    if (!initial.every(item => item.isDirectory()) ||
        initial.some(item => item.dev !== initial[2].dev)) throw new Error('Mini computer setup requires storage on this Mac’s startup Data volume');
    const volume = async (mount: '/' | '/System/Volumes/Data') => {
      const plist = await this.command('/usr/sbin/diskutil', ['info', '-plist', mount], this.root, stable, 15000);
      const json = await this.command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], this.root, stable, 15000, Buffer.from(plist));
      let value: { [key: string]: unknown };
      try { value = JSON.parse(json); } catch { throw new Error('Native startup volume metadata unavailable'); }
      if (!value || typeof value !== 'object' || Array.isArray(value) || value.MountPoint !== mount ||
          value.FilesystemType !== 'apfs' || value.Internal !== true || value.Bootable !== true ||
          (mount === dataPath && value.Writable !== true) ||
          typeof value.APFSVolumeGroupID !== 'string' || !/^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/.test(value.APFSVolumeGroupID) ||
          typeof value.APFSContainerReference !== 'string' || !/^disk[0-9]+$/.test(value.APFSContainerReference))
        throw new Error('Native startup volume metadata unavailable');
      return { group: value.APFSVolumeGroupID, container: value.APFSContainerReference };
    };
    const boot = await volume('/'); const data = await volume(dataPath);
    if (boot.group !== data.group || boot.container !== data.container)
      throw new Error('Mini computer storage does not match this Mac’s startup volume');
    // Query the admitted destination itself so a Data-volume quota cannot be
    // confused with capacity available to another APFS volume in the group.
    const raw = await this.command(helper, ['--important-capacity', destination], this.root, stable, 15000, undefined, undefined,
      { maxBytes: 32, trim: false });
    if (!/^(?:0|[1-9][0-9]{0,15})\n$/.test(raw)) throw new Error('Native storage capacity response unavailable');
    const available = Number(raw.slice(0, -1));
    if (!Number.isSafeInteger(available) || available < 0) throw new Error('Native storage capacity response unavailable');
    const current = await Promise.all(destinations.map(directory => fs.promises.stat(directory, { bigint: true })));
    if (current.some((item, index) => item.dev !== initial[index].dev || item.ino !== initial[index].ino))
      throw new Error('Native mini computer storage volume changed');
    await stable();
    return available;
  }
  /** Native-only action with no renderer-supplied path, digest or qualification claim. */
  async chooseDownloadedArchive(parent?: BrowserWindow): Promise<{ selected: boolean }> {
    if (this.busy || this.choosingArchive || this.revoked || this.signal.aborted || await this.deps.storage.get(namespace, 'current'))
      throw new Error('Choose the setup image before starting mini computer setup');
    this.choosingArchive = true;
    try {
      const owner = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
      const admitted = await this.catalog();
      if (!isSharedAdmin(admitted.catalog)) throw unavailable();
      const live = async () => { await this.scope(owner); if ((await this.catalog()).sha256 !== admitted.sha256) throw unavailable(); };
      const file = await CustomerMacFactoryLocalArchive.choose(parent, admitted.catalog.archive, owner.uid,
        AbortSignal.any([this.signal, AbortSignal.timeout(3600000)]), live);
      if (file) { const previous = this.downloadedArchive; this.downloadedArchive = { file, owner, catalogSha256: admitted.sha256 }; await previous?.file.close(); }
      return { selected: this.downloadedArchive !== undefined };
    } finally { this.choosingArchive = false; }
  }
  protected async download(catalog: CustomerMacFactoryMaterial, file: string, live: () => Promise<void>, vmId: string) {
    const archive = catalog.archive as CustomerMacFactoryMaterial['archive'] & { url?: string };
    if (typeof archive.url !== 'string') throw new Error('Normal customer setup requires a qualified publisher archive');
    const available = await this.importantUsageCapacity(path.dirname(file), live);
    if (available < catalog.archive.bytes + catalog.image.diskBytes + 16 * 1024 ** 3)
      throw new Error('Free more space before setting up your mini computer');
    await live(); const signal = AbortSignal.any([this.signal, AbortSignal.timeout(3600000)]);
    const local = this.downloadedArchive;
    if (local) {
      this.downloadedArchive = undefined;
      try {
        if (!this.operationOwner || !sameLocalOsSession(local.owner, this.operationOwner) ||
            (await this.catalog()).sha256 !== local.catalogSha256) throw new Error('Choose the setup image again for this app session');
        await local.file.copyTo(file, signal, live, bytes => this.deps.progress({ vmId, phase: 'Copying your downloaded mini computer', downloadedBytes: bytes }));
        return;
      } finally { await local.file.close(); }
    }
    const response = await fetch(archive.url, { redirect: 'error', credentials: 'omit', signal });
    if (!response.ok || !response.body || (response.headers.get('content-encoding') ?? 'identity') !== 'identity' ||
        (response.headers.has('content-length') && response.headers.get('content-length') !== String(catalog.archive.bytes))) {
      await response.body?.cancel(); throw new Error('Verified mini computer download unavailable');
    }
    let bytes = 0; let reported = 0; const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(response.body as never), new Transform({ transform: (chunk, _encoding, callback) => {
      bytes += chunk.length; if (bytes > catalog.archive.bytes) { callback(new Error('Mini computer image exceeds pinned size')); return; }
      hash.update(chunk); if (bytes - reported >= 4 * 1024 ** 2) { reported = bytes; this.deps.progress({ vmId, phase: 'Downloading your mini computer', downloadedBytes: bytes }); }
      callback(null, chunk);
    } }), fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
    if (bytes !== catalog.archive.bytes || hash.digest('hex') !== catalog.archive.sha256) throw new Error('Mini computer image verification failed');
    await live();
  }
  async create(): Promise<{ vmId: string; restoreId: string }> {
    if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Mini computer setup requires an Apple Silicon Mac');
    if (this.revoked || this.signal.aborted) throw new Error('Mini computer setup is closed or revoked');
    if (this.busy || this.choosingArchive || await this.deps.storage.get(namespace, 'current')) throw new Error('Finish the existing mini computer setup first');
    this.busy = true; let record: Record | undefined;
    try {
      const owner = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
      this.operationOwner = owner;
      const admitted = await this.catalog(); // Missing factory rejects before any VM or credential creation.
      if (!isSharedAdmin(admitted.catalog)) throw unavailable(); // v2 remains recovery-only; never create another legacy account.
      const lifetimeHelper = await this.verifyLifetimePayload(admitted.catalog);
      if (this.signal.aborted) throw new Error('Mini computer setup cancelled');
      await this.directory(this.root, true);
      let nativeTart: { file: string; sha256: string } | undefined;
      const live = async () => {
        await this.scope(owner);
        if ((await this.catalog()).sha256 !== admitted.sha256) throw new Error('Factory release changed');
        if ((await this.file(lifetimeHelper, 1048576, false)).sha256 !== admitted.catalog.lifetimeHelper!.sha256)
          throw new Error('Original native lifetime owner changed');
        if (nativeTart && (await this.file(nativeTart.file, undefined, false)).sha256 !== nativeTart.sha256)
          throw new Error('Admitted Tart runtime changed');
      };
      const vmId = 'aglit-' + randomUUID(); const restoreId = randomUUID();
      const tart = await this.deps.tartExecutable(vmId, live, this.signal);
      nativeTart = { file: tart, sha256: (await this.file(tart, undefined, false)).sha256 };
      const directory = path.join(this.root, restoreId); await this.directory(directory, true);
      const tartHome = path.join(directory, 'tart'); await this.directory(tartHome, true);
      record = { kind: 'customer-mac-factory-clone-v1', owner, vmId, restoreId, state: 'preparing', catalogSha256: admitted.sha256,
        archiveSha256: admitted.catalog.archive.sha256, runtimeReady: false, modelAccountsCopied: false, firstGuiLoginVerified: false };
      await live(); await this.deps.storage.put(namespace, 'current', record); this.ownedRecord = record; await live();
      // Exclusive durable claim survives interruption; no automatic adoption, deletion or retry.
      await fs.promises.writeFile(path.join(directory, 'operation.json'), JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      const archive = path.join(directory, 'factory.tvm'); await this.download(admitted.catalog, archive, live, vmId);
      const factoryName = 'factory-' + admitted.catalog.manifest.factoryId;
      await this.command(tart, ['import', archive, factoryName], tartHome, live, 900000);
      const factoryDir = path.join(tartHome, 'vms', factoryName);
      // Tart creates mode755 below our mode700 home; narrow only these new owned directories.
      for (const d of [path.join(tartHome, 'vms'), factoryDir]) {
        const s = await fs.promises.lstat(d); if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== owner.uid) throw new Error('Fresh imported factory custody required');
        await fs.promises.chmod(d, 0o700);
      }
      const entries = (await fs.promises.readdir(factoryDir)).sort();
      if (entries.join(',') !== 'config.json,disk.img,nvram.bin') throw new Error('A pristine stopped factory without snapshots is required');
      for (const f of entries) { const s = await fs.promises.lstat(path.join(factoryDir, f)); if (!s.isFile() || s.isSymbolicLink() || s.uid !== owner.uid || s.nlink !== 1) throw new Error('Fresh factory files required'); await fs.promises.chmod(path.join(factoryDir, f), 0o600); }
      const factory = await this.config(factoryDir); const catalog = admitted.catalog;
      const disk = await this.file(path.join(factoryDir, 'disk.img')); const nvram = await this.file(path.join(factoryDir, 'nvram.bin'));
      if (factory.sha256 !== catalog.manifest.factoryConfigurationSha256 || factory.vz !== catalog.manifest.factoryVZIdentifierSha256 ||
          factory.mac !== catalog.manifest.factoryMac || disk.sha256 !== catalog.image.diskSha256 || disk.size !== catalog.image.diskBytes || nvram.sha256 !== catalog.image.nvramSha256)
        throw new Error('Imported factory differs from signed release provenance');
      await this.command(tart, ['clone', factoryName, vmId], tartHome, live, 900000);
      const cloneDir = path.join(tartHome, 'vms', vmId);
      const cloneStat = await fs.promises.lstat(cloneDir); if (!cloneStat.isDirectory() || cloneStat.isSymbolicLink() || cloneStat.uid !== owner.uid) throw new Error('Fresh clone custody required');
      await fs.promises.chmod(cloneDir, 0o700);
      await this.command(tart, ['set', vmId, '--random-mac', '--random-serial'], tartHome, live);
      const clone = await this.config(cloneDir);
      const first = parseInt(clone.mac.slice(0, 2), 16);
      if ((first & 3) !== 2 || clone.mac === factory.mac || clone.vz === factory.vz || clone.sha256 === factory.sha256 ||
          (await this.config(factoryDir)).sha256 !== factory.sha256) throw new Error('Independent fresh MAC and VZ machine identity required');
      const clientIdentity = path.join(directory, 'identity');
      await this.command('/usr/bin/ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', '', '-f', clientIdentity], tartHome, live);
      await this.file(clientIdentity);
      const clientKey = await this.command('/usr/bin/ssh-keygen', ['-y', '-f', clientIdentity], tartHome, live);
      if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(clientKey)) throw new Error('Fresh native client identity required');
      const launch = async () => {
        await live();
        if (this.signal.aborted || this.revoked) throw new Error('Original mini computer launch cancelled');
        if (this.child) throw new Error('The previous owned mini computer process must close before a cold start');
        const lifetime = await CustomerTartLifetime.start({ helper: lifetimeHelper, tartExecutable: tart,
          cloneDirectory: cloneDir, configurationSha256: clone.sha256, vmId,catalogSha256:admitted.sha256, signal: this.signal, assertLive: live,
          onOwnedChild: child => { this.trackOwnedChild(child); } });
        const ownedChild = lifetime.child;
        this.lifetimes.set(ownedChild, lifetime);
        this.child = ownedChild;
        if (this.transition?.phase === 'starting') this.transition.newChild = ownedChild;
        const capture = createPrivateTartVncCapture(ownedChild, async () => {
          await live();
          if (this.child !== ownedChild || ownedChild.exitCode !== null || ownedChild.signalCode !== null ||
              (await this.config(cloneDir)).sha256 !== clone.sha256) throw new Error('Original private display process changed');
        }, this.signal, () => ({ tartPid: lifetime.tartPid, guardianPid: lifetime.guardianPid }));
        this.display = { child: ownedChild, capture };
        // This is the sole stdout receiver. Never attach a logger/renderer/progress sink.
        lifetime.privateVnc.on('data', (bytes: Buffer) => capture.accept(bytes));
        lifetime.privateVnc.once('error', () => { capture.dispose(); void this.revokePending(); });
        ownedChild.once('close', (code, signal) => {
          const transition = this.transition;
          if (transition?.phase === 'waiting' && transition.oldChild === ownedChild && this.child === ownedChild && code === 0 && signal === null) transition.closed = true;
          else if (this.child === ownedChild && this.pending) void this.revokePending();
        });
        await lifetime.assertLive();
        return ownedChild;
      };
      await launch();
      const ownedProcess = async (deadline?: number) => {
        await live(); await this.directory(cloneDir);
        if (deadline !== undefined && performance.now() >= deadline) throw new Error('Mini computer channel deadline expired');
        if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null || (await this.config(cloneDir)).sha256 !== clone.sha256)
          throw new Error('Original owned VM process changed');
        const lifetime = this.lifetimes.get(this.child); if (!lifetime) throw new Error('Original native mini computer lifetime owner required');
        await lifetime.assertLive(); const pid = lifetime.tartPid;
        if (!pid || await this.command('/usr/sbin/lsof', ['-t', '-a', '-p', String(pid), '--', path.join(cloneDir, 'config.json')], tartHome, live, 30000, undefined, deadline) !== String(pid))
          throw new Error('Original native Tart process must hold this clone configuration');
      };
      const channel = async (deadline?: number) => {
        await ownedProcess(deadline);
        const socket = await fs.promises.lstat(path.join(cloneDir, 'control.sock'));
        if (!socket.isSocket() || socket.uid !== owner.uid || socket.isSymbolicLink()) throw new Error('Private owned Tart channel required');
      };
      // Wait only for the exact owned public socket. Do not replay enrollment on uncertain results.
      const bootDeadline = performance.now() + 180000;
      for (;;) {
        if (performance.now() >= bootDeadline) throw new Error('Mini computer boot deadline expired');
        try { await channel(bootDeadline); break; }
        catch (e) {
          if (this.signal.aborted || performance.now() >= bootDeadline || !this.child || this.child.exitCode !== null) throw e;
          await new Promise(resolve => setTimeout(resolve, Math.min(250, bootDeadline - performance.now())));
        }
      }
      const base: FactoryRequestBinding = { factoryId: catalog.manifest.factoryId, ownerVmId: vmId.slice(6), requestNonce: randomBytes(32).toString('hex'),
        workerSourceCommit: catalog.manifest.workerSourceCommit, expectedMac: clone.mac, cloneVZIdentifierSha256: clone.vz, cloneConfigurationSha256: clone.sha256 };
      const rpc = async (action: 'identify' | 'enroll' | 'status', request: FactoryRequestBinding, extras: object = {}, deadline?: number) => {
        const input = Buffer.from(JSON.stringify({ kind: 'aglit-customer-mac-pristine-enrollment-v3', credentialPolicy: 'shared-admin-v1', setupMode: 'pristine-first-boot', action, ...request, ...extras }) + '\n');
        const actualDeadline = deadline ?? performance.now() + 180000;
        try {
          await channel(actualDeadline);
          if (!this.child) throw new Error('Original owned mini computer process unavailable');
          const lifetime = this.lifetimes.get(this.child); if (!lifetime) throw new Error('Original native Tart child required');
          return await runCustomerTartBootstrap({ helper: path.join(this.materialBundle, 'Contents/Resources/customer-tart-channel'),
            cloneDirectory: cloneDir, vmChild: this.child, tartPid: lifetime.tartPid, input, signal: this.signal, deadline: actualDeadline,
            onOwnedChild: child => { this.trackOwnedChild(child); },
            assertLive: () => channel(actualDeadline) });
        }
        finally { input.fill(0); }
      };
      let identity: ReturnType<typeof parseCustomerMacFactoryProof> | undefined;
      // Only the public, effect-free identify challenge may be repeated while cold boot finishes.
      // Enrollment containing the fresh password is sent exactly once below.
      while (!identity) {
        if (performance.now() >= bootDeadline) throw new Error('Mini computer identity deadline expired');
        await channel(bootDeadline);
        try { identity = parseCustomerMacFactoryProof(await rpc('identify', base, {}, bootDeadline), 'identify', catalog, base); }
        catch (error) {
          if (this.signal.aborted || performance.now() >= bootDeadline) throw error;
          await channel(bootDeadline); await new Promise(resolve => setTimeout(resolve, Math.min(1000, bootDeadline - performance.now())));
        }
      }
      const enrollment = { ...base, requestNonce: randomBytes(32).toString('hex'), expectedSerial: identity.actualSerial as string };
      this.credential = Buffer.from('admin', 'ascii');
      const desktopContext: CustomerMacDesktopContext = { owner, catalog, binding: {
        kind: 'aglit-customer-mac-desktop-binding-v1', credentialPolicy: 'shared-admin-v1', owner: desktopStableOwner(owner), vmId, restoreId,
        catalogSha256: admitted.sha256, factoryId: catalog.manifest.factoryId, workerSourceCommit: catalog.manifest.workerSourceCommit,
        cloneConfigurationSha256: clone.sha256, cloneVZIdentifierSha256: clone.vz, actualMac: clone.mac,
        actualSerial: enrollment.expectedSerial, sshClientPublicKey: clientKey, enrollmentNonce: enrollment.requestNonce,
      } };
      // Seal the one fresh credential durably before exposing it to the guest.
      // An uncertain result preserves this reservation; it never permits re-enrollment.
      await this.desktopCredentials.reserve(desktopContext, this.credential, () => channel());
      const rawProof = await rpc('enroll', enrollment, { guestPassword: this.credential.toString('utf8'), sshPublicKey: clientKey });
      const proof = parseCustomerMacFactoryProof(rawProof, 'enroll', catalog, enrollment, clientKey);
      const enrolled = await this.desktopCredentials.bindEnrollment(desktopContext, rawProof, () => channel());
      this.desktop = { context: desktopContext, enrolled };
      this.credential?.fill(0); this.credential = undefined;
      const hostKey = proof.sshHostPublicKey as string; const key = hostKey.split(' ')[1];
      const blob = Buffer.from(key, 'base64');
      if (blob.length !== 51 || blob.toString('base64') !== key || blob.readUInt32BE(0) !== 11 ||
          blob.subarray(4, 15).toString('ascii') !== 'ssh-ed25519' || blob.readUInt32BE(15) !== 32)
        throw new Error('Canonical native ED25519 host key required');
      const fingerprint = 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
      if (fingerprint !== proof.sshHostFingerprint) throw new Error('Native SSH host key proof differs');
      const enrollmentRaw = canonicalDesktopJson(proof); const enrollmentSha256 = createHash('sha256').update(enrollmentRaw).digest('hex');
      await channel(); await fs.promises.writeFile(path.join(directory, 'known_hosts'), `aglit-guest-${vmId} ${hostKey}\n`, { flag: 'wx', mode: 0o600 });
      await fs.promises.writeFile(path.join(directory, 'enrollment.json'), enrollmentRaw, { flag: 'wx', mode: 0o600 });
      await channel(); record = { ...record, state: 'account-enrolled' }; await this.deps.storage.put(namespace, 'current', record); this.ownedRecord = record;
      const identitySha = (await this.file(clientIdentity)).sha256;
      const knownHosts = path.join(directory, 'known_hosts'); const knownHostsSha = (await this.file(knownHosts)).sha256;
      const pending = { record, publication: undefined as { original: Record; next: Record; deadline: number } | undefined, assertLive: async () => {
        await live(); await this.directory(cloneDir);
        if (this.pending !== pending || (await this.config(cloneDir)).sha256 !== clone.sha256 ||
            (await this.file(clientIdentity)).sha256 !== identitySha || (await this.file(knownHosts)).sha256 !== knownHostsSha)
          throw new Error('Original desktop transport files changed');
        const transition = this.transition;
        if (!transition) await channel();
        else {
          if (performance.now() >= transition.deadline) throw new Error('Original cold-start deadline expired');
          if (transition.phase === 'requesting') {
            if (this.child !== transition.oldChild) throw new Error('Original shutdown process changed');
            await channel();
          } else if (transition.phase === 'waiting') {
            if (this.child !== transition.oldChild || transition.newChild) throw new Error('Unexpected process during original shutdown');
            // After acknowledged shutdown, socket closure is expected. No new
            // private operation is allowed; the original live child must still
            // hold this exact clone until its own close event is observed.
            if (!transition.closed && transition.oldChild.exitCode === null && transition.oldChild.signalCode === null) await ownedProcess(transition.deadline);
          } else {
            if (!transition.closed || this.child !== transition.newChild ||
                (transition.newChild && (transition.newChild.exitCode !== null || transition.newChild.signalCode !== null)))
              throw new Error('Unexpected process during same-clone cold start');
            // Owner/config/key/record monitoring remains live while the expected
            // new child starts; its private channel is mandatory before any RPC.
          }
        }
        const expected = pending.record; const beforePublication = pending.publication;
        const current = await this.deps.storage.get<unknown>(namespace, 'current');
        const publication = beforePublication ?? pending.publication;
        if (this.pending !== pending || (publication && performance.now() >= publication.deadline) ||
            (JSON.stringify(current) !== JSON.stringify(expected) && JSON.stringify(current) !== JSON.stringify(pending.record) &&
             !(publication && [publication.original, publication.next].some(value => JSON.stringify(current) === JSON.stringify(value)))))
          throw new Error('Original pending factory enrollment changed');
      } };
      this.pending = pending;
      await this.pending.assertLive();
      const ssh = new CustomerMacFactoryDesktopSsh({ credentialPolicy: catalog.credentialPolicy, vmId, restoreId, tart, tartHome, identity: clientIdentity, knownHosts,
        observerSha256: catalog.desktopPayload.observerSha256, observerBytes: catalog.desktopPayload.observerBytes,
        assertOriginal: () => pending.assertLive(),
        observerBytesVerified: async () => {
          await pending.assertLive(); await this.verifyDesktopPayload(catalog);
          const resource = await this.file(path.join(this.materialBundle, 'Contents/Resources/customer-guest-desktop-observer'), 1048576, false);
          if (resource.sha256 !== catalog.desktopPayload.observerSha256 || resource.size !== catalog.desktopPayload.observerBytes) throw new Error('Signed observer changed');
          return resource.bytes!;
        },
        command: (executable, args, timeout, input, deadline) => this.command(executable, args, tartHome, () => pending.assertLive(), timeout, input, deadline),
      });
      const assertContext = async (context: CustomerMacDesktopContext) => {
        if (!this.desktop || context !== this.desktop.context || context !== desktopContext) throw new Error('Original native desktop context required');
        await pending.assertLive();
      };
      const assertOriginal = async (context: CustomerMacDesktopContext, currentEnrollment: CustomerMacDesktopEnrollment) => {
        await assertContext(context);
        if (!this.desktop || canonicalDesktopJson(currentEnrollment) !== canonicalDesktopJson(this.desktop.enrolled)) throw new Error('Original native desktop enrollment required');
      };
      let checkpointSha256: string | undefined; let coldBootUuid: string | undefined;
      this.firstDesktop = new CustomerMacFirstDesktop({ credentialStore: this.desktopCredentials, signal: this.signal,
        assertContext, assertOriginal,
        status: async (context, requestNonce, deadline) => { await assertContext(context); return rpc('status', { ...enrollment, requestNonce }, {}, deadline); },
        verifyDesktopPayload: async () => {
          await pending.assertLive(); await this.verifyDesktopPayload(catalog);
          if (!this.desktopDeadline) throw new Error('Native desktop continuation deadline required');
          await this.desktopCredentials.withCredential(desktopContext, enrolled, () => pending.assertLive(),
            password => ssh.installObserver(password, this.desktopDeadline!));
        },
        nativeVncHelper: async () => { await pending.assertLive(); await this.verifyDesktopPayload(catalog); return path.join(this.materialBundle, 'Contents/Resources/customer-mac-vnc-client'); },
        takeDisplayEndpoint: async deadline => {
          await pending.assertLive(); const display = this.display;
          if (!display || display.child !== this.child) throw new Error('Original private display required');
          return display.capture.take(Math.max(1, Math.min(180000, Math.floor(deadline - performance.now()))));
        },
        observeGuest: async (context, currentEnrollment, query, password, deadline) => { await assertOriginal(context, currentEnrollment); return ssh.observe(query, password, deadline); },
        coldRestartOriginal: async (context, currentEnrollment, deadline): Promise<PrivateTartVncEndpoint> => {
          await assertOriginal(context, currentEnrollment);
          const oldChild = this.child; if (!oldChild || this.transition) throw new Error('Original cold-start capability required');
          const transition = { oldChild, phase: 'requesting' as 'requesting' | 'waiting' | 'starting', deadline, closed: false, newChild: undefined as ChildProcess | undefined };
          this.transition = transition;
          try {
            // A zero exit from this fixed authenticated shutdown is required before
            // old-child loss is admitted as an expected process transition.
            await this.desktopCredentials.withCredential(desktopContext, enrolled, () => pending.assertLive(), password => ssh.shutdown(password, deadline));
            await pending.assertLive(); transition.phase = 'waiting';
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([new Promise<void>(resolve => {
                if (transition.closed) resolve(); else oldChild.once('close', () => resolve());
              }), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Original graceful shutdown did not settle')), Math.max(1, Math.min(75000, deadline - performance.now()))); })]);
            } finally { clearTimeout(timer); }
            if (!transition.closed || this.child !== oldChild || this.transition !== transition) throw new Error('Original shutdown custody changed');
            await pending.assertLive(); transition.phase = 'starting'; this.display?.capture.dispose(); this.display = undefined; this.child = undefined;
            this.lifetimes.delete(oldChild);
            const leaves = await fs.promises.readdir(cloneDir);
            if (leaves.some(leaf => !['config.json', 'disk.img', 'nvram.bin', 'control.sock'].includes(leaf))) throw new Error('A cold start without saved state is required');
            await launch();
            for (;;) {
              if (performance.now() >= deadline || this.signal.aborted) throw new Error('Original cold-start deadline expired');
              try { await channel(deadline); break; }
              catch (error) { const child = this.currentChild(); if (!child || child.exitCode !== null || this.revoked) throw error; await new Promise(resolve => setTimeout(resolve, Math.min(250, deadline - performance.now()))); }
            }
            const currentChild = this.currentChild();
            if (currentChild !== transition.newChild || this.transition !== transition) throw new Error('Same-clone cold-start process changed');
            this.transition = undefined; await pending.assertLive();
            const currentDisplay = this.currentDisplay();
            if (!currentDisplay || currentDisplay.child !== currentChild) throw new Error('Fresh private display required');
            return currentDisplay.capture.take(Math.max(1, Math.min(180000, Math.floor(deadline - performance.now()))));
          } catch (error) { await this.revokePending(); throw error; }
          finally { if (this.transition === transition) this.transition = undefined; }
        },
        checkpoint: async value => {
          await pending.assertLive();
          if (canonicalDesktopJson(value.binding) !== canonicalDesktopJson(desktopContext.binding) || canonicalDesktopJson(value.enrolled) !== canonicalDesktopJson(enrolled)) throw new Error('Original observed desktop binding required');
          const checkpoint = await fs.promises.open(path.join(directory, 'first-desktop.json'), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
          const raw = canonicalDesktopJson(value); const expectedSha256 = createHash('sha256').update(raw).digest('hex');
          try { await checkpoint.writeFile(raw); await checkpoint.sync(); }
          finally { await checkpoint.close(); }
          const parent = await fs.promises.open(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          try { await parent.sync(); } finally { await parent.close(); }
          await pending.assertLive();
          const next: Record = { ...pending.record, state: 'desktop-verified', firstGuiLoginVerified: true };
          // Only the two exact native records may straddle this bounded atomic
          // storage publication. Owner/config/key/process checks continue above.
          if (pending.publication) throw new Error('Original desktop publication already active');
          pending.publication = { original: pending.record, next, deadline: performance.now() + 30000 };
          try {
            await pending.assertLive(); await this.deps.storage.put(namespace, 'current', next);
            pending.record = next; this.ownedRecord = next; await pending.assertLive();
          } finally { pending.publication = undefined; }
          if ((await this.file(path.join(directory, 'first-desktop.json'), 65536)).sha256 !== expectedSha256) throw new Error('Original observed desktop checkpoint changed');
          checkpointSha256 = expectedSha256; coldBootUuid = value.coldBoot.bootSessionUuid;
        },
        progress: phase => this.deps.progress({ vmId, phase }),
      });
      this.deps.progress({ vmId, phase: 'Waiting for the mini computer’s first desktop sign-in' });
      await this.finishDesktop(); record = pending.record;
      if (!checkpointSha256 || !coldBootUuid || record.state !== 'desktop-verified') throw new Error('Original observed desktop proof required');
      if ((await this.file(path.join(directory, 'enrollment.json'), 65536)).sha256 !== enrollmentSha256) throw new Error('Original accepted enrollment proof changed');
      const provenance = validateCustomerMacFactoryRuntimeProvenance({ kind: 'aglit-customer-mac-factory-runtime-provenance-v1',
        vmId, cloneId: restoreId, factoryId: catalog.manifest.factoryId, workerSourceCommit: catalog.factorySourceCommit,
        catalogSha256: admitted.sha256, archiveSha256: catalog.archive.sha256,
        enrollmentSha256, checkpointSha256,
        cloneConfigurationSha256: clone.sha256, cloneVZIdentifierSha256: clone.vz, knownHostsSha256: knownHostsSha,
        guestGeneratedUid: enrolled.guestGeneratedUid });
      const runtime: NativeCustomerMacFactoryRuntime = Object.freeze({ vmId, restoreId, owner,
        options: Object.freeze({ vmId, sshUser: customerMacGuestUser(desktopContext.binding), sshIdentityFile: clientIdentity, sshKnownHostsFile: knownHosts, guestApiPort: 49117 }),
        provenance, signal: this.signal,
        assertLive: async () => {
          if (this.verifiedRuntime !== runtime || !this.desktop || this.desktop.context !== desktopContext || pending.record.state !== 'desktop-verified') throw new Error('Original factory runtime capability revoked');
          await pending.assertLive();
          for (const [leaf, digest] of [['enrollment.json', provenance.enrollmentSha256], ['first-desktop.json', provenance.checkpointSha256]] as const)
            if ((await this.file(path.join(directory, leaf), 65536)).sha256 !== digest) throw new Error('Original factory runtime provenance changed');
        },
        privateAddress: async (signal?:AbortSignal) => { if (signal?.aborted) throw new Error('Original factory address cancelled'); await runtime.assertLive();
          const ip = await ssh.privateAddress(performance.now() + 15000); await runtime.assertLive(); if (signal?.aborted) throw new Error('Original factory address cancelled'); return ip; },
        stopOriginal: async () => { if (!await this.revokePending()) throw new Error('Original factory VM shutdown did not settle'); },
      });
      this.verifiedRuntime = runtime;this.currentBootSession=coldBootUuid;
      this.verifyRuntimeDesktop = async () => {
        await runtime.assertLive(); const deadline = performance.now() + 30000; const requestNonce = randomBytes(32).toString('hex');
        const status = parseCustomerMacFactoryProof(await rpc('status', { ...enrollment, requestNonce }, {}, deadline), 'status', catalog, { ...enrollment, requestNonce });
        if (status.enrollmentNonce !== enrollment.requestNonce || status.guestGeneratedUid !== enrolled.guestGeneratedUid ||
            status.sshHostPublicKey !== enrolled.sshHostPublicKey || status.sshHostFingerprint !== enrolled.sshHostFingerprint || status.sshClientPublicKey !== clientKey)
          throw new Error('Original factory enrollment status changed');
        const query: CustomerMacDesktopQuery = { kind: 'aglit-customer-mac-desktop-query-v3', credentialPolicy: 'shared-admin-v1', workerSourceCommit: catalog.factorySourceCommit, requestNonce: randomBytes(32).toString('hex'),
          bindingSha256: desktopPublicDigest(desktopContext.binding), vmId, enrollmentNonce: enrollment.requestNonce,
          guestGeneratedUid: enrolled.guestGeneratedUid, actualMac: clone.mac, actualSerial: enrollment.expectedSerial,
          sshHostFingerprint: enrolled.sshHostFingerprint };
        const raw = await this.desktopCredentials.withCredential(desktopContext, enrolled, () => runtime.assertLive(), password => ssh.observe(query, password, deadline));
        const value = parseFactoryJson(raw); checkCustomerMacDesktopContract(value, 'observation'); const observed = value as CustomerMacDesktopObservation;
        if (Object.keys(query).some(key => key !== 'kind' && observed[key as keyof CustomerMacDesktopObservation] !== query[key as keyof CustomerMacDesktopQuery]) ||
            observed.bootSessionUuid !== coldBootUuid || observed.consoleUser !== customerMacGuestUser(desktopContext.binding) || observed.consoleUid !== 501 ||
            !observed.aquaSession || !observed.dockRunning || !observed.finderRunning || observed.secureToken !== 'enabled' || observed.volumeOwner !== 'yes' ||
            !observed.sipEnabled || !observed.authenticatedRootEnabled || !observed.gatekeeperEnabled) throw new Error('Original factory desktop or ownership changed');
        await runtime.assertLive();
      };
      this.resourceReader = () => this.readRuntimeResources(runtime, cloneDir, clone.sha256);
      await runtime.assertLive();
      return { vmId, restoreId };
    } catch (error) {
      this.credential?.fill(0); this.credential = undefined;
      this.desktop = undefined;
      let cleanupError: unknown;
      if (this.pending && !await this.revokePending()) cleanupError = new Error('Original native desktop shutdown did not settle');
      try { await this.stopOwnedProcess(); } catch (e) { cleanupError = e; }
      if (record) {
        try { await this.markOriginalInterrupted(record); } catch (e) { cleanupError ??= e; }
      }
      if (cleanupError) throw new AggregateError([error, cleanupError], 'Factory setup interrupted; original clone preserved and native shutdown needs attention');
      throw error;
    } finally { this.busy = false; this.operationOwner = undefined; }
  }
  /** Reserved native GUI handoff: no plaintext file, IPC, argv, environment or log.
   * The sealed native reservation survives app loss; adoption still requires separate proof. */
  async withGuiCredential(consume: (credential: Readonly<Buffer>) => Promise<void>): Promise<void> {
    const record = this.parseRecord(await this.deps.storage.get(namespace, 'current'));
    await this.scope(record.owner);
    if (!['account-enrolled', 'desktop-verified'].includes(record.state) || !this.desktop || !this.pending)
      throw new Error('Original pending native GUI credential unavailable');
    const desktop = this.desktop; const pending = this.pending;
    const live = async () => {
      if (this.desktop !== desktop || this.pending !== pending) throw new Error('Original native GUI handoff revoked');
      await pending.assertLive();
    };
    await this.desktopCredentials.withCredential(desktop.context, desktop.enrolled, live, consume);
    await this.scope(record.owner);
  }
  /** Native original-operation capability; a persisted ID cannot target another process. */
  async cancelOwnedSetup(): Promise<boolean> {
    const record = this.ownedRecord;
    const originalOwner = record?.owner ?? this.operationOwner;
    if (!originalOwner) return false;
    const owner = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
    if (!sameLocalOsSession(owner, originalOwner)) throw new Error('Original native setup owner required for cancellation');
    this.cancellation.abort();
    const shutdownSettled = await this.revokePending();
    if (record&&!this.updateHeld&&!this.updateAttempted) await this.markOriginalInterrupted(record);
    if (!shutdownSettled) throw new Error('Original mini computer shutdown needs native cleanup; its setup is preserved');
    return true;
  }
  private async stopOwnedProcess() {
    const child = this.child;
    if (!child) return;
    const lifetime = this.lifetimes.get(child);
    if (!lifetime) throw new Error('Original native mini computer lifetime owner required; setup is preserved');
    await lifetime.stop();
    this.lifetimes.delete(child);
    if (this.child === child) this.child = undefined;
  }
  private async markOriginalInterrupted(record: Record) {
    // Never overwrite a replacement current record detected during owner/channel revocation.
    const current = await this.deps.storage.get<unknown>(namespace, 'current');
    if (JSON.stringify(current) === JSON.stringify(record))
      await this.deps.storage.put(namespace, 'current', { ...record, state: 'interrupted' });
  }
  private revokePending(): Promise<boolean> {
    if (this.revoking) return this.revoking;
    if(this.updateHeld||this.updateAttempted){return this.revoking=this.detachHostUpdate().then(()=>true,()=>false);}
    this.revoked = true; clearInterval(this.pendingPoll);
    const pending = this.pending; this.pending = undefined;
    const firstDesktop = this.firstDesktop;
    this.desktop = undefined;
    this.verifiedRuntime = undefined; this.verifyRuntimeDesktop = undefined; this.resourceReader = undefined;
    this.firstDesktop = undefined; this.transition = undefined;
    this.display?.capture.dispose(); this.display = undefined;
    this.credential?.fill(0); this.credential = undefined;
    this.revoking = (async () => {
      let cleanupFailed = false;
      const archive = this.downloadedArchive; this.downloadedArchive = undefined;
      try { await archive?.file.close(); } catch { cleanupFailed = true; }
      const stopped = await Promise.allSettled([this.stopOwnedProcess(), firstDesktop?.closeOwnedDisplays()]);
      if (stopped.some(result => result.status === 'rejected')) cleanupFailed = true;
      try { await this.settleOwnedChildren(); } catch { cleanupFailed = true; }
      if (pending) {
        try {
          // Cleanup may update only this exact in-memory owned receipt, never a replacement.
          if (!pending.recoveryClosed) await this.markOriginalInterrupted(pending.record);
          else await pending.recoveryClosed(!cleanupFailed);
        } catch { cleanupFailed = true; }
        try { this.deps.progress({ vmId: pending.record.vmId, phase: cleanupFailed ?
          'Mini computer access stopped; its original setup needs native cleanup' : 'Mini computer access stopped; its original setup is preserved' }); }
        catch { /* cleanup and credential revocation are independent of presentation callbacks */ }
      }
      return !cleanupFailed;
    })();
    this.cancellation.abort();
    return this.revoking;
  }
  dispose() { this.signal.removeEventListener('abort', this.onAbort); this.cancellation.abort(); void this.revokePending(); }
}
