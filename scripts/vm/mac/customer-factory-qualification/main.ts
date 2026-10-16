/** BUILD-ONLY Electron package main. Never included by the production main entry or runtime script copier. */
import { app, safeStorage } from 'electron';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CustomerMacFactoryConsumer, type CustomerMacFactoryConsumerDependencies } from '../../../../packages/desktop-app/electron/customer-mac-factory-consumer';
import { parseFactoryJson, type CustomerMacFactoryMaterial } from '../../../../packages/desktop-app/electron/customer-mac-factory-contract';
import { createCustomerLocalOsOwner, parseCustomerLocalOsPrincipal, sameLocalOsSession } from '../../../../packages/desktop-app/electron/customer-local-os-owner';
import { checkCustomerMacDesktopContract } from '../../../../packages/desktop-app/electron/customer-mac-desktop-credential-store';
import { parseCustomerMacFactoryQualificationInput } from './input';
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

/** Retained native input, archive and code custody. Never opens a caller-selected path. */
class Custody {
  private directories = new Map<string, { fd: FileHandle; stamp: fs.Stats }>();
  private files = new Map<string, { fd: FileHandle; stamp: fs.Stats }>();
  async directory(file: string, privateDirectory = false) {
    const st = await physicalFs.promises.lstat(file);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & (privateDirectory ? 0o077 : 0o022)) ||
        await physicalFs.promises.realpath(file) !== file) throw rejected();
    let held = this.directories.get(file);
    if (!held) {
      const fd = await physicalFs.promises.open(file, physicalFs.constants.O_RDONLY | physicalFs.constants.O_DIRECTORY | physicalFs.constants.O_NOFOLLOW);
      held = { fd, stamp: await fd.stat() }; this.directories.set(file, held);
    }
    const now = await held.fd.stat();
    if (now.dev !== st.dev || now.ino !== st.ino || st.dev !== held.stamp.dev || st.ino !== held.stamp.ino ||
        now.uid !== uid || now.mode !== st.mode) throw rejected();
  }
  async file(file: string, limit: number, privateFile = false) {
    const named = await physicalFs.promises.lstat(file);
    if (!named.isFile() || named.isSymbolicLink() || named.uid !== uid || named.nlink !== 1 ||
        named.size < 1 || named.size > limit || (named.mode & (privateFile ? 0o077 : 0o022)) ||
        await physicalFs.promises.realpath(file) !== file) throw rejected();
    let held = this.files.get(file);
    if (!held) {
      const fd = await physicalFs.promises.open(file, physicalFs.constants.O_RDONLY | physicalFs.constants.O_NOFOLLOW);
      held = { fd, stamp: await fd.stat() }; this.files.set(file, held);
    }
    if (!sameFile(held.stamp, named) || !sameFile(held.stamp, await held.fd.stat())) throw rejected();
    return held;
  }
  async hash(file: string, limit: number, privateFile = false) {
    const held = await this.file(file, limit, privateFile); const hash = createHash('sha256'); const chunk = Buffer.alloc(1048576);
    try {
      for (let at = 0; at < held.stamp.size;) {
        const { bytesRead } = await held.fd.read(chunk, 0, Math.min(chunk.length, held.stamp.size - at), at);
        if (!bytesRead) throw rejected(); hash.update(chunk.subarray(0, bytesRead)); at += bytesRead;
      }
      await this.file(file, limit, privateFile); return hash.digest('hex');
    } finally { chunk.fill(0); }
  }
  async small(file: string, limit: number) {
    const held = await this.file(file, limit); const bytes = Buffer.alloc(held.stamp.size);
    try {
      let at = 0; while (at < bytes.length) {
        const { bytesRead } = await held.fd.read(bytes, at, bytes.length - at, at); if (!bytesRead) throw rejected(); at += bytesRead;
      }
      await this.file(file, limit); return bytes.toString('utf8');
    } finally { bytes.fill(0); }
  }
  async stable() {
    for (const [file, held] of this.directories) {
      const named = await physicalFs.promises.lstat(file); const current = await held.fd.stat();
      if (named.dev !== held.stamp.dev || named.ino !== held.stamp.ino || current.dev !== named.dev || current.ino !== named.ino ||
          named.uid !== uid || named.mode !== held.stamp.mode || named.isSymbolicLink()) throw rejected();
    }
    for (const [file, held] of this.files) if (!sameFile(held.stamp, await held.fd.stat()) ||
        !sameFile(held.stamp, await physicalFs.promises.lstat(file))) throw rejected();
  }
  async sync(file: string) { const held = this.directories.get(file); if (!held) throw rejected(); await this.stable(); await held.fd.sync(); await this.stable(); }
  async close() { for (const h of [...this.files.values(), ...this.directories.values()]) await h.fd.close(); this.files.clear(); this.directories.clear(); }
}

/** Public native checks only; bounded output is discarded on every failure. No private stdin. */
async function native(executable: string, args: string[], signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw rejected(signal.aborted ? 'cancelled' : 'native-failure');
  const child = spawn(executable, args, { cwd: '/', stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.homedir(), USER: os.userInfo().username,
      LOGNAME: os.userInfo().username, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } });
  const output: Buffer[] = []; let bytes = 0; let failed = false; let closed = false;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const abort = () => { failed = true; if (!closed) child.kill('SIGTERM'); escalation ??= setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, 1000); };
  const completed = new Promise<number | null>(resolve => { child.once('close', code => { closed = true; resolve(code); }); });
  child.once('error', abort); for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
    bytes += chunk.length; if (bytes > 65536 || failed) { chunk.fill(0); abort(); } else output.push(chunk);
  });
  const timer = setTimeout(abort, 30000); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
  let bound: ReturnType<typeof setTimeout> | undefined;
  try {
    const code = await Promise.race([completed, new Promise<never>((_resolve, reject) => { bound = setTimeout(() => { abort(); reject(rejected(signal.aborted ? 'cancelled' : 'native-failure')); }, 35000); })]);
    if (failed || code !== 0 || signal.aborted) throw rejected(signal.aborted ? 'cancelled' : 'native-failure');
    const result = Buffer.concat(output); try { return result.toString('utf8').trim(); } finally { result.fill(0); }
  } finally {
    clearTimeout(timer); clearTimeout(bound); signal.removeEventListener('abort', abort);
    if (!closed) { abort(); await Promise.race([completed, new Promise(resolve => setTimeout(resolve, 1500))]); }
    clearTimeout(escalation); child.stdout.destroy(); child.stderr.destroy(); for (const chunk of output) chunk.fill(0);
    if (!closed) throw rejected(signal.aborted ? 'cancelled' : 'native-failure');
  }
}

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
  constructor(dependencies: CustomerMacFactoryConsumerDependencies, private readonly candidate: string, private readonly custody: Custody) { super(dependencies); }
  protected async catalog() {
    return this.admitInstalledMaterial('customer-mac-factory-qualification.json', parseCustomerMacFactoryQualificationInput);
  }
  protected async download(material: CustomerMacFactoryMaterial, target: string, live: () => Promise<void>, vmId: string) {
    const file = path.join(this.candidate, 'factory.tvm'); await live(); await this.custody.stable();
    const held = await this.custody.file(file, material.archive.bytes, true);
    if (held.stamp.size !== material.archive.bytes || await this.custody.hash(file, material.archive.bytes, true) !== material.archive.sha256) throw rejected();
    const space = await physicalFs.promises.statfs(path.dirname(target));
    // Qualification already has a verified local archive. Require an exclusive
    // APFS clone rather than allocating a second complete download. The normal
    // customer network-download reserve remains unchanged.
    if (space.bavail * space.bsize < material.image.diskBytes + 16 * 1024 ** 3 || this.deps.signal.aborted) throw rejected();
    await physicalFs.promises.copyFile(file, target,
      physicalFs.constants.COPYFILE_EXCL | physicalFs.constants.COPYFILE_FICLONE_FORCE);
    await physicalFs.promises.chmod(target, 0o600);
    const copied = await this.custody.file(target, material.archive.bytes, true);
    if (copied.stamp.size !== material.archive.bytes ||
        await this.custody.hash(target, material.archive.bytes, true) !== material.archive.sha256 ||
        this.deps.signal.aborted) throw rejected();
    await this.custody.stable(); await live(); this.deps.progress({ vmId, phase: 'Verified local qualification factory' });
  }
}

async function main() {
  qualificationPhase('runtime-entry', 'main');
  const cancellation = new AbortController(); const custody = new Custody(); let consumer: NativeQualificationConsumer | undefined;
  let stopOriginal: (() => Promise<void>) | undefined; let ok = false;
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
    let publisherCheckedAt = -Infinity;
    const verifyPublisher = async () => {
      const caller = qualificationContext();
      try {
        assertRuntime(); await custody.stable();
        if (cancellation.signal.aborted) throw rejected();
        if (performance.now() - publisherCheckedAt < 5000) return;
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
        await custody.stable(); publisherCheckedAt = performance.now();
      } catch (error) { recordQualificationFailure(error); throw error; }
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
    consumer = new NativeQualificationConsumer({ storage: privateCurrentStorage(profile, custody), profile, appBundle: bundle,
      localPrincipal: nativeOwner, verifyPublisher, protectedStorage: safeStorage,
      tartExecutable: async (_vmId, live, signal) => { if (signal.aborted) throw rejected(); await live(); const result = await verifyTart(); await live(); return result; },
      progress: () => undefined, signal: cancellation.signal }, candidate, custody);
    ceiling = setTimeout(interrupt, 1800000);
    qualificationPhase('consumer-create', 'consumer.create');
    const created = await consumer.create();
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
    const result = { kind: 'aglit-customer-mac-factory-qualification-observation-v1', status: 'native-first-desktop-observed',
      inputSha256, archiveSha256: material.archive.sha256, checkpointSha256,
      vmId: created.vmId, restoreId: created.restoreId, runtimeReady: false, modelAccountsCopied: false, distributionEligible: false };
    qualificationPhase('observation-write', 'main');
    const output = await physicalFs.promises.open(path.join(candidate, 'qualification-observation.json'), physicalFs.constants.O_WRONLY | physicalFs.constants.O_CREAT | physicalFs.constants.O_EXCL | physicalFs.constants.O_NOFOLLOW, 0o600);
    try { await output.writeFile(JSON.stringify(result) + '\n'); await output.sync(); } finally { await output.close(); }
    await custody.sync(candidate); ok = true;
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
    cancellation.abort(); qualificationPhase('cleanup-custody', 'Custody.close');
    try { await custody.close(); } catch (error) { reportQualificationFailure(error, 'cleanup'); ok = false; }
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    qualificationPhase('finished', 'main');
    app.exit(ok ? 0 : 1);
  }
}
void main();
