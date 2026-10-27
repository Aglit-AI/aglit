import fs from 'node:fs/promises';
import { constants, type Stats, type BigIntStats } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { parseReceipt, type ReleaseReceipt } from '../../../../../../scripts/deploy/github-package-contract.cjs';
import { createPublicReleaseSelection } from '../../../../../../scripts/deploy/public-release-selection.cjs';

let selectionRoot: string | undefined;
const selectedRepository = createPublicReleaseSelection('desktop-app', process.env.AGLIT_PUBLIC_RELEASE_URL, () => {
  if (!selectionRoot) throw Error('Original update profile required');
  return selectionRoot;
});

export type PublicDesktopUpdate = { archivePath: string; receipt: ReleaseReceipt };
export type PublicDesktopBuild = { appPath: string; sourceCommit: string; version: string; fingerprint: string; archiveSha256: string };
type PublicDesktopStageCustody = {directory:string;directoryIdentity:string;parent:string;parentIdentity:string;payloadRoot:string;payloadIdentity:string;unpublishedRetirementAllowed:boolean};
type PreparedStage = {custody:PublicDesktopStageCustody;profileRoot:string;state:'available'|'consuming'|'consumed';windowsWorker?:{manifestSha256:string;path:string;bytes:number;sha256:string}};
const preparedStages=new WeakMap<PublicDesktopBuild,PreparedStage>();
type WindowsWorkerAdmission = {appPath:string;rootIdentity:string;manifestSha256:string;worker:{path:string;bytes:number;sha256:string}};
// These capabilities originate in a fresh verified public ZIP, never persisted claims.
const windowsWorkers=new WeakMap<PublicDesktopBuild,WindowsWorkerAdmission>();
const stageIdentity=(s:BigIntStats):string=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.birthtimeNs].join(':');
type Preparation = { worker: Worker; cancelled: Int32Array; promise: Promise<unknown> };
let preparation: Preparation | undefined;
let preparationRequests = 0;
let initialBaselineRequests = 0;
let preparationsClosed = false;
let workerManifest: { sha256: string; bytes: number } | undefined;
const rejectedInitialBaselines = new Set<string>();
const fileStamp = (s: Stats): string => [s.dev, s.ino, s.uid, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');
// Source-owned bootstrap only: compile the exact admitted buffer, preserving its
// packaged filename and module resolution. Never reopen a mutable entry path.
const workerBootstrap = `import { createRequire } from 'node:module';
import { workerData } from 'node:worker_threads';
const require = createRequire(workerData.entryFilename);
const Module = require('node:module');
const entry = new Module(workerData.entryFilename);
entry.filename = workerData.entryFilename;
entry.paths = Module._nodeModulePaths(require('node:path').dirname(entry.filename));
entry._compile(Buffer.from(workerData.entryBytes).toString('utf8'), entry.filename);`;

/** Bind this service module to its own admitted packaged artifact directory.
 * A preserving service adoption may use a new worker without replacing the
 * already-loaded native wrapper/storage. Never borrow that old owner's cache. */
export function bindPublicDesktopActivationManifest(artifactRoot: string, files: Array<{ path: string; sha256: string; bytes: number }>): void {
  const canonical = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (canonical(path.resolve(artifactRoot)) !== canonical(path.resolve(__dirname, '..'))) throw Error('Activation worker service root differs');
  const records = files.filter(file => file.path === 'electron/public-desktop-activation-worker.js');
  const expected = records[0];
  if (records.length !== 1 || !/^[a-f0-9]{64}$/.test(expected.sha256) || !Number.isSafeInteger(expected.bytes) ||
      expected.bytes < 1 || expected.bytes > 2 * 1024 * 1024 ||
      workerManifest && (workerManifest.sha256 !== expected.sha256 || workerManifest.bytes !== expected.bytes)) {
    throw Error('Activation worker requires its admitted service manifest');
  }
  workerManifest = { sha256: expected.sha256, bytes: expected.bytes };
}

/** Native supervisor only. The listener does no ZIP copy, hashing, extraction,
 * signing or Windows full-bundle verification. Only its fixed manifested worker
 * can prepare the exact public artifact in this original profile. */
export async function preparePublicDesktopActivation(input: PublicDesktopUpdate, profileRoot: string): Promise<PublicDesktopBuild> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== 'archivePath,receipt' ||
      typeof input.archivePath !== 'string' || typeof profileRoot !== 'string' || !path.isAbsolute(profileRoot)) {
    throw Error('Closed public Desktop activation required');
  }
  const receipt = parseReceipt(input.receipt);
  const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null;
  if (receipt.package !== 'desktop-app' || receipt.platform !== platform || process.arch !== (platform === 'mac' ? 'arm64' : 'x64')) {
    throw Error('Native Desktop public platform required');
  }
  const canonical = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (canonical(await fs.realpath(profileRoot)) !== canonical(path.resolve(profileRoot))) throw Error('Original update profile required');
  if (selectionRoot && selectionRoot !== profileRoot) throw Error('Original update profile changed');
  selectionRoot ??= profileRoot;
  const repository = selectedRepository();
  const admitted = path.resolve(profileRoot, 'deploy', 'managed-updates');
  const archive = path.resolve(input.archivePath);
  if (!canonical(archive).startsWith(canonical(admitted) + path.sep) ||
      canonical(await fs.realpath(archive)) !== canonical(archive)) throw Error('Public ZIP must remain in the original profile');

  let pendingBuild:PublicDesktopBuild|undefined;
  try{return await runPreparation({ mode: 'update', update: { archivePath: archive, receipt }, profileRoot, repository }, message => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw Error('Invalid worker result');
    const value = message as Record<string, unknown>;
    if (Object.keys(value).sort().join(',') !== 'appPath,archiveSha256,fingerprint,sourceCommit,stageCustody,version,windowsWorker' ||
        typeof value.appPath !== 'string' || !path.isAbsolute(value.appPath) ||
        !canonical(value.appPath).startsWith(canonical(admitted) + path.sep + 'native-activation-') ||
        value.sourceCommit !== receipt.sourceCommit || value.version !== receipt.version ||
        value.archiveSha256 !== receipt.assets[platform === 'mac' ? 1 : 2].sha256 ||
        typeof value.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.fingerprint)) throw Error('Invalid worker result');
    const stage=value.stageCustody as PublicDesktopStageCustody;
    if(!stage||Object.keys(stage).sort().join(',')!=='directory,directoryIdentity,parent,parentIdentity,payloadIdentity,payloadRoot,unpublishedRetirementAllowed'||
        Object.entries(stage).some(([key,field])=>typeof field!==(key==='unpublishedRetirementAllowed'?'boolean':'string'))||stage.parent!==admitted||path.dirname(stage.directory)!==admitted||
        !/^native-activation-[A-Za-z0-9]{6}$/.test(path.basename(stage.directory))||
        (!canonical(stage.payloadRoot).startsWith(canonical(path.join(stage.directory,'app'))+path.sep)&&canonical(stage.payloadRoot)!==canonical(path.join(stage.directory,'app')))||
        canonical(platform==='mac'?stage.payloadRoot:path.join(stage.payloadRoot,'Aglit AI.exe'))!==canonical(value.appPath as string)||
        [stage.directoryIdentity,stage.parentIdentity,stage.payloadIdentity].some(stamp=>!/^\d+(?::\d+){5}$/.test(stamp)))throw Error('Original native preparation custody required');
    const build={appPath:value.appPath as string,sourceCommit:value.sourceCommit as string,version:value.version as string,fingerprint:value.fingerprint as string,archiveSha256:value.archiveSha256 as string};
    const worker=value.windowsWorker as PreparedStage['windowsWorker'];
    if(platform==='win'?(!worker||Object.keys(worker).sort().join(',')!=='bytes,manifestSha256,path,sha256'||worker.path!=='electron/customer-windows-guest-worker.js'||!Number.isSafeInteger(worker.bytes)||worker.bytes<1||worker.bytes>64*1024*1024||![worker.sha256,worker.manifestSha256].every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))):value.windowsWorker!==null)throw Error('Fixed public worker admission result required');
    preparedStages.set(build,{custody:stage,profileRoot,state:'available',...(worker?{windowsWorker:Object.freeze({...worker})}:{})});pendingBuild=build;
    return build;
  });}catch(error){if(pendingBuild)await discardPublicDesktopActivation(pendingBuild);throw error;}
}

/** Consume only the actual fresh fixed-worker result, before any generation is
 * launched. HTTP fields and historical directories cannot create this owner. */
export async function consumePublicDesktopActivation(build:PublicDesktopBuild,consume:(payloadRoot:string)=>Promise<void>,windowsDestination?:string):Promise<void>{
  const prepared=preparedStages.get(build);
  if(!prepared||prepared.state!=='available')throw Error('Original prepared public activation required');
  prepared.state='consuming';
  const canonical=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
  const stage=prepared.custody;
  try{
  for(const [name,expected]of [[stage.parent,stage.parentIdentity],[stage.directory,stage.directoryIdentity],[stage.payloadRoot,stage.payloadIdentity]]as const){
    const stat=await fs.lstat(name,{bigint:true});
    if(!stat.isDirectory()||stat.isSymbolicLink()||stageIdentity(stat)!==expected||canonical(await fs.realpath(name))!==canonical(name))throw Error('Prepared public activation custody changed');
  }
  let worker:WindowsWorkerAdmission|undefined;
  if(process.platform==='win32'&&windowsDestination){
    const destination=path.resolve(windowsDestination),generations=path.dirname(path.dirname(destination));
    if(path.basename(destination)!=='Aglit AI.exe'||path.basename(generations)!=='generations'||path.basename(path.dirname(generations))!=='.aglit-deploys')throw Error('Immutable public Windows destination required');
    const root=path.join(stage.payloadRoot,'resources','app.asar.unpacked');
    const manifest=path.join(root,'dist-electron','desktop-app','build-info.json');
    const infoBytes=await readWindowsWorkerFile(manifest,8*1024*1024);
    if(!prepared.windowsWorker||crypto.createHash('sha256').update(infoBytes).digest('hex')!==prepared.windowsWorker.manifestSha256)throw Error('Native admitted public manifest changed');
    const info=JSON.parse(infoBytes.toString('utf8'));
    if(info.dirty!==false||info.gitCommit!==build.sourceCommit||info.version!==build.version||info.fingerprint!==build.fingerprint||!Array.isArray(info.files))throw Error('Prepared public worker identity differs');
    const rows=info.files.filter((row:{path?:unknown})=>row?.path==='electron/customer-windows-guest-worker.js'),row=rows[0];
    if(rows.length!==1||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>64*1024*1024||!(/^[a-f0-9]{64}$/).test(row.sha256))throw Error('Closed public Windows worker required');
    if(row.bytes!==prepared.windowsWorker.bytes||row.sha256!==prepared.windowsWorker.sha256||row.path!==prepared.windowsWorker.path)throw Error('Native admitted public worker differs');
    const bytes=await readWindowsWorkerFile(path.join(root,'dist-electron','desktop-app',row.path),64*1024*1024);
    if(bytes.length!==row.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('Prepared public worker hash differs');
    worker={appPath:destination,rootIdentity:stage.payloadIdentity,manifestSha256:crypto.createHash('sha256').update(infoBytes).digest('hex'),worker:Object.freeze({path:row.path,bytes:row.bytes,sha256:row.sha256})};
  }
  await consume(stage.payloadRoot);
  if(worker){
    const root=path.dirname(worker.appPath),stat=await fs.lstat(root,{bigint:true});
    if(stageIdentity(stat)!==worker.rootIdentity||canonical(await fs.realpath(root))!==canonical(root))throw Error('Consumed public Windows root changed');
    windowsWorkers.set(build,Object.freeze(worker));
  }
  prepared.state='consumed';}
  catch(error){prepared.state='available';throw error;}
}

async function readWindowsWorkerFile(file:string,maximum:number):Promise<Buffer>{
  const before=await fs.lstat(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||
    (await fs.realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('Held public Windows worker file required');
  const held=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
  try{
    if(fileStamp(await held.stat())!==fileStamp(before))throw Error('Public Windows worker changed');
    const bytes=await held.readFile();
    if(bytes.length!==before.size||fileStamp(await held.stat())!==fileStamp(before)||fileStamp(await fs.lstat(file))!==fileStamp(before))throw Error('Public Windows worker changed');
    return bytes;
  }finally{await held.close();}
}

/** Only this process's consumed public artifact can authorize selected Windows code.
 * A restart must re-admit the actual public ZIP; serialized build metadata is insufficient. */
export async function holdPublicDesktopWindowsWorker(build:PublicDesktopBuild,appPath:string):Promise<{
  root:string;source:string;files:Array<{path:string;bytes:number;sha256:string}>;assertCurrent():void;close():Promise<void>;
}>{
  const admission=windowsWorkers.get(build);
  if(process.platform!=='win32'||!admission||appPath!==admission.appPath)throw Error('Fresh consumed public Windows artifact required');
  const appRoot=path.dirname(appPath),root=path.join(appRoot,'resources','app.asar.unpacked');
  const manifest=path.join(root,'dist-electron','desktop-app','build-info.json'),worker=path.join(root,'dist-electron','desktop-app',admission.worker.path);
  const native=await require('../deploy/runtime-release-windows-custody.cjs').holdPublicFiles(appRoot,[appPath,manifest,worker]);
  try{
    native.assertCurrent();
    if(stageIdentity(await fs.lstat(appRoot,{bigint:true}))!==admission.rootIdentity||crypto.createHash('sha256').update(await readWindowsWorkerFile(manifest,8*1024*1024)).digest('hex')!==admission.manifestSha256)throw Error('Consumed public Windows artifact changed');
    native.assertCurrent();
    return {root,source:build.sourceCommit,files:[admission.worker],assertCurrent:()=>native.assertCurrent(),close:()=>native.close()};
  }catch(error){await native.close();throw error;}
}

/** Cold reattachment never upgrades persisted claims into authority. The fixed
 * native worker fetches the real public release and compares the whole installed tree. */
export async function readmitPublicDesktopWindowsWorker(profileRoot:string,expected:PublicDesktopBuild):Promise<PublicDesktopBuild>{
  if(process.platform!=='win32'||typeof profileRoot!=='string'||!path.win32.isAbsolute(profileRoot)||!expected||Object.keys(expected).sort().join(',')!=='appPath,archiveSha256,fingerprint,sourceCommit,version'||
    typeof expected.appPath!=='string'||!(/^[A-Za-z]:\\/).test(expected.appPath)||typeof expected.version!=='string'||!/^\d+\.\d+\.\d+$/.test(expected.version)||
    !/^[a-f0-9]{40}$/.test(expected.sourceCommit)||![expected.fingerprint,expected.archiveSha256].every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash)))throw Error('Closed selected public Windows identity required');
  if(selectionRoot&&selectionRoot!==profileRoot)throw Error('Original public update profile changed');
  selectionRoot??=profileRoot;
  return runPreparation({mode:'readmit-windows-worker',profileRoot,repository:selectedRepository(),expected},message=>{
    if(!message||typeof message!=='object'||Array.isArray(message))throw Error('Fresh public Windows proof required');
    const value=message as Record<string,unknown>,worker=value.worker as {path:string;bytes:number;sha256:string}|undefined;
    if(Object.keys(value).sort().join(',')!=='appPath,archiveSha256,fingerprint,manifestSha256,rootIdentity,sourceCommit,version,worker'||
      Object.entries(expected).some(([key,claim])=>value[key]!==claim)||typeof value.rootIdentity!=='string'||!/^\d+(?::\d+){5}$/.test(value.rootIdentity)||
      typeof value.manifestSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.manifestSha256)||!worker||Object.keys(worker).sort().join(',')!=='bytes,path,sha256'||
      worker.path!=='electron/customer-windows-guest-worker.js'||!Number.isSafeInteger(worker.bytes)||worker.bytes<1||worker.bytes>64*1024*1024||typeof worker.sha256!=='string'||!/^[a-f0-9]{64}$/.test(worker.sha256))throw Error('Native public Windows proof differs');
    const build=Object.freeze({...expected});
    windowsWorkers.set(build,Object.freeze({appPath:build.appPath,rootIdentity:value.rootIdentity,manifestSha256:value.manifestSha256,worker:Object.freeze({...worker})}));
    return build;
  });
}

/** Request-local finally only, after consumer I/O closes. The fixed worker
 * handles its own fresh unlaunched stage; it never selects a generation/App. */
export async function discardPublicDesktopActivation(build:PublicDesktopBuild):Promise<void>{
  const prepared=preparedStages.get(build);
  if(!prepared||prepared.state==='consuming')return;
  try{
    await runPreparation({mode:'discard-preparation',profileRoot:prepared.profileRoot,repository:selectedRepository(),stage:prepared.custody,consumed:prepared.state==='consumed'},message=>{
      if(!message||typeof message!=='object'||Object.keys(message).join(',')!=='discarded'||(message as {discarded?:unknown}).discarded!==true)throw Error('Original preparation cleanup unavailable');
      return true;
    });
    preparedStages.delete(build);
  }catch{console.warn('[AutoUpdater] Prepared native stage cleanup deferred.');}
}

export async function qualifyInitialWindowsDesktopBaseline(profileRoot: string, expected: { sourceCommit: string; fingerprint: string }): Promise<void> {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !path.isAbsolute(profileRoot) ||
      !/^[a-f0-9]{40}$/.test(expected.sourceCommit) || !/^[a-f0-9]{64}$/.test(expected.fingerprint)) throw Error('Original Windows baseline required');
  initialBaselineRequests++;
  try {
  if ((await fs.realpath(profileRoot)).toLowerCase() !== path.resolve(profileRoot).toLowerCase()) throw Error('Original Windows profile required');
  if (selectionRoot && selectionRoot !== profileRoot) throw Error('Original update profile changed');
  selectionRoot ??= profileRoot;
  const key = `${expected.sourceCommit}:${expected.fingerprint}`;
  if (rejectedInitialBaselines.has(key)) throw Error('Initial public baseline byte mismatch remains pending');
  try { await runPreparation({ mode: 'initial-windows-baseline', profileRoot, repository: selectedRepository(), expected }, message => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw Error('Invalid baseline proof');
    const value = message as Record<string, unknown>;
    if (Object.keys(value).join(',') === 'failure' && value.failure === 'initial_public_baseline_mismatch') {
      throw Object.assign(Error('Initial public baseline bytes differ'), { code: 'initial_public_baseline_mismatch' });
    }
    if (Object.keys(value).sort().join(',') !== 'fingerprint,kind,sourceCommit' ||
        !['signed', 'public-unsigned'].includes(value.kind as string) ||
        value.sourceCommit !== expected.sourceCommit || value.fingerprint !== expected.fingerprint) throw Error('Original baseline proof differs');
    return true;
  }); } catch (error) {
    if ((error as { code?: unknown })?.code === 'initial_public_baseline_mismatch') rejectedInitialBaselines.add(key);
    throw error;
  }
  } finally { initialBaselineRequests--; }
}

async function runPreparation<T>(data: Record<string, unknown>, validate: (message: unknown) => T): Promise<T> {
  if (preparationsClosed) throw Error('Native Desktop preparation owner closed');
  preparationRequests++;
  try {
  const canonical = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const workerPath = path.join(__dirname, 'public-desktop-activation-worker.js');
  const expected = workerManifest;
  const stat = await fs.lstat(workerPath);
  if (!expected || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== expected.bytes ||
      stat.size > 2 * 1024 * 1024 || canonical(await fs.realpath(workerPath)) !== canonical(workerPath)) {
    throw Error('Fixed native Desktop activation worker required');
  }
  const handle = await fs.open(workerPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  const bytes = Buffer.alloc(expected.bytes);
  try {
    if (fileStamp(await handle.stat()) !== fileStamp(stat)) throw Error('Native worker custody changed');
    let offset = 0;
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) throw Error('Native worker bytes incomplete');
      offset += read.bytesRead;
    }
    if (fileStamp(await handle.stat()) !== fileStamp(stat) || fileStamp(await fs.lstat(workerPath)) !== fileStamp(stat)) {
      throw Error('Native worker custody changed');
    }
  } finally { await handle.close(); }
  if (bytes.length !== expected.bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== expected.sha256) {
    throw Error('Native Desktop activation worker differs from loaded manifest');
  }
  // This check and ownership assignment are synchronous after all parent I/O.
  if (preparationsClosed || preparation) throw Error('Native Desktop activation unavailable');
  const cancelled = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(workerBootstrap)), {
    workerData: { entryFilename: workerPath, entryBytes: bytes, request: { ...data, cancelled: cancelled.buffer } },
    execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
  });
  const owner: Preparation = { worker, cancelled, promise: undefined! };
  preparation = owner;
  owner.promise = new Promise<T>((resolve, reject) => {
    let result: T | undefined;
    let failure: Error | undefined;
    let nativeClosureAcknowledged = false;
    const timer = setTimeout(() => {
      Atomics.store(cancelled, 0, 1);
      try { worker.postMessage('cancel'); } catch { /* Abnormal exit stays owned below. */ }
    }, 30 * 60_000);
    timer.unref?.();
    worker.on('message', (message: unknown) => {
      try {
        if (nativeClosureAcknowledged || !message || typeof message !== 'object' || Array.isArray(message)) throw Error('Invalid preparation terminal');
        const terminal = message as Record<string, unknown>;
        if (Object.keys(terminal).sort().join(',') !== 'nativeChildrenClosed,result' || terminal.nativeChildrenClosed !== true) throw Error('Native child closure unavailable');
        nativeClosureAcknowledged = true;
        result = validate(terminal.result);
      }
      catch (error) { failure = error instanceof Error ? error : Error('Invalid native preparation result'); }
    });
    worker.once('error', () => { failure = Error('Native preparation worker failed'); });
    // A posted result is not completion: retain ownership until the worker and
    // its exact native child close. HTTP timeout never admits another attempt.
    worker.once('exit', code => {
      clearTimeout(timer);
      // Resource-limit/OOM/uncaught exits can orphan a native child. Retain the
      // unresolved occurrence and transition owner until genuine native closure
      // is established; worker exit alone never admits another attempt.
      if (!nativeClosureAcknowledged) return;
      if (preparation === owner) preparation = undefined;
      if (code === 0 && !failure && result && Atomics.load(cancelled, 0) === 0) resolve(result);
      else reject(failure || Error('Native public Desktop preparation did not complete'));
    });
  });
  return owner.promise as Promise<T>;
  } finally { preparationRequests--; }
}

export const hasPublicDesktopPreparation = (): boolean => initialBaselineRequests > 0 || preparationRequests > 0 || Boolean(preparation);

export async function closePublicDesktopActivation(): Promise<void> {
  preparationsClosed = true;
  const owner = preparation;
  if (!owner) return;
  Atomics.store(owner.cancelled, 0, 1);
  try { owner.worker.postMessage('cancel'); } catch { /* Unknown native closure remains held. */ }
  await owner.promise.catch(() => undefined);
}
