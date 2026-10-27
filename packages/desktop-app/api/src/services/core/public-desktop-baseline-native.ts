import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { isMainThread } from 'node:worker_threads';
import { parseReceipt } from '../../../../../../scripts/deploy/github-package-contract.cjs';
import { preparePublicDesktopActivationNative, discardPublicDesktopPreparationNative, nativePreparationChildrenClosed, runNative } from './public-desktop-activation-native';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';

export type PublicWindowsWorkerExpected={appPath:string;sourceCommit:string;version:string;fingerprint:string;archiveSha256:string};
export type PublicWindowsWorkerProof=PublicWindowsWorkerExpected&{rootIdentity:string;manifestSha256:string;worker:{path:string;bytes:number;sha256:string}};

const stamp = (s: fs.Stats): string => [s.dev, s.ino, s.uid, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');

/** First-open qualification only: no installed bytes, profile selection or
 * update pointers are changed. An unsigned executing app needs its full actual
 * current-version public payload; its mutable build-info is never authority. */
export async function qualifyInitialWindowsDesktopBaselineNative(profileRoot: string, repository: string,
  expected: { sourceCommit: string; fingerprint: string }, signal: AbortSignal, cancelled: Int32Array
): Promise<{ kind: 'signed' | 'public-unsigned'; sourceCommit: string; fingerprint: string }> {
  return qualifyWindowsDesktopBaselineNative(profileRoot,repository,expected,signal,cancelled);
}

/** A serialized generation tuple selects a public version; only fresh native
 * public ZIP verification and full installed-tree equality authorize its worker. */
export async function readmitPublicWindowsDesktopWorkerNative(profileRoot:string,repository:string,
  selected:PublicWindowsWorkerExpected,signal:AbortSignal,cancelled:Int32Array):Promise<PublicWindowsWorkerProof>{
  if(!selected||Object.keys(selected).sort().join(',')!=='appPath,archiveSha256,fingerprint,sourceCommit,version'||
    typeof selected.appPath!=='string'||!path.win32.isAbsolute(selected.appPath)||typeof selected.version!=='string'||!/^\d+\.\d+\.\d+$/.test(selected.version)||
    typeof selected.archiveSha256!=='string'||!/^[a-f0-9]{64}$/.test(selected.archiveSha256))throw Error('Closed selected public Windows worker required');
  const result=await qualifyWindowsDesktopBaselineNative(profileRoot,repository,{sourceCommit:selected.sourceCommit,fingerprint:selected.fingerprint},signal,cancelled,selected);
  if(!result.worker)throw Error('Fresh public Windows worker proof unavailable');
  return result.worker;
}

async function qualifyWindowsDesktopBaselineNative(profileRoot: string, repository: string,
  expected: { sourceCommit: string; fingerprint: string }, signal: AbortSignal, cancelled: Int32Array,
  selected?:PublicWindowsWorkerExpected
): Promise<{ kind: 'signed' | 'public-unsigned'; sourceCommit: string; fingerprint: string;worker?:PublicWindowsWorkerProof }> {
  if (isMainThread || process.platform !== 'win32' || process.arch !== 'x64' ||
      !expected || Object.keys(expected).sort().join(',') !== 'fingerprint,sourceCommit' ||
      typeof expected.sourceCommit !== 'string' || typeof expected.fingerprint !== 'string' ||
      !/^[a-f0-9]{40}$/.test(expected.sourceCommit) || !/^[a-f0-9]{64}$/.test(expected.fingerprint) ||
      !/^https:\/\/github\.com\/Aglit-AI\/desktop-app-release(?:-canary)?$/.test(repository)) throw Error('Original Windows baseline required');
  const running = () => { signal.throwIfAborted(); if (Atomics.load(cancelled, 0)) throw Error('Baseline qualification cancelled'); };
  let owner:ReturnType<typeof readCustomerGuestLocalOwner>=null;
  if(selected){
    owner=readCustomerGuestLocalOwner(profileRoot);
    if(owner?.kind!=='customer-windows-local-guest-owner-v1')throw Error('Original selected Windows Guest owner required');
    const original=path.resolve(process.execPath),marker=path.sep+'.aglit-deploys'+path.sep,index=original.indexOf(marker);
    const generations=path.join(index>=0?original.slice(0,index):path.dirname(original),'.aglit-deploys','generations');
    const relative=path.relative(generations,selected.appPath);
    if(relative.startsWith('..')||path.isAbsolute(relative)||relative.split(path.sep).length!==2||path.basename(selected.appPath)!=='Aglit AI.exe'||
      !/^[A-Za-z0-9._-]{1,128}$/.test(relative.split(path.sep)[0])||fs.realpathSync(selected.appPath).toLowerCase()!==selected.appPath.toLowerCase())throw Error('Original immutable selected Windows generation required');
  }
  const executable = selected?selected.appPath:fs.realpathSync(process.execPath), root = path.dirname(executable);
  const original = fs.lstatSync(executable);
  const infoPath = path.join(root, 'resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'build-info.json');
  if (fs.lstatSync(infoPath).size > 10 * 1024 * 1024) throw Error('Bounded original baseline identity required');
  const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
  if (info.dirty !== false || info.gitCommit !== expected.sourceCommit || info.fingerprint !== expected.fingerprint ||
      typeof info.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(info.version)) throw Error('Original baseline identity differs');
  running();
  const signature = await runNative('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(
    "$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_INITIAL_DESKTOP_EXECUTABLE;if($s.Status -eq 'NotSigned'){'unsigned'}elseif($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '(?:^|,\\s*)CN=Aglit AI(?:,|$)'){'signed'}else{throw 'Original Windows publisher invalid'}",
    'utf16le').toString('base64')], signal, 30_000, { ...process.env, AGLIT_INITIAL_DESKTOP_EXECUTABLE: executable });
  running();
  if (stamp(fs.lstatSync(executable)) !== stamp(original)) throw Error('Executing baseline changed during signature verification');
  if (!selected&&signature.trim() === 'signed') return { kind: 'signed', ...expected };
  if (!['signed','unsigned'].includes(signature.trim())) throw Error('Original Windows publisher unknown');

  const response = await fetch(`${repository}/releases/download/v${info.version}/github-release-win.json`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), redirect: 'follow',
  });
  if (!response.ok || !response.body) throw Error('Current public baseline unavailable');
  const chunks: Buffer[] = []; let receiptBytes = 0;
  for await (const chunk of response.body as any) {
    running(); receiptBytes += chunk.length;
    if (receiptBytes > 65_536) throw Error('Current public baseline receipt exceeded bound');
    chunks.push(Buffer.from(chunk));
  }
  const receipt = parseReceipt(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (receipt.package !== 'desktop-app' || receipt.platform !== 'win' || receipt.version !== info.version ||
      receipt.sourceCommit !== expected.sourceCommit || (!selected&&receipt.windowsSigningPolicy !== 'unsigned-user-accepted') ||
      selected&&(receipt.version!==selected.version||receipt.assets[2].sha256!==selected.archiveSha256)) {
    throw Error('Current public unsigned baseline not admitted');
  }
  const asset = receipt.assets[2];
  const admitted = path.join(profileRoot, 'deploy', 'managed-updates');
  if (fs.realpathSync(profileRoot).toLowerCase() !== path.resolve(profileRoot).toLowerCase()) throw Error('Original baseline profile required');
  fs.mkdirSync(admitted, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(admitted).toLowerCase() !== path.resolve(admitted).toLowerCase()) throw Error('Original baseline staging required');
  const capacity = fs.statfsSync(admitted);
  // Retain ten GiB after the two exact ZIPs and the bounded eight-GiB expansion.
  if (capacity.bavail * capacity.bsize < 18 * 1024 ** 3 + 2 * asset.size) throw Error('Current public baseline capacity unavailable');
  running();
  const parentIdentity = (s:fs.BigIntStats):string => [s.dev,s.ino,s.uid,s.gid,s.mode,s.birthtimeNs].join(':');
  const downloadStamp = (s:fs.BigIntStats):string => [parentIdentity(s),s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
  const ownedParent = fs.lstatSync(admitted,{bigint:true});
  const directory = fs.mkdtempSync(path.join(admitted, 'initial-baseline-'));
  const archivePath = path.join(directory, asset.name);
  const ownedDirectory = fs.lstatSync(directory,{bigint:true});
  let archiveFd:number|undefined,ownedArchive:fs.BigIntStats|undefined;
  let admittedBuild:Awaited<ReturnType<typeof preparePublicDesktopActivationNative>>|undefined;
  try {
  // Establish exclusive original custody before network or writes can fail.
  archiveFd=fs.openSync(archivePath,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);
  ownedArchive=fs.fstatSync(archiveFd,{bigint:true});
  if(!ownedArchive.isFile()||ownedArchive.nlink!==1n||ownedArchive.size!==0n)throw Error('Fresh initial baseline ZIP required');
  const download = await fetch(`${repository}/releases/download/v${receipt.version}/${asset.name}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]),
  });
  if (!download.ok || !download.body) throw Error('Current public baseline ZIP unavailable');
  let size = 0;
  const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
  for await(const chunk of Readable.fromWeb(download.body as any)) {
    running();const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=bytes.length;if(size>asset.size)throw Error('Current public baseline ZIP exceeded bound');
    sha256.update(bytes);sha512.update(bytes);
    let offset=0;
    while(offset<bytes.length){
      running();const count=fs.writeSync(archiveFd,bytes,offset,bytes.length-offset,null);
      if(count<=0)throw Error('Initial baseline write did not advance');
      offset+=count;const updated=fs.fstatSync(archiveFd,{bigint:true});
      if(!updated.isFile()||updated.nlink!==1n||parentIdentity(updated)!==parentIdentity(ownedArchive)||updated.size!==BigInt(size-bytes.length+offset))throw Error('Initial baseline ZIP custody changed');
      ownedArchive=updated;
    }
  }
  fs.fsyncSync(archiveFd);
  if(downloadStamp(fs.fstatSync(archiveFd,{bigint:true}))!==downloadStamp(ownedArchive))throw Error('Initial baseline ZIP changed after sync');
  if (size !== asset.size || sha256.digest('hex') !== asset.sha256 || sha512.digest('base64') !== asset.sha512) {
    throw Error('Current public baseline ZIP differs');
  }
  admittedBuild = await preparePublicDesktopActivationNative({ archivePath, receipt }, profileRoot, repository, signal, cancelled);
  try {
  if (admittedBuild.fingerprint !== expected.fingerprint) throw Error('Public baseline fingerprint differs');
  const publicRoot = path.dirname(admittedBuild.appPath);
  const full = JSON.parse(fs.readFileSync(path.join(publicRoot, 'managed-full-windows-app.json'), 'utf8'));
  if (!Array.isArray(full.files) || full.files.length < 1 || full.files.length > 50_000 ||
      full.gitCommit !== expected.sourceCommit || full.fingerprint !== expected.fingerprint) throw Error('Public baseline file closure unavailable');
  const expectedPaths = new Set(full.files.map((row: { path: string }) => row.path));
  if (expectedPaths.size !== full.files.length) throw Error('Duplicate public baseline path');
  const receiptBytes = fs.readFileSync(path.join(publicRoot, 'managed-full-windows-app.json'));
  const installedInventory = (): Map<string, string> => {
    const paths = new Map<string, string>(), seen = new Set<string>(); let entries = 0, files = 0;
    const visit = (directory: string, prefix = '') => {
      running();
      const before = fs.lstatSync(directory);
      if (!before.isDirectory() || before.isSymbolicLink() || fs.realpathSync(directory).toLowerCase() !== path.resolve(directory).toLowerCase()) throw Error('Installed baseline directory differs');
      paths.set(prefix + '/', stamp(before));
      for (const name of fs.readdirSync(directory).sort()) {
        running();
        if (++entries > 100_000 || /[\x00-\x1f\\:<>"|?*]/.test(name) || /[. ]$/.test(name) ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ||
            /^(?:\.git|\.codex|codex-home|codex-proxy-home|\.env(?:\..*)?)$/i.test(name)) throw Error('Unsafe installed baseline entry');
        const relative = prefix ? `${prefix}/${name}` : name, filename = path.join(directory, name), stat = fs.lstatSync(filename);
        if (seen.has(relative.toLowerCase()) || stat.isSymbolicLink()) throw Error('Installed baseline link or collision');
        seen.add(relative.toLowerCase());
        if (stat.isDirectory()) visit(filename, relative);
        else if (stat.isFile() && stat.nlink === 1) {
          if (++files > 50_000) throw Error('Installed baseline file bound');
          if (relative === 'managed-full-windows-app.json') {
            // Only this genuine non-code installer receipt may sit outside its
            // own file list, and only with byte equality to the admitted receipt.
            if (stat.size !== receiptBytes.length || !fs.readFileSync(filename).equals(receiptBytes) || stamp(fs.lstatSync(filename)) !== stamp(stat)) throw Error('Installed baseline receipt differs');
          } else if (!expectedPaths.has(relative)) throw Error('Undeclared installed baseline file');
          paths.set(relative, stamp(stat));
        } else throw Error('Unsupported installed baseline entry');
      }
      if (stamp(fs.lstatSync(directory)) !== stamp(before)) throw Error('Installed baseline directory changed');
    };
    visit(root);
    for (const expectedPath of expectedPaths) if (!paths.has(expectedPath as string)) throw Error('Installed baseline file missing');
    return paths;
  };
  const beforeInventory = installedInventory();
  const buffer = Buffer.alloc(128 * 1024);
  for (const row of full.files) {
    running();
    if (typeof row.path !== 'string' || /(^\/|[\\:]|(^|\/)\.{1,2}(\/|$)|\/\/)/.test(row.path) ||
        typeof row.size !== 'number' || !Number.isSafeInteger(row.size) || row.size < 0 ||
        typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) throw Error('Public baseline file closure invalid');
    const actual = path.join(root, row.path), before = fs.lstatSync(actual);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size !== row.size ||
        fs.realpathSync(actual).toLowerCase() !== path.resolve(actual).toLowerCase()) throw Error('Installed public baseline file differs');
    const fd = fs.openSync(actual, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      if (stamp(fs.fstatSync(fd)) !== stamp(before)) throw Error('Installed baseline custody changed');
      const hash = crypto.createHash('sha256'); let read, total = 0;
      while ((read = fs.readSync(fd, buffer, 0, buffer.length, null))) {
        running(); total += read; if (total > row.size) throw Error('Installed baseline exceeded public byte bound');
        hash.update(buffer.subarray(0, read));
      }
      if (total !== row.size || hash.digest('hex') !== row.sha256 || stamp(fs.fstatSync(fd)) !== stamp(before) || stamp(fs.lstatSync(actual)) !== stamp(before)) {
        throw Error('Installed public baseline bytes differ');
      }
    } finally { fs.closeSync(fd); }
  }
  const afterInventory = installedInventory();
  if (beforeInventory.size !== afterInventory.size || [...beforeInventory].some(([entry, identity]) => afterInventory.get(entry) !== identity)) {
    throw Error('Installed baseline inventory changed during qualification');
  }
  if (stamp(fs.lstatSync(executable)) !== stamp(original)) throw Error('Executing baseline changed during public qualification');
  if(selected){
    running();
    if(JSON.stringify(readCustomerGuestLocalOwner(profileRoot))!==JSON.stringify(owner)||!admittedBuild.windowsWorker)throw Error('Original selected worker owner changed');
    const stat=fs.lstatSync(root,{bigint:true}),worker=admittedBuild.windowsWorker;
    return {kind:'public-unsigned',...expected,worker:{...selected,rootIdentity:parentIdentity(stat),manifestSha256:worker.manifestSha256,worker:{path:worker.path,bytes:worker.bytes,sha256:worker.sha256}}};
  }
  return { kind: 'public-unsigned', ...expected };
  } catch (error) {
    running();
    // This exact receipt and ZIP digest already passed. Re-downloading the same
    // public payload cannot repair its installed/compiled mismatch. Keep UI
    // pending for deliberate recovery instead of accumulating identical ZIPs.
    throw Object.assign(Error('Current public baseline did not qualify'), { code: 'initial_public_baseline_mismatch' });
  }
  } finally {
    if(admittedBuild){
      try{discardPublicDesktopPreparationNative(admittedBuild.stageCustody,profileRoot,false);}
      catch{console.warn('[AutoUpdater] Initial baseline preparation cleanup deferred.');}
    }
    try {
      const currentParent=fs.lstatSync(admitted,{bigint:true}),currentDirectory=fs.lstatSync(directory,{bigint:true});
      if(!nativePreparationChildrenClosed()||!currentParent.isDirectory()||currentParent.isSymbolicLink()||
          parentIdentity(currentParent)!==parentIdentity(ownedParent)||fs.realpathSync(admitted).toLowerCase()!==path.resolve(admitted).toLowerCase()||!currentDirectory.isDirectory()||currentDirectory.isSymbolicLink()||
          parentIdentity(currentDirectory)!==parentIdentity(ownedDirectory)||fs.realpathSync(directory).toLowerCase()!==path.resolve(directory).toLowerCase())throw Error('Original initial baseline custody changed');
      if(archiveFd!==undefined){
        const held=fs.fstatSync(archiveFd,{bigint:true}),named=fs.lstatSync(archivePath,{bigint:true});
        if(!ownedArchive||!held.isFile()||held.nlink!==1n||downloadStamp(held)!==downloadStamp(ownedArchive)||downloadStamp(named)!==downloadStamp(ownedArchive))throw Error('Original initial baseline ZIP changed');
        fs.unlinkSync(archivePath);
        if(fs.fstatSync(archiveFd,{bigint:true}).nlink!==0n)throw Error('Initial baseline ZIP unlink unconfirmed');
        fs.closeSync(archiveFd);archiveFd=undefined;
      }
      // A failed exclusive open cannot authorize adopting a colliding file.
      fs.rmdirSync(directory);
    }catch{console.warn('[AutoUpdater] Initial baseline download cleanup deferred.');}
    finally{if(archiveFd!==undefined){try{fs.closeSync(archiveFd);}catch{console.warn('[AutoUpdater] Initial baseline ZIP close deferred.');}}}
  }
}
