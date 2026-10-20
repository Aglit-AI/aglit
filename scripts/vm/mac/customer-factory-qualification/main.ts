/** BUILD-ONLY Electron package main. Never included by the production main entry or runtime script copier. */
import { app, safeStorage } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import type fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CustomerMacFactoryConsumer, type CustomerMacFactoryConsumerDependencies } from '../../../../packages/desktop-app/electron/customer-mac-factory-consumer';
import { parseFactoryJson, validateCustomerMacFactorySourceValue, type CustomerMacFactoryMaterial } from '../../../../packages/desktop-app/electron/customer-mac-factory-contract';
import restoreSchema from '../../../deploy/customer-controller-restore.schema.json';
import { createCustomerLocalOsOwner, parseCustomerLocalOsPrincipal, sameLocalOsSession } from '../../../../packages/desktop-app/electron/customer-local-os-owner';
import { checkCustomerMacDesktopContract } from '../../../../packages/desktop-app/electron/customer-mac-desktop-credential-store';
import { parseCustomerMacFactoryQualificationInput } from './input';
import { sealCustomerMacPublisherBundle } from '../../../../packages/host-app/electron/customer-mac-publisher-custody';
import { PhysicalCustody, publicNative } from './physical-custody';
import { qualificationPhase, qualificationContext, restoreQualificationContext, recordQualificationFailure,
  qualificationGuard, reportQualificationFailure } from './runtime-diagnostic';

// Every path in this entry denotes a physical artifact/profile, never a virtual
// member inside app.asar. Electron's patched fs must not reinterpret archive
// metadata/open/read while the custody layer pins the same original native FD.
const physicalFs = require('original-fs') as typeof import('node:fs');

qualificationPhase('module-entry', 'module');

const rejected = qualificationGuard;
const namespace = 'customer-mac-factory-clones-v1';
const publisher = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"';
const tartPublisher = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"';
const uid = process.getuid?.();
const sameFile = (a: fs.Stats, b: fs.Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode &&
  a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
declare const __AGLIT_QUALIFICATION_RESTORE_HELPER__: {
  kind: string; sourceCommit: string; sourceSha256: string; compilationReceiptSha256: string;
  codePrefixSha256: string; bytes: number; sha256: string;
};
// Filled only by the closed native builder and sealed inside this signed ASAR.
const restoreHelper = __AGLIT_QUALIFICATION_RESTORE_HELPER__;
const rawFloorBytes = 32 * 1024 ** 3;
type CapacityObservation = { basis: 'volume-available-capacity-for-important-usage'; requiredImportantBytes: number;
  rawFloorBytes: number; observedImportantBytes: number; observedRawBytes: number; restoreHelper: typeof restoreHelper };

class Custody extends PhysicalCustody { constructor() { super(rejected); } }
const native = (executable: string, args: string[], signal: AbortSignal) => publicNative(executable, args, signal, rejected);

/** Sole native current record, no defaults, SQLite, application state or unrelated databases. */
function privateCurrentStorage(profile: string, custody: Custody): CustomerMacFactoryConsumerDependencies['storage'] {
  const file = path.join(profile, 'factory-current.json'); let digest: string | undefined; let tail = Promise.resolve();
  const scope = (database: string, key: string) => { if (database !== namespace || key !== 'current') throw rejected(); };
  const read = async () => {
    await custody.stable();
    if (!digest) { try { await physicalFs.promises.lstat(file); throw rejected(); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } }
    const handle = await physicalFs.promises.open(file, physicalFs.constants.O_RDONLY | physicalFs.constants.O_NOFOLLOW);
    try {
      const before = await handle.stat(); if (!before.isFile() || before.uid !== uid || before.nlink !== 1 || (before.mode & 0o777) !== 0o600 || before.size > 65536) throw rejected();
      const bytes = await handle.readFile(); try {
        if (createHash('sha256').update(bytes).digest('hex') !== digest || !sameFile(before, await handle.stat()) || !sameFile(before, await physicalFs.promises.lstat(file))) throw rejected();
        return parseFactoryJson(bytes.toString('utf8'));
      } finally { bytes.fill(0); }
    } finally { await handle.close(); }
  };
  return {
    async get<T>(database: string, key: string): Promise<T | null> { scope(database, key); await tail; return await read() as T | null; },
    async put<T>(database: string, key: string, value: T): Promise<void> {
      scope(database, key);
      const action = tail.then(async () => {
        await read(); const raw = JSON.stringify(value); if (!raw || Buffer.byteLength(raw) > 65536) throw rejected(); parseFactoryJson(raw);
        const temporary = path.join(profile, `current-${randomUUID()}.json`);
        const fd = await physicalFs.promises.open(temporary, physicalFs.constants.O_WRONLY | physicalFs.constants.O_CREAT | physicalFs.constants.O_EXCL | physicalFs.constants.O_NOFOLLOW, 0o600);
        try { await fd.writeFile(raw); await fd.sync(); } finally { await fd.close(); }
        await custody.stable(); await physicalFs.promises.rename(temporary, file); digest = createHash('sha256').update(raw).digest('hex'); await custody.sync(profile);
      });
      tail = action; void action.catch(() => undefined); await action;
    },
  };
}

class NativeQualificationConsumer extends CustomerMacFactoryConsumer {
  capacity?: CapacityObservation;
  constructor(dependencies: CustomerMacFactoryConsumerDependencies, private readonly candidate: string, private readonly custody: Custody) { super(dependencies); }
  protected async catalog() {
    return this.admitInstalledMaterial('customer-mac-factory-qualification.json', parseCustomerMacFactoryQualificationInput);
  }
  protected async download(material: CustomerMacFactoryMaterial, target: string, live: () => Promise<void>, vmId: string) {
    const file = path.join(this.candidate, 'factory.tvm'); await live(); await this.custody.stable();
    const held = await this.custody.file(file, material.archive.bytes, true);
    if (held.stamp.size !== material.archive.bytes || await this.custody.hash(file, material.archive.bytes, true) !== material.archive.sha256) throw rejected();
    // Preserve the full archive, full disk and 32GiB headroom requirement.
    // ImportantUsage is advisory; the separate raw floor watch never assumes
    // that APFS sharing or future reclamation reserves space for this attempt.
    const requiredImportantBytes = material.archive.bytes + material.image.diskBytes + rawFloorBytes;
    const observedImportantBytes = await this.importantUsageCapacity(path.dirname(target), live);
    const space = await physicalFs.promises.statfs(path.dirname(target), { bigint: true });
    const raw = space.bavail * space.bsize;
    if (observedImportantBytes < requiredImportantBytes || raw < BigInt(rawFloorBytes) || raw > BigInt(Number.MAX_SAFE_INTEGER)) throw rejected();
    this.capacity = { basis: 'volume-available-capacity-for-important-usage', requiredImportantBytes, rawFloorBytes,
      observedImportantBytes, observedRawBytes: Number(raw), restoreHelper };
    const directory = path.dirname(target); await this.custody.directory(directory, true);
    const parent = await physicalFs.promises.open(directory, physicalFs.constants.O_RDONLY | physicalFs.constants.O_DIRECTORY | physicalFs.constants.O_NOFOLLOW);
    try {
      await this.custody.stable();
      const helper = path.join(process.resourcesPath, 'customer-tart-channel');
      if (await publicNative(helper, ['--clone-local-archive'], this.deps.signal, rejected,
          { archiveFiles: [held.fd.fd, parent.fd] }) !== 'native-local-archive-clone-v1') throw rejected();
      // Re-read the complete clone; a successful syscall never replaces the
      // material digest, length or original source-custody checks.
      const copied = await physicalFs.promises.open(target, physicalFs.constants.O_RDONLY | physicalFs.constants.O_NOFOLLOW);
      try {
        const before = await copied.stat();
        if (!before.isFile() || before.uid !== uid || before.nlink !== 1 || (before.mode & 0o777) !== 0o600 ||
            before.size !== material.archive.bytes || !sameFile(before, await physicalFs.promises.lstat(target))) throw rejected();
        const hash = createHash('sha256'); let count = 0;
        for await (const chunk of copied.createReadStream({ autoClose: false, start: 0, end: before.size - 1,
            highWaterMark: 1048576, signal: this.deps.signal })) {
          count += chunk.length; if (count > material.archive.bytes) throw rejected(); hash.update(chunk);
        }
        if (count !== material.archive.bytes || hash.digest('hex') !== material.archive.sha256 ||
            !sameFile(before, await copied.stat()) || !sameFile(before, await physicalFs.promises.lstat(target))) throw rejected();
      } finally { await copied.close(); }
      await parent.sync();
    } finally { await parent.close(); }
    await this.custody.stable(); await live(); this.deps.progress({ vmId, phase: 'Verified local qualification factory' });
  }
}

async function main() {
  qualificationPhase('runtime-entry', 'main');
  const cancellation = new AbortController(); const custody = new Custody(); let consumer: NativeQualificationConsumer | undefined;
  let stopOriginal: (() => Promise<void>) | undefined; let ok = false;
  let completed: { candidate: string; observationSha256: string } | undefined;
  let floorWatch: ReturnType<typeof setInterval> | undefined, floorTail = Promise.resolve(), capacityFailed = false;
  let finalRawBytes: number | undefined;
  let finalCapacityCheck: (() => Promise<void>) | undefined;
  // Native owner observation remains available for exact-owned cleanup after cancellation.
  // Private operations separately require the consumer's joined live signal.
  const assertRuntime = () => { if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.type !== 'browser' ||
    !uid || !app.isPackaged) throw rejected(); };
  const interrupt = () => cancellation.abort(); process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  app.on('before-quit', event => { event.preventDefault(); interrupt(); });
  let ceiling: ReturnType<typeof setTimeout> | undefined;
  try {
    qualificationPhase('runtime-guard', 'assertRuntime');
    assertRuntime();
    qualificationPhase('candidate-binding', 'main');
    const bundle = path.dirname(path.dirname(process.resourcesPath)); const candidate = path.dirname(bundle);
    const base = path.join(os.homedir(), '.aglit-ai', 'purgeable-artifacts');
    if (path.basename(bundle) !== 'Aglit AI.app' || process.execPath !== path.join(bundle, 'Contents/MacOS/Aglit AI') ||
        app.getAppPath() !== path.join(bundle, 'Contents/Resources/app.asar') || path.dirname(candidate) !== base ||
        !/^customer-factory-qualification-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(path.basename(candidate))) throw rejected();
    qualificationPhase('host-directory-custody', 'Custody.directory');
    for (const [phase, dir] of [['host-home-custody', os.homedir()], ['artifact-parent-custody', path.dirname(base)], ['artifacts-root-custody', base]] as const) {
      qualificationPhase(phase, 'Custody.directory'); await custody.directory(dir);
    }
    qualificationPhase('candidate-directory-custody', 'Custody.directory');
    await custody.directory(candidate, true);
    qualificationPhase('app-directory-custody', 'Custody.directory');
    for (const [phase, dir] of [['app-bundle-custody', bundle], ['app-contents-custody', path.join(bundle, 'Contents')],
      ['app-resources-custody', process.resourcesPath], ['app-executable-directory-custody', path.join(bundle, 'Contents/MacOS')]] as const) {
      qualificationPhase(phase, 'Custody.directory'); await custody.directory(dir);
    }
    const asar = path.join(process.resourcesPath, 'app.asar'); const input = path.join(process.resourcesPath, 'customer-mac-factory-qualification.json');
    qualificationPhase('qualification-input-read', 'Custody.small');
    const inputRaw = await custody.small(input, 65536);
    qualificationPhase('qualification-input', 'parseQualificationInput');
    const material = parseCustomerMacFactoryQualificationInput(inputRaw);
    qualificationPhase('app-file-custody', 'Custody.file');
    await custody.file(process.execPath, 256 * 1024 ** 2); await custody.file(path.join(bundle, 'Contents/Info.plist'), 65536);
    qualificationPhase('qualification-input-digest', 'Custody.hash');
    const inputSha256 = await custody.hash(input, 65536);
    qualificationPhase('app-physical-asar-digest', 'Custody.hash');
    const asarSha256 = await custody.hash(asar, 1024 ** 3);
    const nativePublisherAdmission = async () => {
      assertRuntime(); await custody.stable();
      if (cancellation.signal.aborted) throw rejected();
      qualificationPhase('publisher-asar', 'Custody.hash');
      if (await custody.hash(asar, 1024 ** 3) !== asarSha256) throw rejected();
      qualificationPhase('publisher-signature', 'native');
      await native('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', publisher, bundle], cancellation.signal);
      qualificationPhase('publisher-gatekeeper-status', 'native');
      if (await native('/usr/sbin/spctl', ['--status'], cancellation.signal) !== 'assessments enabled') throw rejected();
      qualificationPhase('publisher-gatekeeper-assessment', 'native');
      await native('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle], cancellation.signal);
      qualificationPhase('publisher-code-flags', 'native');
      const signed = await native('/usr/bin/codesign', ['-dv', '--verbose=4', process.execPath], cancellation.signal);
      const flags = /\bflags=0x([0-9a-f]+)\b/i.exec(signed)?.[1]; if (!flags || !(parseInt(flags, 16) & 0x10000)) throw rejected();
      qualificationPhase('publisher-bundle-id', 'native');
      if (await native('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(bundle, 'Contents/Info.plist')], cancellation.signal) !== 'ai.aglit.desktop') throw rejected();
      await custody.stable(); if (cancellation.signal.aborted) throw rejected();
    };
    // Admit the actual native publisher before creating even the private profile.
    // First-launch initialization precedes the one immutable publisher-tree seal.
    await nativePublisherAdmission();
    qualificationPhase('capacity-admission', 'main');
    validateCustomerMacFactorySourceValue(restoreHelper, restoreSchema as Parameters<typeof validateCustomerMacFactorySourceValue>[1]);
    const capacityHelper = path.join(process.resourcesPath, 'customer-restore-image');
    if ((await custody.file(capacityHelper, 1048576)).stamp.size !== restoreHelper.bytes ||
        await custody.hash(capacityHelper, 1048576) !== restoreHelper.sha256) throw rejected();
    await native('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R', publisher, capacityHelper], cancellation.signal);
    if (await native('/usr/bin/lipo', ['-archs', capacityHelper], cancellation.signal) !== 'arm64') throw rejected();
    const helperDetails = await native('/usr/bin/codesign', ['-dv', '--verbose=4', capacityHelper], cancellation.signal);
    const helperFlags = /\bflags=0x([0-9a-f]+)\b/i.exec(helperDetails)?.[1];
    if (!helperFlags || !(parseInt(helperFlags, 16) & 0x10000)) throw rejected();
    const entitlement = await publicNative('/usr/bin/codesign', ['--display', '--entitlements', ':-', capacityHelper],
      cancellation.signal, rejected, { stdoutOnly: true });
    await native('/usr/bin/python3', ['-I', '-S', '-c',
      'import base64,plistlib,sys; data=base64.b64decode(sys.argv[1],validate=True); value=plistlib.loads(data); sys.exit(0 if len(data)<=65536 and type(value)==dict and list(value)==["com.apple.security.virtualization"] and value["com.apple.security.virtualization"] is True else 1)',
      Buffer.from(entitlement).toString('base64')], cancellation.signal);
    await custody.stable();
    // A fresh exclusive namespace: existing qualification profiles are never adopted or reset.
    qualificationPhase('profile-create', 'main');
    const profile = path.join(candidate, 'native-profile'); await physicalFs.promises.mkdir(profile, { mode: 0o700 });
    qualificationPhase('profile-custody', 'Custody.directory');
    await custody.directory(profile, true); await custody.sync(candidate);
    qualificationPhase('electron-ready', 'main');
    app.setPath('userData', profile); app.setPath('sessionData', profile); await app.whenReady();
    qualificationPhase('protected-storage', 'safeStorage');
    if (!safeStorage.isEncryptionAvailable()) throw rejected();
    qualificationPhase('native-owner', 'nativeOwner');
    const owner = createCustomerLocalOsOwner(profile, assertRuntime); const initialOwner = await owner();
    const nativeOwner = async () => { await custody.stable(); const current = parseCustomerLocalOsPrincipal(await owner()); if (!sameLocalOsSession(current, initialOwner)) throw rejected(); return current; };
    await nativePublisherAdmission();
    qualificationPhase('publisher-bundle-seal', 'PublisherBundle.seal');
    const publisherBundle = await sealCustomerMacPublisherBundle(physicalFs, bundle, rejected);
    let publisherAdmitted = false; let publisherCheck: Promise<void> | undefined;
    const assessPublisher = async () => {
      const caller = qualificationContext();
      try {
        assertRuntime(); await custody.stable();
        if (cancellation.signal.aborted) throw rejected();
        {
          // Full native policy admission happens before any VM and again before
          // qualification evidence. Lease renewal proves the same sealed code
          // without waiting on an unrelated global Gatekeeper assessment.
          const checking = publisherCheck ??= (async () => {
            await nativePublisherAdmission();
            await custody.stable(); await publisherBundle.stable();
            if (cancellation.signal.aborted) throw rejected(); publisherAdmitted = true;
          })();
          try { await checking; } finally { if (publisherCheck === checking) publisherCheck = undefined; }
        }
        assertRuntime(); await custody.stable(); if (cancellation.signal.aborted) throw rejected();
      } catch (error) { publisherAdmitted = false; recordQualificationFailure(error); cancellation.abort(); throw error; }
      finally { restoreQualificationContext(caller); }
    };
    const verifyPublisher = async () => {
      const caller = qualificationContext();
      try {
        assertRuntime(); if (cancellation.signal.aborted) throw rejected();
        qualificationPhase('publisher-bundle-stable', 'PublisherBundle.stable');
        await publisherBundle.stable(); await custody.stable();
        if (!publisherAdmitted) await assessPublisher();
        assertRuntime(); if (cancellation.signal.aborted) throw rejected();
      } catch (error) { publisherAdmitted = false; recordQualificationFailure(error); cancellation.abort(); throw error; }
      finally { restoreQualificationContext(caller); }
    };
    qualificationPhase('publisher-verify', 'verifyPublisher');
    await verifyPublisher();
    qualificationPhase('archive-custody', 'Custody.file');
    const archive = path.join(candidate, 'factory.tvm');
    if ((await custody.file(archive, material.archive.bytes, true)).stamp.size !== material.archive.bytes) throw rejected();
    const tartBundle = path.join(candidate, 'tart.app'); const tart = path.join(tartBundle, 'Contents/MacOS/tart');
    qualificationPhase('tart-directory-custody', 'Custody.directory');
    for (const [phase, dir] of [['tart-bundle-custody', tartBundle], ['tart-contents-custody', path.join(tartBundle, 'Contents')],
      ['tart-executable-directory-custody', path.join(tartBundle, 'Contents/MacOS')]] as const) {
      qualificationPhase(phase, 'Custody.directory'); await custody.directory(dir);
    }
    qualificationPhase('tart-digest', 'Custody.hash');
    const tartSha256 = await custody.hash(tart, 256 * 1024 ** 2);
    const verifyTart = async () => {
      const caller = qualificationContext();
      try {
        await verifyPublisher(); await custody.stable();
        if (await custody.hash(tart, 256 * 1024 ** 2) !== tartSha256) throw rejected();
        qualificationPhase('tart-signature', 'native');
        await native('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', tartPublisher, tartBundle], cancellation.signal);
        qualificationPhase('tart-gatekeeper', 'native');
        await native('/usr/sbin/spctl', ['--assess', '--type', 'execute', tartBundle], cancellation.signal);
        qualificationPhase('tart-version', 'native');
        if (!/(?:^|\s)2\.32\.1(?:\s|$)/.test(await native(tart, ['--version'], cancellation.signal))) throw rejected();
        await custody.stable(); return tart;
      } catch (error) { recordQualificationFailure(error); throw error; }
      finally { restoreQualificationContext(caller); }
    };
    qualificationPhase('tart-verify', 'verifyTart');
    await verifyTart();
    const candidateStat = await physicalFs.promises.stat(candidate, { bigint: true }), dataStat = await physicalFs.promises.stat('/System/Volumes/Data', { bigint: true });
    if (candidateStat.dev !== dataStat.dev) throw rejected();
    const rawCapacity = async () => {
      await custody.stable();
      const current = await physicalFs.promises.stat(candidate, { bigint: true }), data = await physicalFs.promises.stat('/System/Volumes/Data', { bigint: true });
      if (current.dev !== candidateStat.dev || current.ino !== candidateStat.ino || data.dev !== dataStat.dev || data.ino !== dataStat.ino) throw rejected();
      const space = await physicalFs.promises.statfs(candidate, { bigint: true }), bytes = space.bavail * space.bsize;
      if (bytes < BigInt(rawFloorBytes) || bytes > BigInt(Number.MAX_SAFE_INTEGER)) throw rejected();
      finalRawBytes = Number(bytes);
    };
    finalCapacityCheck = rawCapacity;
    await rawCapacity();
    floorWatch = setInterval(() => {
      floorTail = floorTail.then(rawCapacity).catch(error => { capacityFailed = true; recordQualificationFailure(error); cancellation.abort(); });
    }, 2000);
    consumer = new NativeQualificationConsumer({ storage: privateCurrentStorage(profile, custody), profile, appBundle: bundle,
      localPrincipal: nativeOwner, verifyPublisher, protectedStorage: safeStorage,
      tartExecutable: async (_vmId, live, signal) => { if (signal.aborted) throw rejected(); await live(); const result = await verifyTart(); await live(); return result; },
      progress: () => undefined, signal: cancellation.signal }, candidate, custody);
    ceiling = setTimeout(interrupt, 1800000);
    qualificationPhase('consumer-create', 'consumer.create');
    const created = await consumer.create();
    if (!consumer.capacity || capacityFailed) throw rejected();
    qualificationPhase('consumer-status', 'consumer.current');
    const status = await consumer.current();
    if (status?.factoryCheckpoint !== 'desktop-verified') throw rejected();
    qualificationPhase('runtime-handoff', 'consumer.runtimeHandoff');
    const capability = await consumer.runtimeHandoff();
    if (!capability || capability.vmId !== created.vmId || capability.restoreId !== created.restoreId ||
        !sameLocalOsSession(capability.owner, initialOwner)) throw rejected();
    stopOriginal = () => capability.stopOriginal();
    await capability.assertLive();
    qualificationPhase('checkpoint-read', 'Custody.small');
    const checkpoint = path.join(profile, 'customer-mac-factory-v1', created.restoreId, 'first-desktop.json');
    const checkpointRaw = await custody.small(checkpoint, 65536);
    const checkpointSha256 = await custody.hash(checkpoint, 65536);
    qualificationPhase('checkpoint-bind', 'checkDesktopContract');
    if (checkpointSha256 !== capability.provenance.checkpointSha256) throw rejected();
    checkCustomerMacDesktopContract(parseFactoryJson(checkpointRaw), 'checkpoint');
    const observed = parseFactoryJson(checkpointRaw) as { binding?: { vmId?: string }; runtimeReady?: unknown; modelAccountsCopied?: unknown; distributionEligible?: unknown };
    if (observed.binding?.vmId !== created.vmId || observed.runtimeReady !== false || observed.modelAccountsCopied !== false || observed.distributionEligible !== false) throw rejected();
    await nativeOwner(); await verifyPublisher(); await capability.assertLive();
    await assessPublisher(); await capability.assertLive();
    const result = { kind: 'aglit-customer-mac-factory-qualification-observation-v1', status: 'native-first-desktop-observed',
      inputSha256, archiveSha256: material.archive.sha256, checkpointSha256,
      vmId: created.vmId, restoreId: created.restoreId, runtimeReady: false, modelAccountsCopied: false, distributionEligible: false };
    qualificationPhase('observation-write', 'main');
    const output = await physicalFs.promises.open(path.join(candidate, 'qualification-observation.json'), physicalFs.constants.O_WRONLY | physicalFs.constants.O_CREAT | physicalFs.constants.O_EXCL | physicalFs.constants.O_NOFOLLOW, 0o600);
    const observationBytes = JSON.stringify(result) + '\n';
    try { await output.writeFile(observationBytes); await output.sync(); } finally { await output.close(); }
    await custody.sync(candidate);
    completed = { candidate, observationSha256: createHash('sha256').update(observationBytes).digest('hex') }; ok = true;
  } catch (error) { reportQualificationFailure(error); process.stderr.write('Native factory qualification stopped; the original candidate is preserved.\n'); }
  finally {
    clearTimeout(ceiling);
    if (consumer) {
      qualificationPhase('cleanup-owned-vm', stopOriginal ? 'capability.stopOriginal' : 'consumer.cancelOwnedSetup');
      try { if (stopOriginal) await stopOriginal(); else if (!await consumer.cancelOwnedSetup()) {
        reportQualificationFailure(rejected('cleanup'), 'cleanup'); ok = false;
      } }
      catch (error) { reportQualificationFailure(error, 'cleanup'); ok = false; }
      qualificationPhase('cleanup-consumer', 'consumer.dispose');
      try { consumer.dispose(); } catch (error) { reportQualificationFailure(error, 'cleanup'); ok = false; }
    }
    // Keep the floor watch through exact-owned shutdown, then settle its last
    // sample before deciding whether a completion record can be written.
    clearInterval(floorWatch); await floorTail;
    try { await finalCapacityCheck?.(); } catch (error) { capacityFailed = true; reportQualificationFailure(error); }
    if (capacityFailed || finalRawBytes === undefined || !consumer?.capacity) ok = false;
    cancellation.abort(); qualificationPhase('cleanup-custody', 'Custody.close');
    try { await custody.close(); } catch (error) { reportQualificationFailure(error, 'cleanup'); ok = false; }
    // First-desktop evidence is retained even if cleanup fails. Only a separate
    // marker written after every cleanup gate may admit publication.
    if (ok && completed) {
      const finalCustody = new Custody();
      try {
        assertRuntime(); await finalCustody.directory(completed.candidate, true);
        if (await finalCustody.hash(path.join(completed.candidate, 'qualification-observation.json'), 65536, true) !== completed.observationSha256) throw rejected('cleanup');
        qualificationPhase('observation-write', 'main');
        const output = await physicalFs.promises.open(path.join(completed.candidate, 'qualification-completion.json'),
          physicalFs.constants.O_WRONLY | physicalFs.constants.O_CREAT | physicalFs.constants.O_EXCL | physicalFs.constants.O_NOFOLLOW, 0o600);
        try {
          await output.writeFile(JSON.stringify({ kind: 'aglit-customer-mac-factory-qualification-completion-v2',
            status: 'native-qualification-closed', observationSha256: completed.observationSha256,
            capacity: { ...consumer!.capacity!, observedRawBytes: finalRawBytes! },
            runtimeReady: false, modelAccountsCopied: false, distributionEligible: false }) + '\n');
          await output.sync();
        } finally { await output.close(); }
        await finalCustody.sync(completed.candidate);
      } catch (error) { reportQualificationFailure(error, 'cleanup'); ok = false; }
      finally { try { await finalCustody.close(); } catch (error) { reportQualificationFailure(error, 'cleanup'); ok = false; } }
    }
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    qualificationPhase('finished', 'main');
    app.exit(ok ? 0 : 1);
  }
}
void main();
