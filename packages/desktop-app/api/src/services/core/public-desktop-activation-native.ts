import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile,type ChildProcess} from 'node:child_process';
import {isMainThread} from 'node:worker_threads';
import {parseReceipt,type ReleaseReceipt} from '../../../../../../scripts/deploy/github-package-contract.cjs';
import {createPublicReleaseSelection} from '../../../../../../scripts/deploy/public-release-selection.cjs';
import {prepareManagedWindowsFullBundle} from '../../../../../../scripts/deploy/managed-windows-full-bundle.cjs';
import {assertDesktopUpdateAllocationCapacity,publicDesktopZipExpandedBytes} from './public-desktop-download-capacity';

let selectionRoot:string|undefined;
const selectedRepository=createPublicReleaseSelection('desktop-app',process.env.AGLIT_PUBLIC_RELEASE_URL,()=>{if(!selectionRoot)throw Error('Original update profile required');return selectionRoot;});
const nativeChildren=new Set<ChildProcess>();
export const nativePreparationChildrenClosed=():boolean=>nativeChildren.size===0;

export type PublicDesktopUpdate = {archivePath:string;receipt:ReleaseReceipt};
export type PublicDesktopBuild = {appPath:string;sourceCommit:string;version:string;fingerprint:string;archiveSha256:string};
export type PublicDesktopStageCustody = {directory:string;directoryIdentity:string;parent:string;parentIdentity:string;payloadRoot:string;payloadIdentity:string;unpublishedRetirementAllowed:boolean};
const stageIdentity=(s:fs.BigIntStats):string=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.birthtimeNs].join(':');

/** Only the fixed worker/main pair can hand back this fresh preparation. This
 * is never a scanner or authority for historical update directories. */
export function discardPublicDesktopPreparationNative(stage:PublicDesktopStageCustody,profileRoot:string,consumed:boolean):void {
  if(isMainThread||!nativePreparationChildrenClosed()||typeof consumed!=='boolean'||!stage||
      Object.keys(stage).sort().join(',')!=='directory,directoryIdentity,parent,parentIdentity,payloadIdentity,payloadRoot,unpublishedRetirementAllowed'||typeof stage.unpublishedRetirementAllowed!=='boolean')throw Error('Original unpublished preparation required');
  const canonical=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
  const parent=path.resolve(profileRoot,'deploy','managed-updates'),directory=path.resolve(stage.directory),payload=path.resolve(stage.payloadRoot);
  if(stage.parent!==parent||path.dirname(directory)!==parent||!/^native-activation-[A-Za-z0-9]{6}$/.test(path.basename(directory))||
      (!canonical(payload).startsWith(canonical(path.join(directory,'app'))+path.sep)&&canonical(payload)!==canonical(path.join(directory,'app'))))throw Error('Original preparation path changed');
  const inspectedParent=fs.lstatSync(parent,{bigint:true}),inspected=fs.lstatSync(directory,{bigint:true});
  if(!inspectedParent.isDirectory()||inspectedParent.isSymbolicLink()||!inspected.isDirectory()||inspected.isSymbolicLink()||
      stageIdentity(inspectedParent)!==stage.parentIdentity||stageIdentity(inspected)!==stage.directoryIdentity||
      canonical(fs.realpathSync(parent))!==canonical(parent)||canonical(fs.realpathSync(directory))!==canonical(directory))throw Error('Original preparation custody changed');
  const diskFs:typeof fs=process.versions.electron?require('original-fs'):fs;
  if(!consumed){
    if(!stage.unpublishedRetirementAllowed)throw Error('Unknown copied ZIP remains protected');
    const payloadStat=fs.lstatSync(payload,{bigint:true});
    if(!payloadStat.isDirectory()||payloadStat.isSymbolicLink()||stageIdentity(payloadStat)!==stage.payloadIdentity||canonical(fs.realpathSync(payload))!==canonical(payload))throw Error('Unpublished preparation payload changed');
    // This source-owned preparation has never been launched. The supervisor
    // runs only its distinct generation/canonical destination after handoff.
    diskFs.rmSync(directory,{recursive:true,force:false});
  }else{
    // Successful consumption moved the original payload. Only empty wrappers
    // can be retired here; a recreated or unknown source is never removed.
    let wrapper=path.dirname(payload);
    while(wrapper!==directory&&canonical(wrapper).startsWith(canonical(directory)+path.sep)){
      diskFs.rmdirSync(wrapper);wrapper=path.dirname(wrapper);
    }
    diskFs.rmdirSync(directory);
  }
}

/** Native supervisor only. Re-read the actual public receipt and extract its exact
 * ZIP in the original profile; caller-supplied app paths are never admission. */
export async function preparePublicDesktopActivationNative(input:PublicDesktopUpdate,profileRoot:string,repositoryExpected:string,signal:AbortSignal,cancelled:Int32Array):Promise<PublicDesktopBuild&{stageCustody:PublicDesktopStageCustody;windowsWorker:{manifestSha256:string;path:string;bytes:number;sha256:string}|null}> {
  if(isMainThread)throw Error('Native artifact preparation requires the fixed worker');
  const assertRunning=()=>{if(Atomics.load(cancelled,0)!==0)throw Error('Native preparation cancelled');signal.throwIfAborted();};
  assertRunning();
  if(!input||Object.keys(input).sort().join(',')!=='archivePath,receipt')throw Error('Closed public Desktop activation required');
  const receipt=parseReceipt(input.receipt),platform=process.platform==='darwin'?'mac':process.platform==='win32'?'win':null;
  if(receipt.package!=='desktop-app'||receipt.platform!==platform||process.arch!==(platform==='mac'?'arm64':'x64'))throw Error('Native Desktop public platform required');
  if(selectionRoot && selectionRoot!==profileRoot)throw Error('Original update profile changed');
  selectionRoot??=profileRoot;const repository=selectedRepository();if(repository!==repositoryExpected)throw Error('Original public channel changed');
  const response=await fetch(repository+'/releases/download/v'+receipt.version+'/github-release-'+platform+'.json',{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});
  if(!response.ok||!response.body)throw Error('Actual public Desktop receipt unavailable');
  const chunks:Buffer[]=[];let size=0;for await(const chunk of response.body as any){size+=chunk.length;if(size>65536)throw Error('Bounded public Desktop receipt required');chunks.push(Buffer.from(chunk));}
  if(JSON.stringify(parseReceipt(JSON.parse(Buffer.concat(chunks).toString('utf8'))))!==JSON.stringify(receipt))throw Error('Actual public Desktop receipt changed');
  const canonical=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
  const admitted=path.resolve(profileRoot,'deploy','managed-updates'),archive=path.resolve(input.archivePath);
  if(!canonical(archive).startsWith(canonical(admitted)+path.sep)||canonical(fs.realpathSync(archive))!==canonical(archive))throw Error('Public ZIP must remain in the original profile');
  const asset=receipt.assets[platform==='mac'?1:2];
  const stat=fs.lstatSync(archive,{bigint:true});if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n||stat.size!==BigInt(asset.size))throw Error('Actual public ZIP required');
  const originalStageParent=fs.lstatSync(admitted,{bigint:true});
  assertDesktopUpdateAllocationCapacity(profileRoot,asset.size,'archive copy');
  const directory=fs.mkdtempSync(path.join(admitted,'native-activation-')),zip=path.join(directory,'release.zip'),extracted=path.join(directory,'app');
  const originalStageIdentity=stageIdentity(fs.lstatSync(directory,{bigint:true}));
  const identity=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].join(':');
  const parentIdentity=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.birthtimeNs].join(':');
  const ownedDirectory=fs.lstatSync(directory,{bigint:true});
  let fd:number|undefined,copiedZip:fs.BigIntStats|undefined,returnedApp=false,cleanupDeferred=false,returnedStage:PublicDesktopStageCustody|undefined;
  try {
    assertRunning();
    // Establish custody before copying, including partial writes on a full disk.
    fd=fs.openSync(zip,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);
    copiedZip=fs.fstatSync(fd,{bigint:true});
    if(!copiedZip.isFile()||copiedZip.nlink!==1n||copiedZip.size!==0n)throw Error('Fresh copied public ZIP required');
    const input=fs.openSync(archive,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try {
      if(identity(fs.fstatSync(input,{bigint:true}))!==identity(stat))throw Error('Public ZIP changed before copying');
      const buffer=Buffer.alloc(128*1024);let count,total=0;
      while((count=fs.readSync(input,buffer,0,buffer.length,null))){
        assertRunning();total+=count;if(total>asset.size)throw Error('Public ZIP exceeded inspected bytes');
        let written=0;
        while(written<count){
          const size=fs.writeSync(fd,buffer,written,count-written,null);
          if(size<=0)throw Error('Public ZIP copy did not advance');
          written+=size;const updated=fs.fstatSync(fd,{bigint:true});
          if(updated.size!==BigInt(total-count+written)||updated.nlink!==1n||parentIdentity(updated)!==parentIdentity(copiedZip))throw Error('Copied public ZIP changed');
          copiedZip=updated;
        }
      }
      if(total!==asset.size||identity(fs.fstatSync(input,{bigint:true}))!==identity(stat))throw Error('Public ZIP changed while copying');
      fs.fsyncSync(fd);if(identity(fs.fstatSync(fd,{bigint:true}))!==identity(copiedZip))throw Error('Copied public ZIP changed after sync');
    } finally { fs.closeSync(input); }
    const sha256=crypto.createHash('sha256'),sha512=crypto.createHash('sha512'),buffer=Buffer.alloc(128*1024);let count,total=0;
    while((count=fs.readSync(fd,buffer,0,buffer.length,total))){assertRunning();total+=count;if(total>asset.size)throw Error('Public ZIP exceeded inspected bytes');sha256.update(buffer.subarray(0,count));sha512.update(buffer.subarray(0,count));}
    if(total!==asset.size||sha256.digest('hex')!==asset.sha256||sha512.digest('base64')!==asset.sha512||identity(fs.fstatSync(fd,{bigint:true}))!==identity(copiedZip))throw Error('Public ZIP digest differs');
    const expandedBytes=publicDesktopZipExpandedBytes(fd,asset.size);
    if(identity(fs.fstatSync(fd,{bigint:true}))!==identity(copiedZip))throw Error('Public ZIP changed during allocation inventory');
    assertDesktopUpdateAllocationCapacity(profileRoot,expandedBytes,'extraction');
  fs.mkdirSync(extracted,{mode:0o700});
  let appPath:string;
  if(platform==='mac'){
    assertRunning();
    await runNative('/usr/bin/ditto',['-x','-k',zip,extracted],signal,600000);assertRunning();
    appPath=path.join(extracted,'Aglit AI.app');
    await runNative('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',appPath],signal,120000);assertRunning();
    // Desktop runs inside the VM and is distributed with its Developer ID
    // signature. Notarization belongs to the public Host installer; requiring
    // its ticket here would reject the normal signed Desktop release.
  }else{
    // Built-in .NET extraction: reject traversal, collisions and symlinks before
    // any entry is written. No credentials or arbitrary program are supplied.
    const script=String.raw`$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem;$zip=[IO.Compression.ZipFile]::OpenRead($env:AGLIT_PUBLIC_ZIP);try{$root=[IO.Path]::GetFullPath($env:AGLIT_PUBLIC_EXTRACT).TrimEnd('\')+'\';$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);[long]$size=0;if($zip.Entries.Count -gt 100000){throw 'Archive inventory bound'};foreach($e in $zip.Entries){$name=$e.FullName.Replace('\','/');$parts=$name.TrimEnd('/').Split('/');if(!$name -or $name.StartsWith('/') -or $parts -contains '..' -or $parts -contains '.' -or $name.Contains(':') -or !$seen.Add($name) -or (($e.ExternalAttributes -shr 16) -band 61440) -eq 40960){throw 'Unsafe public ZIP entry'};$target=[IO.Path]::GetFullPath((Join-Path $root $name));if(!$target.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)){throw 'Public ZIP path escaped'};$size+=$e.Length;if($size -gt 8GB){throw 'Expanded public ZIP bound'}}}finally{$zip.Dispose()};[IO.Compression.ZipFile]::ExtractToDirectory($env:AGLIT_PUBLIC_ZIP,$env:AGLIT_PUBLIC_EXTRACT)`;
    await runNative('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],signal,600000,{...process.env,AGLIT_PUBLIC_ZIP:zip,AGLIT_PUBLIC_EXTRACT:extracted});assertRunning();
    appPath=prepareManagedWindowsFullBundle(extracted,receipt.sourceCommit,{sharedInstallerSha256:asset.sha256,allowUnsignedWindows:receipt.windowsSigningPolicy==='unsigned-user-accepted'}).sourceApp;
    assertRunning();
    const signature=String.raw`$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_PUBLIC_EXECUTABLE;if($env:AGLIT_PUBLIC_UNSIGNED -eq '1'){if($s.Status -notin @('Valid','NotSigned')){throw 'Invalid native signature'}}elseif($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=Aglit AI(?:,|$)'){throw 'Aglit Windows publisher required'}`;
    await runNative('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(signature,'utf16le').toString('base64')],signal,15000,{...process.env,AGLIT_PUBLIC_EXECUTABLE:path.join(appPath,'Aglit AI.exe'),AGLIT_PUBLIC_UNSIGNED:receipt.windowsSigningPolicy==='unsigned-user-accepted'?'1':'0'});assertRunning();
  }
  assertRunning();const buildInfoBytes=fs.readFileSync(path.join(appPath,...(platform==='mac'?['Contents','Resources']:['resources']),'app.asar.unpacked','dist-electron','desktop-app','build-info.json'));
  const info=JSON.parse(buildInfoBytes.toString('utf8'));
  if(info.gitCommit!==receipt.sourceCommit||info.version!==receipt.version||info.dirty!==false||!/^[a-f0-9]{64}$/.test(info.fingerprint))throw Error('Exact public staged build identity required');
  let windowsWorker:{manifestSha256:string;path:string;bytes:number;sha256:string}|null=null;
  if(platform==='win'){
    const rows=Array.isArray(info.files)?info.files.filter((row:{path?:unknown})=>row?.path==='electron/customer-windows-guest-worker.js'):[],row=rows[0];
    if(rows.length!==1||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>64*1024*1024||!(/^[a-f0-9]{64}$/).test(row.sha256))throw Error('Manifested public Windows worker required');
    const file=path.join(appPath,'resources','app.asar.unpacked','dist-electron','desktop-app',row.path),before=fs.lstatSync(file,{bigint:true});
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size!==BigInt(row.bytes))throw Error('Native public Windows worker required');
    const held=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try{
      if(identity(fs.fstatSync(held,{bigint:true}))!==identity(before))throw Error('Public Windows worker changed');
      const bytes=fs.readFileSync(held);
      if(bytes.length!==row.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256||identity(fs.fstatSync(held,{bigint:true}))!==identity(before)||identity(fs.lstatSync(file,{bigint:true}))!==identity(before))throw Error('Public Windows worker changed');
    }finally{fs.closeSync(held);}
    windowsWorker={manifestSha256:crypto.createHash('sha256').update(buildInfoBytes).digest('hex'),path:row.path,bytes:row.bytes,sha256:row.sha256};
  }
  const payloadStat=fs.lstatSync(appPath,{bigint:true}),parentStat=fs.lstatSync(admitted,{bigint:true}),stageStat=fs.lstatSync(directory,{bigint:true});
  if(!payloadStat.isDirectory()||payloadStat.isSymbolicLink()||!parentStat.isDirectory()||parentStat.isSymbolicLink()||!stageStat.isDirectory()||stageStat.isSymbolicLink()||stageIdentity(stageStat)!==originalStageIdentity||stageIdentity(parentStat)!==stageIdentity(originalStageParent)||canonical(fs.realpathSync(appPath))!==canonical(appPath))throw Error('Original prepared public payload required');
  const stageCustody={directory,directoryIdentity:stageIdentity(stageStat),parent:admitted,parentIdentity:stageIdentity(parentStat),payloadRoot:appPath,payloadIdentity:stageIdentity(payloadStat),unpublishedRetirementAllowed:true};returnedStage=stageCustody;
  const result={appPath:platform==='win'?path.join(appPath,'Aglit AI.exe'):appPath,sourceCommit:info.gitCommit,version:info.version,fingerprint:info.fingerprint,archiveSha256:asset.sha256,stageCustody,windowsWorker};
  returnedApp=true;return result;
  } finally {
    // The original verified ZIP stays available as the delta baseline. Retire
    // only this worker's redundant copy after its extraction children close.
    if(fd!==undefined){
      try {
        const held=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(zip,{bigint:true}),parent=fs.lstatSync(directory,{bigint:true});
        if(!copiedZip||!nativePreparationChildrenClosed()||!held.isFile()||held.nlink!==1n||
            identity(held)!==identity(copiedZip)||identity(named)!==identity(copiedZip)||
            !parent.isDirectory()||parent.isSymbolicLink()||parentIdentity(parent)!==parentIdentity(ownedDirectory)||
            canonical(fs.realpathSync(directory))!==canonical(directory))throw Error('Copied public ZIP custody changed');
        fs.unlinkSync(zip);
        if(fs.fstatSync(fd,{bigint:true}).nlink!==0n)throw Error('Copied public ZIP removal unconfirmed');
      } catch {
        cleanupDeferred=true;
        if(returnedStage)returnedStage.unpublishedRetirementAllowed=false;
        // Unknown/replaced copies stay retained; cleanup never changes a known
        // successful native preparation into an uncertain activation retry.
        console.warn('[AutoUpdater] Temporary copied ZIP cleanup deferred.');
      } finally {
        try { fs.closeSync(fd); } catch { console.warn('[AutoUpdater] Temporary copied ZIP close deferred.'); }
      }
    }
    if(!returnedApp&&!cleanupDeferred){
      try {
        const parent=fs.lstatSync(directory,{bigint:true});
        if(!nativePreparationChildrenClosed()||!parent.isDirectory()||parent.isSymbolicLink()||
            parentIdentity(parent)!==parentIdentity(ownedDirectory)||canonical(fs.realpathSync(directory))!==canonical(directory))throw Error('Unpublished public preparation custody changed');
        // This fresh private operation has not returned an App to the supervisor.
        // Native extraction/signature children are closed, so its failed partial
        // extraction cannot be a generation or a pending native activation input.
        const diskFs:typeof fs=process.versions.electron?require('original-fs'):fs;
        if(fd===undefined)diskFs.rmdirSync(directory);
        else diskFs.rmSync(directory,{recursive:true,force:false});
      } catch { console.warn('[AutoUpdater] Unpublished native preparation cleanup deferred.'); }
    }
  }
}

// Native closure is the ownership boundary, including after cancellation.
// Unknown child exit never becomes a forced signal or another preparation.
export async function runNative(file:string,args:string[],signal:AbortSignal,timeout:number,env:NodeJS.ProcessEnv=process.env):Promise<string>{
  signal.throwIfAborted();
  return new Promise<string>((resolve,reject)=>{
    let failed=false,output='';
    const child=execFile(file,args,{env,signal,timeout,killSignal:'SIGTERM',windowsHide:true,maxBuffer:1024*1024},(error,stdout)=>{if(error)failed=true;output=stdout;});
    nativeChildren.add(child);
    child.once('error',()=>{failed=true;});
    child.once('close',(code,exitSignal)=>{
      nativeChildren.delete(child);
      if(failed||code!==0||exitSignal||signal.aborted)reject(Error('Native Desktop artifact verification failed'));
      else resolve(output);
    });
  });
}
