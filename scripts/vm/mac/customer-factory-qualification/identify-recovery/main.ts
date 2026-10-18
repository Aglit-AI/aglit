/** BUILD-ONLY, fixed private target, one identify. Never imported by production startup. */
import { app } from 'electron';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import type fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PhysicalCustody, publicNative } from '../physical-custody';
import { parseCustomerMacFactoryQualificationInput } from '../input';
import { parseFactoryJson, parseCustomerMacFactoryProof } from '../../../../../packages/host-app/electron/customer-mac-factory-contract';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, sameLocalOsSession } from '../../../../../packages/host-app/electron/customer-local-os-owner';
import { customerPhysicalHostBinding } from '../../../../../packages/host-setup-shared/src/native/local-host-hardware';
import { CustomerTartLifetime } from '../../../../../packages/host-app/electron/customer-tart-lifetime';
import { runCustomerTartBootstrap } from '../../../../../packages/host-app/electron/customer-tart-bootstrap-client';
import { parseRecoveryInput, type RecoveryPhase, type RecoveryFailure } from './recovery-contract';
const physicalFs = require('original-fs') as typeof import('node:fs');
const publisher = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"';
const tartPublisher = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"';
const uid = process.getuid?.();
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const rejected = () => new Error('Preserved clone identify diagnostic rejected; original state retained');
const need = (condition: unknown) => { if (!condition) throw rejected(); };
const canonical = (value: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));

/** Disk/firmware writes from the future owned boot are expected. Only these two FDs have mutable content.
 * Immutable app/config/operation/installation custody is never weakened. */
class MutableImages {
  private entries: { file: string; fd: FileHandle; stamp: fs.Stats; maximum: number; fixedSize: boolean }[] = [];
  async hold(file: string, maximum: number, expected: string, fixedSize: boolean, signal: AbortSignal) {
    const named = await physicalFs.promises.lstat(file);
    need(named.isFile() && !named.isSymbolicLink() && named.uid === uid && named.nlink === 1 &&
      (named.mode & 0o777) === 0o600 && named.size > 0 && named.size <= maximum && (!fixedSize || named.size === maximum) && await physicalFs.promises.realpath(file) === file);
    const fd = await physicalFs.promises.open(file, physicalFs.constants.O_RDONLY | physicalFs.constants.O_NOFOLLOW);
    const entry = { file, fd, stamp: named, maximum, fixedSize }; this.entries.push(entry);
    const hash = createHash('sha256'); const buffer = Buffer.alloc(1048576);
    try {
      const opened = await fd.stat(); need(this.sameIdentity(named, opened) && opened.size === named.size && opened.mtimeMs === named.mtimeMs && opened.ctimeMs === named.ctimeMs);
      for (let offset = 0; offset < named.size;) {
        need(!signal.aborted); const { bytesRead } = await fd.read(buffer, 0, Math.min(buffer.length, named.size - offset), offset);
        need(bytesRead > 0); hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
      }
      const after = await fd.stat(); const final = await physicalFs.promises.lstat(file);
      need(this.sameIdentity(named, after) && this.sameIdentity(named, final) && after.size === named.size && final.size === named.size &&
        after.mtimeMs === named.mtimeMs && after.ctimeMs === named.ctimeMs && final.mtimeMs === named.mtimeMs && final.ctimeMs === named.ctimeMs && hash.digest('hex') === expected);
    } finally { buffer.fill(0); }
  }
  private sameIdentity(a: fs.Stats, b: fs.Stats) {
    return b.isFile() && !b.isSymbolicLink() && a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode && b.nlink === 1;
  }
  async stable() {
    for (const e of this.entries) {
      const held = await e.fd.stat(); const named = await physicalFs.promises.lstat(e.file);
      need(this.sameIdentity(e.stamp, held) && this.sameIdentity(e.stamp, named) && await physicalFs.promises.realpath(e.file) === e.file &&
        held.size > 0 && held.size <= e.maximum && named.size === held.size && (!e.fixedSize || held.size === e.stamp.size));
    }
  }
  async observation() {
    await this.stable(); return Promise.all(this.entries.map(async e => { const s = await e.fd.stat(); return {
      role: e.fixedSize ? 'disk' : 'nvram', bytes: s.size, custodyStable: true,
      contentMetadataChanged: s.size !== e.stamp.size || s.mtimeMs !== e.stamp.mtimeMs || s.ctimeMs !== e.stamp.ctimeMs,
    }; }));
  }
  async close() { const all = await Promise.allSettled(this.entries.map(e => e.fd.close())); need(all.every(x => x.status === 'fulfilled')); }
}

async function main() {
  const cancellation = new AbortController(); const custody = new PhysicalCustody(rejected); const images = new MutableImages();
  const children = new Map<ChildProcess, Promise<void>>(); const events: Record<string, unknown>[] = [];
  let phase: RecoveryPhase = 'runtime-input'; let firstFailure: { phase: RecoveryPhase; failure: RecoveryFailure } | undefined;
  let lifetime: CustomerTartLifetime | undefined; let workspace: string | undefined; let proofSha256: string | undefined;
  let inputSha256: string | undefined; let sourceCommit: string | undefined; let postImages: unknown;
  let droppedDiagnosticEvents = 0;
  let deadlineExpired = false;
  let ownedConfigPath: string | undefined;
  let ok = false; let closureSettled = true; let activeDeadline = Infinity; let phaseDeadline = Infinity; let cleanupDeadline = Infinity; let cleanupStartedAt = 0;
  let activeTimer: ReturnType<typeof setTimeout> | undefined;
  const event = (state: 'start' | 'pass' | 'fail' | 'observation', detail: Record<string, unknown> = {}) => {
    // Diagnostic pressure must never interrupt native shutdown or erase firstFailure.
    if (events.length >= 512) { droppedDiagnosticEvents++; return; }
    events.push({ phase, state, elapsedMs: Math.floor(performance.now()), remainingBudgetMs: Number.isFinite(activeDeadline) ? Math.max(0, Math.floor(activeDeadline - performance.now())) : null, ...detail });
  };
  const fail = (failure: RecoveryFailure = 'guard') => { firstFailure ??= { phase, failure }; event('fail', { failure }); };
  const stage = async <T>(next: RecoveryPhase, action: () => Promise<T>): Promise<T> => {
    phase = next; event('start');
    try { const result = await action(); event('pass'); return result; }
    catch (error) { fail(deadlineExpired || performance.now() >= Math.min(activeDeadline, phaseDeadline) ? 'deadline' : cancellation.signal.aborted ? 'cancelled' : 'guard'); throw error; }
  };
  const track = (child: ChildProcess, privateOutput = false) => {
    need(!children.has(child)); children.set(child, new Promise<void>(resolve => child.once('close', () => resolve())));
    // Registered synchronously before guardian receives its launch input. Never parse or log private VNC stdout.
    if (privateOutput) child.stdout?.on('data', (bytes: Buffer) => bytes.fill(0));
  };
  const interrupt = () => cancellation.abort();
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  const preventQuit = (e: Electron.Event) => { e.preventDefault(); interrupt(); }; app.on('before-quit', preventQuit);
  const publicCheck = (executable: string, args: string[], stdoutOnly = false, cleanup = false, limit = 30000) => {
    if (cleanup) need(performance.now() < cleanupDeadline);
    const remaining = Math.max(1, Math.floor(Math.min(limit, cleanup ? cleanupDeadline - performance.now() : activeDeadline - performance.now())));
    return publicNative(executable, args, cleanup ? AbortSignal.timeout(Math.min(5000, remaining)) : cancellation.signal, rejected,
      { stdoutOnly, timeoutMs: Math.min(cleanup ? 5000 : 30000, remaining), onOwnedChild: track,
        onExit: code => event('observation', { nativeExit: code }) });
  };
  const readHostBinding = async (profile: string) => {
    // Same native physical-model and pure binding contract, with every subprocess registered/joined here.
    const model = await publicCheck('/usr/sbin/sysctl', ['-n', 'hw.model'], true, false, 3000);
    need(/^(?:Mac|MacBookPro|MacBookAir|MacBook|Macmini|MacPro|MacStudio|iMacPro|iMac)\d+,\d+$/.test(model));
    return customerPhysicalHostBinding(await publicCheck('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], true, false, 3000), profile);
  };
  const bounded = async <T>(cap: number, action: () => Promise<T>): Promise<T> => {
    phaseDeadline = Math.min(activeDeadline, performance.now() + cap);
    const timer = setTimeout(() => { deadlineExpired = true; interrupt(); }, Math.max(1, phaseDeadline - performance.now()));
    try { return await action(); } finally { clearTimeout(timer); phaseDeadline = Infinity; }
  };
  try {
    need(process.platform === 'darwin' && process.arch === 'arm64' && process.type === 'browser' && uid && app.isPackaged);
    const bundle = path.dirname(path.dirname(process.resourcesPath)); workspace = path.dirname(bundle);
    const base = path.join(os.homedir(), '.aglit-ai', 'purgeable-artifacts');
    need(path.basename(bundle) === 'Aglit AI.app' && process.execPath === path.join(bundle, 'Contents/MacOS/Aglit AI') &&
      app.getAppPath() === path.join(process.resourcesPath, 'app.asar') && path.dirname(workspace) === base &&
      /^customer-factory-identify-recovery-[0-9a-f-]{36}$/.test(path.basename(workspace)) && process.argv.length === 1);
    // Electron readiness is not delayed by async main(). Select the private diagnostic profile before the FIRST await.
    for (const dir of [os.homedir(), path.dirname(base), base, workspace]) {
      const stamp = physicalFs.lstatSync(dir);
      need(stamp.isDirectory() && !stamp.isSymbolicLink() && stamp.uid === uid && !(stamp.mode & (dir === workspace ? 0o077 : 0o022)) && physicalFs.realpathSync(dir) === dir);
    }
    const diagnosticProfile = path.join(workspace, 'electron-profile'); physicalFs.mkdirSync(diagnosticProfile, { mode: 0o700 });
    app.setPath('userData', diagnosticProfile); app.setPath('sessionData', diagnosticProfile);
    for (const dir of [os.homedir(), path.dirname(base), base]) await custody.directory(dir);
    await custody.directory(workspace, true);
    for (const dir of [bundle, path.join(bundle, 'Contents'), process.resourcesPath, path.join(bundle, 'Contents/MacOS')]) await custody.directory(dir);
    const marker = await physicalFs.promises.open(path.join(workspace, 'identify-recovery-started.json'), physicalFs.constants.O_WRONLY | physicalFs.constants.O_CREAT | physicalFs.constants.O_EXCL | physicalFs.constants.O_NOFOLLOW, 0o600);
    try { await marker.writeFile(JSON.stringify({ kind: 'aglit-preserved-identify-one-attempt-v1' }) + '\n'); await marker.sync(); } finally { await marker.close(); }
    const raw = await custody.small(path.join(process.resourcesPath, 'customer-identify-recovery.json'), 65536);
    const input = parseRecoveryInput(raw); inputSha256 = sha(raw); sourceCommit = input.toolingSourceCommit;
    need(path.dirname(input.candidateRoot) === base && input.candidateRoot !== workspace);
    const candidate = input.candidateRoot; const profile = path.join(candidate, 'native-profile');
    const restore = path.join(profile, 'customer-mac-factory-v1', input.restoreId); const clone = path.join(restore, 'tart/vms', input.vmId);
    const originalApp = path.join(candidate, 'Aglit AI.app'); const asar = path.join(process.resourcesPath, 'app.asar');
    await custody.directory(candidate, true); const asarSha = await custody.hash(asar, 1024 ** 3);
    await stage('publisher', async () => {
      for (const subject of [bundle, originalApp]) await publicCheck('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', publisher, subject]);
      need(await publicCheck('/usr/sbin/spctl', ['--status']) === 'assessments enabled');
      await publicCheck('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
      const flags = /\bflags=0x([0-9a-f]+)\b/i.exec(await publicCheck('/usr/bin/codesign', ['-dv', '--verbose=4', process.execPath]))?.[1];
      need(flags && (parseInt(flags, 16) & 0x10000));
      need(await publicCheck('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(bundle, 'Contents/Info.plist')]) === 'ai.aglit.desktop');
      need(await custody.hash(path.join(originalApp, 'Contents/Resources/app.asar'), 1024 ** 3) === input.originalAppAsarSha256);
      need(await custody.hash(path.join(candidate, 'retained-artifact-acceptance-8e893f6.json'), 65536, true) === input.originalAcceptanceReceiptSha256);
    });
    for (const dir of [profile, path.join(profile, 'customer-local-owner'), path.join(profile, 'customer-mac-factory-v1'), restore, path.join(restore, 'tart'), path.join(restore, 'tart/vms'), clone]) await custody.directory(dir, true);
    const materialPath = path.join(process.resourcesPath, 'customer-mac-factory-qualification.json');
    need(await custody.hash(materialPath, 65536) === input.materialSha256);
    const material = parseCustomerMacFactoryQualificationInput(await custody.small(materialPath, 65536));
    const operationFile = path.join(restore, 'operation.json'); let originalOwner: ReturnType<typeof parseCustomerLocalOsPrincipal>;
    const owner = await stage('existing-owner', async () => {
      need(await custody.hash(operationFile, 65536, true) === input.originalOperationSha256);
      const operation = parseFactoryJson(await custody.small(operationFile, 65536)) as Record<string, unknown>;
      originalOwner = parseCustomerLocalOsPrincipal(operation.owner);
      const installation = path.join(profile, 'customer-local-owner/installation-id');
      need(await custody.hash(installation, 37, true) === input.installationIdFileSha256);
      const installationRaw = await custody.small(installation, 37);
      need(installationRaw.length === 37 && installationRaw.endsWith('\n'));
      const stable = { kind: originalOwner.kind, uid: originalOwner.uid, hostBinding: originalOwner.hostBinding, installationId: originalOwner.installationId };
      need(sha(canonical(stable)) === input.stableOwnerCanonicalSha256);
      const hostBinding = await readHostBinding(profile);
      need(sha(hostBinding) === input.physicalHostBindingSha256);
      const current = parseCustomerLocalOsPrincipal({ kind: 'customer-local-os-v1', uid, hostBinding, installationId: installationRaw.slice(0, -1), nativeSessionId: randomUUID() });
      need(sameLocalOsIdentity(originalOwner, current)); return current;
    });
    await stage('original-operation', async () => {
      const operation = parseFactoryJson(await custody.small(operationFile, 65536)) as Record<string, unknown>;
      need(Object.keys(operation).sort().join(',') === 'archiveSha256,catalogSha256,firstGuiLoginVerified,kind,modelAccountsCopied,owner,restoreId,runtimeReady,state,vmId' &&
        operation.kind === 'customer-mac-factory-clone-v1' && operation.state === 'preparing' && operation.vmId === input.vmId && operation.restoreId === input.restoreId &&
        operation.catalogSha256 === input.materialSha256 && operation.archiveSha256 === material.archive.sha256 && operation.runtimeReady === false && operation.modelAccountsCopied === false && operation.firstGuiLoginVerified === false);
    });
    const configPath = path.join(clone, 'config.json'); ownedConfigPath = configPath; need(await custody.hash(configPath, 32768, true) === input.configurationSha256);
    const config = parseFactoryJson(await custody.small(configPath, 32768)) as { os?: string; arch?: string; diskFormat?: string; macAddress?: string; ecid?: string };
    need(config.os === 'darwin' && config.arch === 'arm64' && (config.diskFormat === undefined || config.diskFormat === 'raw') &&
      typeof config.macAddress === 'string' && /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(config.macAddress) && typeof config.ecid === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(config.ecid));
    const vz = Buffer.from(config.ecid!, 'base64'); need(vz.length > 0 && vz.length <= 8192 && vz.toString('base64') === config.ecid);
    const cloneVZ = sha(vz); vz.fill(0); const mac = config.macAddress!.toLowerCase();
    need(mac !== material.manifest.factoryMac && cloneVZ !== material.manifest.factoryVZIdentifierSha256 && input.configurationSha256 !== material.manifest.factoryConfigurationSha256);
    await stage('retained-images', async () => {
      const preflight = AbortSignal.any([cancellation.signal, AbortSignal.timeout(300000)]);
      await images.hold(path.join(clone, 'disk.img'), material.image.diskBytes, input.postFailedBootDiskSha256, true, preflight);
      await images.hold(path.join(clone, 'nvram.bin'), 64 * 1024 ** 2, input.postFailedBootNvramSha256, false, preflight);
    });
    const tartBundle = path.join(candidate, 'tart.app'); const tart = path.join(tartBundle, 'Contents/MacOS/tart');
    const lifetimeHelper = path.join(process.resourcesPath, 'customer-tart-lifetime'); const channelHelper = path.join(process.resourcesPath, 'customer-tart-channel');
    await stage('native-payloads', async () => {
      for (const dir of [tartBundle, path.join(tartBundle, 'Contents'), path.join(tartBundle, 'Contents/MacOS')]) await custody.directory(dir);
      need(await custody.hash(tart, 256 * 1024 ** 2) === input.tartSha256);
      await publicCheck('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', tartPublisher, tartBundle]);
      await publicCheck('/usr/sbin/spctl', ['--assess', '--type', 'execute', tartBundle]);
      need(/(?:^|\s)2\.32\.1(?:\s|$)/.test(await publicCheck(tart, ['--version'])));
      for (const [file, expected] of [[lifetimeHelper, material.lifetimeHelper!.sha256], [channelHelper, input.transportHelperSha256]]) {
        need(await custody.hash(file, 1048576) === expected);
        await publicCheck('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R', publisher, file]);
        need(await publicCheck('/usr/bin/lipo', ['-archs', file]) === 'arm64');
      }
    });
    await stage('capacity', async () => {
      // Original archive/disk are already allocated: no import/download/copy surcharge. Preserve canonical16GiB reserve.
      const space = await physicalFs.promises.statfs(clone); const available = space.bavail * space.bsize; const reserve = 16 * 1024 ** 3;
      event('observation', { availableBytes: available, requiredReserveBytes: reserve }); need(Number.isSafeInteger(available) && available >= reserve);
    });
    const assertOriginal = async () => {
      need(!cancellation.signal.aborted && performance.now() < Math.min(activeDeadline, phaseDeadline)); await custody.stable(); await images.stable();
      need(sameLocalOsSession(owner, { ...owner, hostBinding: await readHostBinding(profile) }));
    };
    let staleSocket: fs.Stats | undefined;
    try { staleSocket = await physicalFs.promises.lstat(path.join(clone, 'control.sock')); need(staleSocket.isSocket() && staleSocket.uid === uid); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await app.whenReady(); app.setActivationPolicy('prohibited');
    activeDeadline = performance.now() + 180000; activeTimer = setTimeout(() => { deadlineExpired = true; interrupt(); }, 180000);
    // Preserve strict pre-launch custody, then retain exact config content while the
    // authenticated guardian starts Tart. Native guardian stays strict until spawn.
    await custody.pinConfigurationContent(configPath, input.configurationSha256);
    lifetime = await stage('guardian-admission', () => bounded(30000, () => CustomerTartLifetime.start({ helper: lifetimeHelper, tartExecutable: tart,
      cloneDirectory: clone, configurationSha256: input.configurationSha256, vmId: input.vmId, signal: cancellation.signal, assertLive: assertOriginal, onOwnedChild: child => track(child, true),
      onAdmission: a => event('observation', { guardianPid: a.guardianPid, tartPid: a.tartPid, tartBirthSha256: sha(`${a.tartStartSeconds}:${a.tartStartMicros}`) }),
      onDiagnostic: d => event('observation', { nativeLifetimePhase: d.phase, nativeLifetimeClass: d.errorClass }) })));
    const assertOwned = async () => { await assertOriginal(); need(lifetime); await lifetime!.assertLive(); };
    await stage('owned-liveness', () => bounded(5000, assertOwned));
    await stage('tart-config-held-lsof', () => bounded(5000, async () => {
      await assertOwned(); const result = await publicCheck('/usr/sbin/lsof', ['-t', '-a', '-p', String(lifetime!.tartPid), '--', configPath], true, false, 5000);
      const exact = result === String(lifetime!.tartPid); event('observation', { expectedPidExactMatch: exact }); need(exact);
    }));
    await stage('control-socket', () => bounded(15000, async () => {
      for (;;) {
        await assertOwned(); let socket: fs.Stats | undefined;
        try { socket = await physicalFs.promises.lstat(path.join(clone, 'control.sock')); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        if (socket) {
          need(socket.isSocket() && !socket.isSymbolicLink() && socket.uid === uid);
          if (!staleSocket || socket.dev !== staleSocket.dev || socket.ino !== staleSocket.ino || socket.ctimeMs !== staleSocket.ctimeMs) break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }));
    const binding = { factoryId: material.manifest.factoryId, ownerVmId: input.vmId.slice(6), requestNonce: randomBytes(32).toString('hex'),
      workerSourceCommit: material.manifest.workerSourceCommit, expectedMac: mac, cloneVZIdentifierSha256: cloneVZ, cloneConfigurationSha256: input.configurationSha256 };
    const request = Buffer.from(JSON.stringify({ kind: 'aglit-customer-mac-pristine-enrollment-v3', credentialPolicy: 'shared-admin-v1', setupMode: 'pristine-first-boot', action: 'identify', ...binding }) + '\n');
    const transportCancellation = new AbortController(); const transportDeadline = Math.min(activeDeadline, performance.now() + 55000);
    let transportTimer = setTimeout(() => transportCancellation.abort(), Math.min(10000, transportDeadline - performance.now()));
    phase = 'native-channel-admission'; event('start'); let response: string;
    try {
      response = await runCustomerTartBootstrap({ helper: channelHelper, cloneDirectory: clone, vmChild: lifetime.child, tartPid: lifetime.tartPid,
        input: request, assertLive: assertOwned, signal: AbortSignal.any([cancellation.signal, transportCancellation.signal]), deadline: transportDeadline,
        onOwnedChild: track, onPhase: (p, code) => {
          event('observation', { transportPhase: p, ...(code === undefined ? {} : { nativeOrWorkerExit: code }) });
          if (p === 'native-admission') { event('pass'); phase = 'identify-transport'; event('start'); clearTimeout(transportTimer);
            transportTimer = setTimeout(() => transportCancellation.abort(), Math.max(1, Math.min(45000, transportDeadline - performance.now()))); }
        } });
      event('pass');
    } catch (error) { fail(transportCancellation.signal.aborted ? 'deadline' : cancellation.signal.aborted ? 'cancelled' : 'native-failure'); throw error; }
    finally { clearTimeout(transportTimer); request.fill(0); }
    await stage('identify-proof', async () => { parseCustomerMacFactoryProof(response, 'identify', material, binding); proofSha256 = sha(response); response = ''; });
    need(await custody.hash(asar, 1024 ** 3) === asarSha); await assertOwned(); ok = true;
  } catch { if (!firstFailure) fail(deadlineExpired ? 'deadline' : cancellation.signal.aborted ? 'cancelled' : 'guard'); }
  finally {
    clearTimeout(activeTimer); phaseDeadline = Infinity; activeDeadline = Infinity;
    cleanupStartedAt = performance.now(); cleanupDeadline = cleanupStartedAt + 20000;
    // RPC returns only after its joined close; guardian is the only actor allowed to stop its Tart child.
    if (lifetime) {
      try { await stage('guardian-stop', () => lifetime!.stop()); } catch { closureSettled = false; }
    }
    cancellation.abort();
    try {
      await stage('owned-children-settled', async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([Promise.all(children.values()), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(rejected()), Math.max(1, Math.min(5000, cleanupDeadline - performance.now()))); })]); }
        finally { clearTimeout(timer); }
        need([...children.keys()].every(child => child.exitCode !== null || child.signalCode !== null));
        if (lifetime) {
          const remaining = await publicCheck('/bin/ps', ['-A', '-o', 'pgid='], true, true);
          need(!remaining.split(/\s+/).includes(String(lifetime.guardianPid)));
        }
      });
      if (lifetime && ownedConfigPath) await stage('post-owned-config-holder', async () => {
        // Our immutable custody FD remains open. Observe only this exact config, not other VMs/processes.
        // This is a scoped holder observation, not a replacement for native F_GETLK.
        const holders = (await publicCheck('/usr/sbin/lsof', ['-t', '--', ownedConfigPath!], true, true)).split(/\s+/);
        const onlyParent = holders.length > 0 && holders.every(value => value === String(process.pid));
        event('observation', { observedHolderCount: holders.length, onlyCurrentParentHolder: onlyParent }); need(onlyParent);
      });
      await stage('post-custody', async () => { await custody.stable(); postImages = await images.observation(); });
    } catch { closureSettled = false; }
    try { await images.close(); await custody.close(); } catch { closureSettled = false; }
    if (performance.now() > cleanupDeadline) { closureSettled = false; fail('cleanup'); }
    phase = 'finished';
    if (workspace) {
      try {
        const result = { kind: 'aglit-customer-mac-preserved-identify-diagnostic-v1', sourceCommit, inputSha256, firstFailure: firstFailure ?? null,
          identifyProofSha256: proofSha256 ?? null, events, droppedDiagnosticEvents, ownedChildrenSettled: closureSettled, cleanupBudgetMs: 20000, cleanupElapsedMs: Math.floor(performance.now() - cleanupStartedAt), postImages, configGlobalLockState: 'not-observed', nativeOwnedTartLockReleased: Boolean(lifetime && closureSettled),
          factoryQualified: false, customerInstallerReady: false, runtimeReady: false, distributionEligible: false };
        const output = await physicalFs.promises.open(path.join(workspace, 'identify-recovery-observation.json'), physicalFs.constants.O_WRONLY | physicalFs.constants.O_CREAT | physicalFs.constants.O_EXCL | physicalFs.constants.O_NOFOLLOW, 0o600);
        try { await output.writeFile(JSON.stringify(result) + '\n'); await output.sync(); } finally { await output.close(); }
      } catch { ok = false; }
    }
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); app.removeListener('before-quit', preventQuit);
    app.exit(ok && closureSettled && !firstFailure ? 0 : 1);
  }
}
void main();
