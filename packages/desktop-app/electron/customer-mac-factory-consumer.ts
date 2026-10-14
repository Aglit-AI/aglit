import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, sameLocalOsSession, type CustomerLocalOsPrincipal } from './customer-local-os-owner';
import { parseCustomerMacFactoryCatalog, parseCustomerMacFactoryProof, parseFactoryJson,
  type CustomerMacFactoryCatalog, type FactoryRequestBinding } from './customer-mac-factory-contract';
import { runCustomerTartBootstrap } from './customer-tart-bootstrap-client';
import { CustomerMacDesktopCredentialStore, desktopStableOwner,
  type CustomerMacDesktopContext, type CustomerMacDesktopEnrollment } from './customer-mac-desktop-credential-store';
import type { MacProtectedStorage } from './local-account-key-store';

const namespace = 'customer-mac-factory-clones-v1';
const unavailable = () => new Error('Mini computer setup is unavailable in this app release. Install the latest Aglit app and retry.');
type State = 'preparing' | 'account-enrolled' | 'interrupted';
interface Record {
  kind: 'customer-mac-factory-clone-v1'; owner: Readonly<CustomerLocalOsPrincipal>; vmId: string;
  restoreId: string; state: State; catalogSha256: string; archiveSha256: string;
  runtimeReady: false; modelAccountsCopied: false; firstGuiLoginVerified: false;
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
  private credential?: Buffer;
  private readonly desktopCredentials: CustomerMacDesktopCredentialStore;
  private desktop?: { context: CustomerMacDesktopContext; enrolled: CustomerMacDesktopEnrollment };
  private ownedRecord?: Record;
  private operationOwner?: Readonly<CustomerLocalOsPrincipal>;
  private readonly cancellation = new AbortController();
  private readonly signal: AbortSignal;
  private busy = false;
  private readonly directories = new Map<string, { dev: number; ino: number }>();
  private pending?: { record: Record; assertLive(): Promise<void> };
  private readonly pendingPoll: ReturnType<typeof setInterval>;
  private pendingChecking = false;
  private revoked = false;
  private revoking?: Promise<boolean>;
  private transportPublisherSha256?: string;
  private readonly onAbort = () => { void this.revokePending(); };
  constructor(private readonly deps: CustomerMacFactoryConsumerDependencies) {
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
  private async catalog() {
    await this.deps.verifyPublisher();
    const file = path.join(this.deps.appBundle, 'Contents/Resources/customer-mac-factory.json');
    let data: Awaited<ReturnType<CustomerMacFactoryConsumer['file']>>;
    try { data = await this.file(file, 65536, false); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw unavailable(); throw e; }
    const catalog = parseCustomerMacFactoryCatalog(data.bytes!.toString('utf8'));
    const helper = path.join(this.deps.appBundle, 'Contents/Resources/customer-tart-channel');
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
    return { catalog, sha256: data.sha256 };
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
  private async command(executable: string, args: string[], tartHome: string, live: () => Promise<void>, timeout = 30000, input?: Buffer, deadline?: number): Promise<string> {
    await live();
    const budget = Math.floor(Math.min(timeout, deadline === undefined ? timeout : deadline - performance.now()));
    if (budget < 1) throw new Error('Native factory command deadline expired');
    return new Promise<string>((resolve, reject) => {
      const child = spawn(executable, args, { env: this.env(tartHome), stdio: ['pipe', 'pipe', 'ignore'] });
      const output: Buffer[] = []; let bytes = 0; let failed = false; let done = false;
      const abort = () => { failed = true; if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); };
      const timer = setTimeout(abort, budget);
      const killTimer = setTimeout(() => { if (!done && child.exitCode === null && child.signalCode === null) { failed = true; child.kill('SIGKILL'); } }, budget + 2000);
      this.signal.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > 65536) abort(); else output.push(chunk); });
      child.stdin.on('error', () => abort());
      child.once('spawn', () => {
        void live().then(() => {
          if (failed || this.revoked || this.signal.aborted || (deadline !== undefined && performance.now() >= deadline)) { abort(); child.stdin.end(); return; }
          child.stdin.end(input);
        }).catch(abort);
      });
      const finish = (code: number | null) => {
        if (done) return; done = true; clearTimeout(timer); clearTimeout(killTimer);
        this.signal.removeEventListener('abort', abort);
        const result = Buffer.concat(output); for (const b of output) b.fill(0);
        if (failed || code !== 0 || (deadline !== undefined && performance.now() >= deadline)) { result.fill(0); reject(new Error('Native factory command did not complete')); return; }
        void live().then(() => {
          if (deadline !== undefined && performance.now() >= deadline) { result.fill(0); reject(new Error('Native factory command deadline expired')); return; }
          const text = result.toString('utf8'); result.fill(0); resolve(text.trim());
        })
          .catch(e => { result.fill(0); reject(e); });
      };
      child.once('error', () => { failed = true; finish(null); }); child.once('close', finish);
    });
  }
  private parseRecord(value: unknown): Record {
    const v = value as Record;
    if (!v || typeof v !== 'object' || Array.isArray(v) ||
        Object.keys(v).sort().join(',') !== 'archiveSha256,catalogSha256,firstGuiLoginVerified,kind,modelAccountsCopied,owner,restoreId,runtimeReady,state,vmId' ||
        v.kind !== 'customer-mac-factory-clone-v1' || !/^aglit-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.vmId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.restoreId) ||
        !['preparing', 'account-enrolled', 'interrupted'].includes(v.state) ||
        !/^[0-9a-f]{64}$/.test(v.catalogSha256) || !/^[0-9a-f]{64}$/.test(v.archiveSha256) ||
        v.runtimeReady !== false || v.modelAccountsCopied !== false || v.firstGuiLoginVerified !== false) throw new Error('Original native factory clone record required');
    return { ...v, owner: parseCustomerLocalOsPrincipal(v.owner) };
  }
  async current() {
    const stored = await this.deps.storage.get<unknown>(namespace, 'current'); if (!stored) return undefined;
    const record = this.parseRecord(stored); const owner = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
    if (!sameLocalOsIdentity(owner, record.owner)) throw new Error('Factory clone belongs to another native owner');
    await this.directory(this.root);
    return { state: this.busy ? 'creating' as const : 'setup' as const, vmId: record.vmId, setupMethod: 'factory' as const,
      factoryCheckpoint: record.state, phase: record.state === 'account-enrolled' ? 'Waiting for the mini computer’s first desktop sign-in' :
        record.state === 'interrupted' ? 'Setup was interrupted; the original mini computer is preserved' : 'Preparing your mini computer',
      renewalRequired: !sameLocalOsSession(owner, record.owner) };
  }
  async openSetup(signal?: AbortSignal): Promise<{ vmId: string }> {
    const record = this.parseRecord(await this.deps.storage.get(namespace, 'current'));
    await this.scope(record.owner);
    if (signal?.aborted || record.state !== 'account-enrolled' || !this.child ||
        this.child.exitCode !== null || this.child.signalCode !== null)
      throw new Error('Original mini computer window is unavailable; its interrupted setup has been preserved');
    // The original `tart run` already opened the visible native VM window.
    return { vmId: record.vmId };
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
  private async download(catalog: CustomerMacFactoryCatalog, file: string, live: () => Promise<void>, vmId: string) {
    await live(); const signal = AbortSignal.any([this.signal, AbortSignal.timeout(3600000)]);
    const response = await fetch(catalog.archive.url, { redirect: 'error', credentials: 'omit', signal });
    if (!response.ok || !response.body || (response.headers.get('content-encoding') ?? 'identity') !== 'identity' ||
        (response.headers.has('content-length') && response.headers.get('content-length') !== String(catalog.archive.bytes))) {
      await response.body?.cancel(); throw new Error('Verified mini computer download unavailable');
    }
    const space = await fs.promises.statfs(this.root); const available = space.bavail * space.bsize;
    if (!Number.isSafeInteger(available) || available < catalog.archive.bytes + catalog.image.diskBytes + 16 * 1024 ** 3) {
      await response.body.cancel(); throw new Error('Free more space before setting up your mini computer');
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
    if (this.busy || await this.deps.storage.get(namespace, 'current')) throw new Error('Finish the existing mini computer setup first');
    this.busy = true; let record: Record | undefined;
    try {
      const owner = parseCustomerLocalOsPrincipal(await this.deps.localPrincipal());
      this.operationOwner = owner;
      const admitted = await this.catalog(); // Missing factory rejects before any VM or credential creation.
      if (this.signal.aborted) throw new Error('Mini computer setup cancelled');
      await this.directory(this.root, true);
      let nativeTart: { file: string; sha256: string } | undefined;
      const live = async () => {
        await this.scope(owner);
        if ((await this.catalog()).sha256 !== admitted.sha256) throw new Error('Factory release changed');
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
      await live(); this.child = spawn(tart, ['run', vmId], { env: this.env(tartHome), stdio: 'ignore' });
      const ownedChild = this.child;
      ownedChild.once('close', () => { if (this.child === ownedChild && this.pending) void this.revokePending(); });
      await new Promise<void>((resolve, reject) => { this.child!.once('spawn', resolve); this.child!.once('error', () => reject(new Error('Mini computer did not start'))); });
      const channel = async (deadline?: number) => {
        await live(); await this.directory(cloneDir);
        if (deadline !== undefined && performance.now() >= deadline) throw new Error('Mini computer channel deadline expired');
        if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null || (await this.config(cloneDir)).sha256 !== clone.sha256)
          throw new Error('Original owned VM process changed');
        const socket = await fs.promises.lstat(path.join(cloneDir, 'control.sock'));
        if (!socket.isSocket() || socket.uid !== owner.uid || socket.isSymbolicLink()) throw new Error('Private owned Tart channel required');
        const pid = this.child.pid;
        if (!pid || await this.command('/usr/sbin/lsof', ['-t', '-a', '-p', String(pid), '--', path.join(cloneDir, 'config.json')], tartHome, live, 30000, undefined, deadline) !== String(pid))
          throw new Error('Original native Tart process must hold this clone configuration');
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
      const rpc = async (action: 'identify' | 'enroll', request: FactoryRequestBinding, extras: object = {}, deadline?: number) => {
        const input = Buffer.from(JSON.stringify({ kind: 'aglit-customer-mac-pristine-enrollment-v2', setupMode: 'pristine-first-boot', action, ...request, ...extras }) + '\n');
        const actualDeadline = deadline ?? performance.now() + 180000;
        try {
          await channel(actualDeadline);
          if (!this.child) throw new Error('Original owned mini computer process unavailable');
          return await runCustomerTartBootstrap({ helper: path.join(this.deps.appBundle, 'Contents/Resources/customer-tart-channel'),
            cloneDirectory: cloneDir, vmChild: this.child, input, signal: this.signal, deadline: actualDeadline,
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
      this.credential = Buffer.from(randomBytes(48).toString('base64url'));
      const desktopContext: CustomerMacDesktopContext = { owner, catalog, binding: {
        kind: 'aglit-customer-mac-desktop-binding-v1', owner: desktopStableOwner(owner), vmId, restoreId,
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
      await channel(); await fs.promises.writeFile(path.join(directory, 'known_hosts'), `aglit-guest-${vmId} ${hostKey}\n`, { flag: 'wx', mode: 0o600 });
      await fs.promises.writeFile(path.join(directory, 'enrollment.json'), JSON.stringify(proof), { flag: 'wx', mode: 0o600 });
      await channel(); record = { ...record, state: 'account-enrolled' }; await this.deps.storage.put(namespace, 'current', record); this.ownedRecord = record;
      const pendingRecord = record;
      this.pending = { record: pendingRecord, assertLive: async () => {
        await channel();
        const current = await this.deps.storage.get<unknown>(namespace, 'current');
        if (JSON.stringify(current) !== JSON.stringify(pendingRecord)) throw new Error('Original pending factory enrollment changed');
      } };
      await this.pending.assertLive();
      this.deps.progress({ vmId, phase: 'Waiting for the mini computer’s first desktop sign-in' });
      return { vmId, restoreId };
    } catch (error) {
      this.credential?.fill(0); this.credential = undefined;
      this.desktop = undefined;
      let cleanupError: unknown;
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
    if (record.state !== 'account-enrolled' || !this.desktop || !this.pending)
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
    if (record) await this.markOriginalInterrupted(record);
    if (!shutdownSettled) throw new Error('Original mini computer shutdown needs native cleanup; its setup is preserved');
    return true;
  }
  private async stopOwnedProcess() {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    child.kill('SIGTERM');
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2000);
    let bound: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([closed, new Promise<void>((_resolve, reject) => { bound = setTimeout(() => reject(new Error('Owned VM shutdown did not settle; original clone preserved')), 5000); })]);
      if (this.child === child) this.child = undefined;
    } finally { clearTimeout(timer); clearTimeout(bound); }
  }
  private async markOriginalInterrupted(record: Record) {
    // Never overwrite a replacement current record detected during owner/channel revocation.
    const current = await this.deps.storage.get<unknown>(namespace, 'current');
    if (JSON.stringify(current) === JSON.stringify(record))
      await this.deps.storage.put(namespace, 'current', { ...record, state: 'interrupted' });
  }
  private revokePending(): Promise<boolean> {
    if (this.revoking) return this.revoking;
    this.revoked = true; clearInterval(this.pendingPoll);
    const pending = this.pending; this.pending = undefined;
    this.desktop = undefined;
    this.credential?.fill(0); this.credential = undefined;
    this.revoking = (async () => {
      let cleanupFailed = false;
      try { await this.stopOwnedProcess(); } catch { cleanupFailed = true; }
      if (pending) {
        try {
          // Cleanup may update only this exact in-memory owned receipt, never a replacement.
          await this.markOriginalInterrupted(pending.record);
        } catch { cleanupFailed = true; }
        try { this.deps.progress({ vmId: pending.record.vmId, phase: cleanupFailed ?
          'Mini computer access stopped; its original setup needs native cleanup' : 'Mini computer access stopped; its original setup is preserved' }); }
        catch { /* cleanup and credential revocation are independent of presentation callbacks */ }
      }
      return !cleanupFailed;
    })();
    return this.revoking;
  }
  dispose() { this.signal.removeEventListener('abort', this.onAbort); this.cancellation.abort(); void this.revokePending(); }
}
