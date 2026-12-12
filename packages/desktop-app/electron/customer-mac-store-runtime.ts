import {customerMacVendorImageForDigest} from '../controller-support/customer-mac-vendor-contract';
import fs from 'node:fs';
import path from 'node:path';
import {execFile,spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import os from 'node:os';
import {parseFactoryJson,validateCustomerMacFactorySourceValue} from '../controller-support/customer-mac-factory-contract';
import vendorSchema from '../../../scripts/vm/mac/customer-vendor-consumer.schema.json';
import engineSchema from '../../host-setup-shared/src/contracts/customer-mac-store-engine.schema.json';
import guestArchive from '../../host-setup-shared/src/contracts/customer-mac-store-guest-archive.cjs';
import {runCustomerTartBootstrap,runCustomerMacStoreVendorBootstrap,runCustomerMacStoreIdentity,runCustomerMacStoreAddress,runCustomerMacStoreAdminProbe,runCustomerMacStoreBootstrapReceipt,type CustomerTartBootstrapOptions} from '../controller-support/customer-tart-bootstrap-client';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {app} from 'electron';
import {parseComputerSetupResources,type ComputerSetupResources} from '../../host-setup-shared/src/contracts/customer-computer-resources';
import {macStoreEngineCodePrefix,parseMacStoreEnginePackage,parseMacStoreEngineEvent,parseMacStoreImageImport,parseMacStoreImageRecovery} from '../../host-setup-shared/src/contracts/customer-mac-store-engine';
import {VmUserFacingError} from './vm-error-chain';

export const isCustomerMacStoreRuntime = () => process.platform === 'darwin' && (process as NodeJS.Process & {readonly mas?:boolean}).mas === true;
const execute = promisify(execFile);
const admittedPackages = new WeakSet<object>();
const importingIds=new Set<string>(),activeVmIds=new Set<string>(),recoveringIds=new Set<string>();
export const hasLiveMacVmEngine = () => activeVmIds.size > 0 || importingIds.size > 0 || recoveringIds.size > 0;
export const isAdmittedMacVmRuntime=(value:unknown):value is Readonly<AdmittedMacStoreRuntime>=>process.platform==='darwin'&&!!value&&typeof value==='object'&&admittedPackages.has(value);
export const isAdmittedCustomerMacStoreRuntime=(value:unknown):value is Readonly<AdmittedMacStoreRuntime>=>isAdmittedMacVmRuntime(value)&&value.mode==='store'&&isCustomerMacStoreRuntime();
export interface AdmittedMacStoreRuntime {readonly mode:'store'|'desktop';readonly vmRoot:string;readonly helper:string;readonly readBootstrapArchive:()=>Buffer;readonly bootstrapResources:string;readonly bootstrapArchiveSha256:string;readonly bootstrapSha256:string;readonly bootstrapArchiveBytes:number;readonly bootstrapBytes:number}
const denied = () => Error('Signed macOS VM runtime is unavailable');
const localDevelopment = () => process.platform === 'darwin' && app?.isPackaged === false && process.env.AGLIT_LOCAL_DESKTOP_VM === '1';
const engineEnvironment = () => ({PATH:'/usr/bin:/bin:/usr/sbin:/sbin', ...(localDevelopment() ? {AGLIT_LOCAL_DESKTOP_VM:'1'} : {})});
export function nativeMacVmRelayEnvironment(runtime:Readonly<AdmittedMacStoreRuntime>):NodeJS.ProcessEnv {
  if(!isAdmittedMacVmRuntime(runtime)||(runtime.mode==='store')!==isCustomerMacStoreRuntime())throw denied();
  return runtime.mode==='desktop'?engineEnvironment():{};
}
function held(file:string,maximum:number):Buffer {
  const s=fs.lstatSync(file),stamp=(v:fs.Stats)=>[v.dev,v.ino,v.uid,v.gid,v.mode,v.nlink,v.size,v.mtimeMs,v.ctimeMs].join(':');
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||![0,process.getuid?.()].includes(s.uid)||(s.mode&0o022)||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)throw denied();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try { if(stamp(fs.fstatSync(fd))!==stamp(s))throw denied();const bytes=fs.readFileSync(fd);if(bytes.length!==s.size||stamp(fs.fstatSync(fd))!==stamp(s)||stamp(fs.lstatSync(file))!==stamp(s))throw denied();return bytes; }
  finally { fs.closeSync(fd); }
}
/** Main-process package admission only. A descriptor, process flag, or claimed
 * team never supplies authority without the installed native Apple code check. */
export async function admitCustomerMacStoreRuntime(resources:string,sourceCommit:string,version:string):Promise<Readonly<AdmittedMacStoreRuntime>> {
  if(!isCustomerMacStoreRuntime())throw denied();
  return admitMacVmRuntime(resources,sourceCommit,version,'store');
}

export async function admitDesktopMacVmRuntime(version:string):Promise<Readonly<AdmittedMacStoreRuntime>> {
  if(process.platform!=='darwin'||process.arch!=='arm64'||isCustomerMacStoreRuntime())throw denied();
  if(localDevelopment()) {
    const directory=process.env.AGLIT_LOCAL_DESKTOP_VM_RESOURCES;
    if(!directory)throw Error('Local macOS VM engine is unavailable. Start Desktop with pnpm run dev.');
    return admitLocalDesktopMacVmRuntime(directory);
  }
  // Use the native package identity when a separately signed JS update is active.
  const file=path.join(process.resourcesPath,'app.asar.unpacked','dist-electron','desktop-app','build-info.json');
  const bytes=held(file,8*1024**2);
  const {gitCommit}=JSON.parse(bytes.toString('utf8')) as {gitCommit?:string};
  if(!gitCommit||!/^[a-f0-9]{40}$/.test(gitCommit))throw denied();
  const runtime=await admitMacVmRuntime(process.resourcesPath,gitCommit,version,'desktop');
  if(!held(file,8*1024**2).equals(bytes))throw denied();
  return runtime;
}

async function admitLocalDesktopMacVmRuntime(resources:string):Promise<Readonly<AdmittedMacStoreRuntime>> {
  const helper=path.join(resources,'store-vm-engine');
  const archiveRoot=process.env.AGLIT_DEV_MAC_BOOTSTRAP_RESOURCES;
  if(!archiveRoot||!path.isAbsolute(archiveRoot))throw Error('Set AGLIT_DEV_MAC_BOOTSTRAP_RESOURCES to the directory containing the signed guest bootstrap archive and manifest.');
  const archivePath=path.join(archiveRoot,'customer-vendor-bootstrap.zip');
  const archive=JSON.parse(held(path.join(archiveRoot,'customer-vendor-bootstrap-archive.json'),65536).toString('utf8'));
  validateCustomerMacFactorySourceValue(archive.nativeManifest,vendorSchema.$defs.nativeManifest);
  const native=archive.nativeManifest as {bytes:number;sha256:string};
  const proof=guestArchive.verifyMacStoreGuestArchive(held(archivePath,1048832),{bytes:native.bytes,sha256:native.sha256});
  if(proof.archiveBytes!==archive.archiveBytes||proof.archiveSha256!==archive.archiveSha256)throw denied();
  const options={encoding:'utf8' as const,timeout:30000,maxBuffer:8192,env:engineEnvironment()};
  const original=held(helper,8*1024**2);
  await execute('/usr/bin/codesign',['--verify','--strict','-R','=identifier "ai.aglit.desktop.vm-engine" and entitlement["com.apple.security.virtualization"] exists',helper],options);
  const result=await execute(helper,['--context'],options);
  if(result.stderr||parseMacStoreEngineEvent(parseFactoryJson(result.stdout.trim())).phase!=='context-ready'||!held(helper,8*1024**2).equals(original))throw denied();
  const vmRoot=path.join(os.userInfo().homedir,'Library/Application Support/Aglit Desktop Dev Virtual Machines');
  const admitted=Object.freeze({mode:'desktop' as const,vmRoot,helper,readBootstrapArchive:()=>held(archivePath,1048832),bootstrapResources:archiveRoot,bootstrapArchiveSha256:proof.archiveSha256,bootstrapSha256:native.sha256,bootstrapArchiveBytes:proof.archiveBytes,bootstrapBytes:native.bytes});
  admittedPackages.add(admitted);
  return admitted;
}

async function admitMacVmRuntime(resources:string,sourceCommit:string,version:string,mode:AdmittedMacStoreRuntime['mode']):Promise<Readonly<AdmittedMacStoreRuntime>> {
  if(!path.isAbsolute(resources)||path.resolve(resources)!==resources||fs.realpathSync(resources)!==resources)throw denied();
  const bundle=path.resolve(resources,'../..'),helper=path.join(resources,'store-vm-engine');
  const descriptorPath=path.join(resources,'store-vm-engine.json'),descriptorBytes=held(descriptorPath,8192);
  const raw=parseFactoryJson(descriptorBytes.toString('utf8')) as Record<string,unknown>;
  if(mode==='desktop'&&(raw?.kind!=='aglit-desktop-mac-engine-package-v1'||raw.bundleIdentifier!=='ai.aglit.desktop'||raw.teamIdentifier!=='JXF6MR68Q8'))throw denied();
  const descriptor=parseMacStoreEnginePackage(mode==='store'?raw:{...raw,kind:'aglit-mac-store-engine-package-v1',bundleIdentifier:'ai.aglit.mobile'});
  if(descriptor.sourceCommit!==sourceCommit||descriptor.version!==version)throw denied();
  const archivePath=path.join(resources,'customer-vendor-bootstrap.zip');
  const guestExecutable=path.join(resources,'customer-vendor-bootstrap');
  const archiveMetadata=held(path.join(resources,'customer-vendor-bootstrap-archive.json'),65536);
  const archive=parseFactoryJson(archiveMetadata.toString('utf8')) as Record<string,unknown>;
  if(!archive||Object.keys(archive).sort().join(',')!=='archiveBytes,archiveSha256,kind,nativeManifest'||archive.kind!=='aglit-mac-store-guest-bootstrap-archive-v1')throw denied();
  validateCustomerMacFactorySourceValue(archive.nativeManifest,vendorSchema.$defs.nativeManifest);
  const native=archive.nativeManifest as {bytes:number;sha256:string};
  const readBootstrapArchive=mode==='desktop'&&fs.existsSync(guestExecutable)
    ? ()=>guestArchive.createMacStoreGuestArchive(held(guestExecutable,1048576),{bytes:native.bytes,sha256:native.sha256})
    : ()=>held(archivePath,1048832);
  const archiveBytes=readBootstrapArchive();
  const proof=guestArchive.verifyMacStoreGuestArchive(archiveBytes,{bytes:native.bytes,sha256:native.sha256});
  if(proof.archiveBytes!==archive.archiveBytes||proof.archiveSha256!==archive.archiveSha256)throw denied();
  const bytes=held(helper,8*1024**2),prefix=macStoreEngineCodePrefix(bytes);
  if(prefix.bytes!==descriptor.codePrefixBytes||prefix.sha256!==descriptor.codePrefixSha256)throw denied();
  const options={encoding:'utf8' as const,timeout:30000,maxBuffer:8192,env:engineEnvironment()};
  const vmRoot=mode==='store'?path.join(os.homedir(),'Library/Application Support/Aglit Customer Host/store-native-vms'):
    path.join(os.userInfo().homedir,'Library/Application Support/Aglit Desktop Virtual Machines');
  try {
    await execute('/usr/bin/codesign',['--verify','--deep','--strict',bundle],options);
    const signedHelper=mode==='store'? '=anchor apple generic and identifier "ai.aglit.mobile.vm-engine" and entitlement["com.apple.security.app-sandbox"] exists and entitlement["com.apple.security.inherit"] exists and entitlement["com.apple.security.virtualization"] exists':
      '=anchor apple generic and identifier "ai.aglit.desktop.vm-engine" and certificate leaf[subject.OU] = "JXF6MR68Q8" and entitlement["com.apple.security.virtualization"] exists';
    await execute('/usr/bin/codesign',['--verify','--strict','-R',signedHelper,helper],options);
    const result=await execute(helper,['--context'],options);
    if(result.stderr.length||result.stdout.length>8192)throw denied();
    const value=parseMacStoreEngineEvent(parseFactoryJson(result.stdout.trim()));
    if(value.phase!=='context-ready')throw denied();
    if(!held(helper,8*1024**2).equals(bytes)||!held(descriptorPath,8192).equals(descriptorBytes)||!readBootstrapArchive().equals(archiveBytes)||!held(path.join(resources,'customer-vendor-bootstrap-archive.json'),65536).equals(archiveMetadata))throw denied();
  } catch { throw denied(); }
  const admitted=Object.freeze({mode,vmRoot,helper,readBootstrapArchive,bootstrapResources:resources,bootstrapArchiveSha256:proof.archiveSha256,bootstrapSha256:native.sha256,bootstrapArchiveBytes:proof.archiveBytes,bootstrapBytes:native.bytes});admittedPackages.add(admitted);return admitted;
}

export interface MacStoreVmIdentity {
  readonly vmId:string; readonly configurationSha256:string;
}
export async function inspectStoppedDesktopMacVm(admission:Readonly<AdmittedMacStoreRuntime>,identity:MacStoreVmIdentity):Promise<void> {
  if(!isAdmittedMacVmRuntime(admission)||admission.mode!=='desktop')throw denied();
  const request={kind:'aglit-desktop-mac-vm-inspect-v1',vmId:identity.vmId,vmDirectory:path.join(admission.vmRoot,identity.vmId),configurationSha256:identity.configurationSha256};
  const child=spawn(admission.helper,['--inspect'],{env:engineEnvironment(),stdio:['pipe','pipe','pipe'],signal:AbortSignal.timeout(5000)});
  const result=await new Promise<string>((resolve,reject)=>{
    let output='', invalid=false;
    child.stdout.on('data',chunk=>{if(output.length+chunk.length>4096){invalid=true;child.kill()}else output+=chunk.toString('utf8');});
    child.stderr.on('data',()=>{invalid=true;});
    child.once('error',reject);child.stdin.once('error',reject);
    child.once('close',code=>code===0&&!invalid?resolve(output):reject(denied()));
    child.stdin.end(JSON.stringify(request)+'\n');
  });
  const event=parseMacStoreEngineEvent(parseFactoryJson(result.trim()));
  if(event.pid!==child.pid||event.phase!=='stopped')throw denied();
}
const canonicalImportJson=(value:unknown):string=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
/** Query the admitted VM's actual volume before downloading its pinned image. */
export async function assertCustomerMacStoreImageCapacity(admission:Readonly<AdmittedMacStoreRuntime>,vmId:string,options:Readonly<{imageDigest:string;mode:'image'|'stream'|'resume';preparedCompressedBytes?:number;signal:AbortSignal;onOwnedChild:(child:import('node:child_process').ChildProcess)=>void}>):Promise<void> {
  if(!isAdmittedMacVmRuntime(admission)||!options||!['imageDigest,mode,onOwnedChild,signal','imageDigest,mode,onOwnedChild,preparedCompressedBytes,signal'].includes(Object.keys(options).sort().join(','))||!['image','stream','resume'].includes(options.mode)||options.mode!=='image'&&options.preparedCompressedBytes!==undefined||options.preparedCompressedBytes!==undefined&&(!Number.isSafeInteger(options.preparedCompressedBytes)||options.preparedCompressedBytes<0||options.preparedCompressedBytes>customerMacVendorImageForDigest(options.imageDigest).compressedBytes)||options.signal.aborted)throw denied();
  const directory=path.join(admission.vmRoot,vmId);
  const request={kind:'aglit-mac-store-image-capacity-request-v1',vmId,vmDirectory:directory,imageDigest:options.imageDigest};validateCustomerMacFactorySourceValue(request,engineSchema.$defs.imageCapacityRequest);
  // An existing VM needs no image download or installation reserve. Its native
  // resume operation reports any actual storage failure without blocking a
  // preserved allocation merely because the host has less than 10 GB free.
  if(options.mode==='resume')return;
  const child=spawn(admission.helper,['--image-capacity'],{env:engineEnvironment(),stdio:['pipe','pipe','pipe']});
  let output=Buffer.alloc(0),invalid=false,expired=false,stderrBytes=0;const abort=()=>{expired=true;child.stdin.end()};
  options.signal.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,30000);
  const closed=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>{child.once('error',()=>{invalid=true});child.once('close',(code,signal)=>resolve({code,signal}))});
  child.stdin.on('error',()=>{invalid=true});child.stdout.on('data',(data:Buffer)=>{if(output.length+data.length>4096){invalid=true;abort()}else output=Buffer.concat([output,data])});child.stderr.on('data',(data:Buffer)=>{stderrBytes+=data.length;data.fill(0);invalid=true;abort()});
  try{options.onOwnedChild(child)}catch{invalid=true;abort()}
  if(!invalid)child.stdin.end(JSON.stringify(request)+'\n');if(options.signal.aborted)abort();
  const outcome=await closed;clearTimeout(timer);options.signal.removeEventListener('abort',abort);
  try{
    if(invalid||expired||outcome.code!==0||outcome.signal!==null||stderrBytes){
      const failure=Error('Mini computer storage check failed');
      if(!invalid&&!expired&&!stderrBytes&&outcome.signal===null){
        try{const event=parseMacStoreEngineEvent(parseFactoryJson(output.toString('utf8').trim()));if(event.pid===child.pid&&event.phase==='refused'&&event.code)Object.assign(failure,{code:event.code})}catch{}
      }
      throw failure;
    }
    const value=parseFactoryJson(output.toString('utf8').trim()) as {pid:number;importantUsageBytes:number;requiredBytes:number;imageDigest:string};validateCustomerMacFactorySourceValue(value,engineSchema.$defs.imageCapacityResult);
    if(value.pid!==child.pid||value.imageDigest!==options.imageDigest)throw denied();const compressedBytes=options.mode==='stream'?customerMacVendorImageForDigest(options.imageDigest).compressedBytes:options.preparedCompressedBytes??0;
    const required=value.requiredBytes-compressedBytes;
    if(value.importantUsageBytes<required){const gb=(bytes:number)=>Math.ceil(bytes/1e9);
      throw new VmUserFacingError(`More Mac storage is needed to set up this VM: about ${gb(required)} GB must be free, but only ${gb(value.importantUsageBytes)} GB is available. Free about ${gb(required-value.importantUsageBytes)} GB and try again.`);}
  }finally{output.fill(0)}
}

/** Native admission hashes each pinned image layer before decompressing it.
 * Keep the child and any download joined until the attempt's witness is written. */
type StreamMacImage = (output:NodeJS.WritableStream,signal:AbortSignal)=>Promise<void>;
export async function importCustomerMacStoreImage(admission:Readonly<AdmittedMacStoreRuntime>,vmId:string,options:Readonly<{imageDigest:string;signal:AbortSignal;assertLive:()=>Promise<void>;onOwnedChild:(child:import('node:child_process').ChildProcess)=>void}>,resources?:ComputerSetupResources,stream?:StreamMacImage):Promise<Readonly<MacStoreVmIdentity>> {
  if(!isAdmittedMacVmRuntime(admission)||!options||Object.keys(options).sort().join(',')!=='assertLive,imageDigest,onOwnedChild,signal')throw denied();
  if((admission.mode==='desktop')!==Boolean(resources)||stream&&admission.mode!=='desktop')throw denied();
  const directory=path.join(admission.vmRoot,vmId);
  const base=parseMacStoreImageImport({kind:'aglit-mac-store-image-import-v1',vmId,vmDirectory:directory,imageDigest:options.imageDigest,bootstrapArchiveSha256:admission.bootstrapArchiveSha256});
  const chosen=resources?parseComputerSetupResources(resources):undefined;
  const request=chosen?{...base,cpuCount:String(chosen.cpuCount),memoryBytes:String(chosen.memoryMiB*1048576)}:base;
  await options.assertLive();if(options.signal.aborted||importingIds.has(vmId)||activeVmIds.has(vmId)||recoveringIds.has(vmId))throw denied();
  const info=fs.lstatSync(directory);
  if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid?.()||(info.mode&0o077)||fs.realpathSync(directory)!==directory)throw denied();
  const attempt=path.join(directory,'image-import-attempt.json'),result=path.join(directory,'image-import-closed.json');
  for(const leaf of ['disk.img','nvram.bin','configuration.json','image-import-closed.json'])if(fs.existsSync(path.join(directory,leaf)))throw denied();
  // Exclusive intent prevents unknown or interrupted imports from being replayed.
  fs.writeFileSync(attempt,JSON.stringify({kind:'aglit-mac-store-image-import-attempt-v2',vmId,imageDigest:options.imageDigest})+'\n',{flag:'wx',mode:0o600});
  importingIds.add(vmId);
  const child=spawn(admission.helper,[stream?'--import-streamed-image':'--import-image'],{env:engineEnvironment(),stdio:['pipe','pipe','pipe']});
  let output=Buffer.alloc(0),stderrBytes=0,invalid=false,spawnError=false,canceled=false;
  child.stdout.on('data',(data:Buffer)=>{if(output.length+data.length>8192){invalid=true;child.stdin.end()}else{const previous=output;output=Buffer.concat([previous,data]);previous.fill(0)}});
  child.stderr.on('data',(data:Buffer)=>{stderrBytes+=data.length;data.fill(0);invalid=true;child.stdin.end()});
  child.stdin.on('error',()=>{invalid=true});
  const transferOwner=new AbortController();
  const abort=()=>{canceled=true;transferOwner.abort();child.stdin.destroy()};
  options.signal.addEventListener('abort',abort,{once:true});
  // Ranges have independent failure limits. A progressing fresh image may
  // still need several hours on a slow connection.
  const timer=setTimeout(abort,(stream?5*60:20)*60*1000);
  const closed=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>{
    child.once('error',()=>{spawnError=true});child.once('close',(code,signal)=>resolve({code,signal}));
  });
  try{options.onOwnedChild(child)}catch{invalid=true;abort()}
  if(!invalid)child.stdin.write(JSON.stringify(request)+'\n');
  if(options.signal.aborted)abort();
  const transfer=stream&&!invalid&&!canceled
    ? (async()=>{
        try{
          await stream(child.stdin,transferOwner.signal);
          transferOwner.signal.throwIfAborted();
          await new Promise<void>((resolve,reject)=>child.stdin.write('\n',error=>error?reject(error):resolve()));
        }catch{
          if(!transferOwner.signal.aborted){child.stdin.destroy();return true}
        }
      })()
    : Promise.resolve(undefined);
  const outcome=await closed;
  // Keep awaiting the HTTP stream after the native owner exits, including on
  // native refusal, so a retry cannot overlap with this transfer.
  if(outcome.code!==0||outcome.signal!==null||invalid)transferOwner.abort();
  const transferError=await transfer;
  importingIds.delete(vmId);clearTimeout(timer);options.signal.removeEventListener('abort',abort);
  let passed=false;
  try{
    if(!invalid&&!spawnError&&!canceled&&!options.signal.aborted&&outcome.code!==0&&outcome.signal===null&&!stderrBytes){
      let failure:Error|undefined;
      try{const event=parseMacStoreEngineEvent(parseFactoryJson(output.toString('utf8').trim()));
        if(event.pid===child.pid&&event.phase==='refused'){
          if(event.code==='MAS_VM_STORAGE_REQUIRED')failure=new VmUserFacingError('More Mac storage is needed to continue setting up this VM. Free some space on this Mac, then choose Resume setup.');
        }
      }catch{ /* Only a closed native event may select a public explanation. */ }
      if(failure)throw failure;
    }
    if(transferError)throw new VmUserFacingError('The macOS image download was interrupted. Retry the same VM to restart the download.');
    if(!invalid&&!spawnError&&!canceled&&!options.signal.aborted&&outcome.signal==='SIGKILL'&&!stderrBytes)throw Error('macOS image preparation was stopped. Retry setup to resume.');
    if(invalid||spawnError||canceled||options.signal.aborted||outcome.code!==0||outcome.signal!==null||stderrBytes)throw denied();
    const event=parseMacStoreEngineEvent(parseFactoryJson(output.toString('utf8').trim()));
    if(event.phase!=='image-ready'||event.pid!==child.pid)throw denied();
    await options.assertLive();
    const bytes=held(path.join(directory,'configuration.json'),16384),value=parseFactoryJson(bytes.toString('utf8')) as Record<string,unknown>;
    validateCustomerMacFactorySourceValue(value,engineSchema.$defs.configuration);
    if(value.imageDigest!==options.imageDigest||value.vmId!==vmId||value.bootstrapArchiveSha256!==admission.bootstrapArchiveSha256)throw denied();
    passed=true;return Object.freeze({vmId,configurationSha256:createHash('sha256').update(bytes).digest('hex')});
  } finally {
    output.fill(0);
    const current=fs.lstatSync(directory);if(current.dev!==info.dev||current.ino!==info.ino||current.uid!==info.uid||current.mode!==info.mode||fs.realpathSync(directory)!==directory)throw denied();
    const failedFiles:Record<string,string>={};
    for(const leaf of ['disk.img','nvram.bin']){
      try{const v=fs.lstatSync(path.join(directory,leaf),{bigint:true});if(!v.isFile()||v.isSymbolicLink()||v.uid!==BigInt(process.getuid!())||v.nlink!==1n||(v.mode&0o077n))throw denied();failedFiles[leaf]=[v.dev,v.ino,v.size,v.uid,v.gid,v.mode,v.nlink,v.mtimeNs,v.ctimeNs].join(':')}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
    }
    // This records positive child closure, never VM acceptance. Unknown output
    // or failure is retained; the consumer must use a fresh private namespace.
    const witness={kind:'aglit-mac-store-image-import-closed-v1',vmId,pid:child.pid??null,code:outcome.code,signal:outcome.signal,passed,spawnError,stderrBytes,childClosed:true,directoryIdentity:[info.dev,info.ino,info.uid,info.gid,info.mode].join(':'),attemptSha256:createHash('sha256').update(held(attempt,8192)).digest('hex'),configurationPresent:fs.existsSync(path.join(directory,'configuration.json')),failedFiles};
    validateCustomerMacFactorySourceValue(witness,engineSchema.$defs.imageImportClosed);
    fs.writeFileSync(result,canonicalImportJson(witness)+'\n',{flag:'wx',mode:0o600});
  }
}

export function completedCustomerMacStoreImage(admission:Readonly<AdmittedMacStoreRuntime>,vmId:string,imageDigest:string):Readonly<MacStoreVmIdentity>|undefined {
  if(!isAdmittedMacVmRuntime(admission))throw denied();
  const directory=path.join(admission.vmRoot,vmId);
  parseMacStoreImageImport({kind:'aglit-mac-store-image-import-v1',vmId,vmDirectory:directory,imageDigest,bootstrapArchiveSha256:admission.bootstrapArchiveSha256});
  const witness=parseFactoryJson(held(path.join(directory,'image-import-closed.json'),8192).toString('utf8')) as Record<string,unknown>;
  validateCustomerMacFactorySourceValue(witness,engineSchema.$defs.imageImportClosed);
  if(witness.vmId!==vmId||witness.attemptSha256!==createHash('sha256').update(held(path.join(directory,'image-import-attempt.json'),8192)).digest('hex'))throw denied();
  if(witness.passed!==true)return;
  if(witness.childClosed!==true||witness.code!==0||witness.signal!==null||witness.spawnError!==false||witness.stderrBytes!==0||witness.configurationPresent!==true)throw denied();
  const bytes=held(path.join(directory,'configuration.json'),16384),value=parseFactoryJson(bytes.toString('utf8')) as Record<string,unknown>;
  validateCustomerMacFactorySourceValue(value,engineSchema.$defs.configuration);
  if((value.kind==='aglit-mac-store-vm-configuration-v1'?'4aaa751fa7538902d73c767f27a066fc87e83f183069da4e4b5022863abd4c77':value.imageDigest)!==imageDigest||value.vmId!==vmId||value.bootstrapArchiveSha256!==admission.bootstrapArchiveSha256)throw denied();
  return Object.freeze({vmId,configurationSha256:createHash('sha256').update(bytes).digest('hex')});
}

/** Recovery is limited to an actually closed, never-configured import. Native
 * locks and original identity/stamps qualify only its known partial outputs. */
export async function recoverCustomerMacStoreImage(admission:Readonly<AdmittedMacStoreRuntime>,vmId:string,options:Readonly<{imageDigest:string;signal:AbortSignal;assertIdle:()=>Promise<void>;onOwnedChild:(child:import('node:child_process').ChildProcess)=>void}>):Promise<void> {
  if(!isAdmittedMacVmRuntime(admission)||!options||Object.keys(options).sort().join(',')!=='assertIdle,imageDigest,onOwnedChild,signal'||importingIds.has(vmId)||activeVmIds.has(vmId)||recoveringIds.has(vmId))throw denied();
  const directory=path.join(admission.vmRoot,vmId),result=path.join(directory,'image-import-closed.json'),attempt=path.join(directory,'image-import-attempt.json');
  const original=held(result,8192),intent=held(attempt,8192),witness=parseFactoryJson(original.toString('utf8')) as Record<string,unknown>;
  validateCustomerMacFactorySourceValue(witness,engineSchema.$defs.imageImportClosed);
  if(witness.passed!==false||witness.childClosed!==true||witness.configurationPresent!==false||witness.spawnError!==false||witness.vmId!==vmId||fs.existsSync(path.join(directory,'configuration.json')))throw denied();
  const hash=createHash('sha256').update(original).digest('hex'),request=parseMacStoreImageRecovery({kind:'aglit-mac-store-image-recovery-v1',vmId,vmDirectory:directory,imageDigest:options.imageDigest,closedWitnessSha256:hash});
  await options.assertIdle();if(options.signal.aborted)throw denied();
  const invocation=path.join(directory,'image-import-recovery-attempt.json');
  fs.writeFileSync(invocation,JSON.stringify(request)+'\n',{flag:'wx',mode:0o600});recoveringIds.add(vmId);
  const child=spawn(admission.helper,['--recover-import'],{env:engineEnvironment(),stdio:['pipe','pipe','pipe']});
  let output=Buffer.alloc(0),invalid=false,stderrBytes=0,canceled=false;
  const abort=()=>{canceled=true;child.stdin.end()};options.signal.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,30000);
  const closed=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>{child.once('error',()=>{invalid=true});child.once('close',(code,signal)=>resolve({code,signal}))});
  child.stdin.on('error',()=>{invalid=true});child.stdout.on('data',(chunk:Buffer)=>{if(output.length+chunk.length>8192){invalid=true;abort()}else output=Buffer.concat([output,chunk])});child.stderr.on('data',(chunk:Buffer)=>{stderrBytes+=chunk.length;chunk.fill(0);invalid=true;abort()});
  try{options.onOwnedChild(child)}catch{invalid=true;abort()}
  if(!invalid)child.stdin.write(JSON.stringify(request)+'\n');if(options.signal.aborted)abort();
  const outcome=await closed;clearTimeout(timer);options.signal.removeEventListener('abort',abort);
  try{
    if(invalid||canceled||outcome.code!==0||outcome.signal!==null||stderrBytes)throw denied();
    const event=parseMacStoreEngineEvent(parseFactoryJson(output.toString('utf8').trim()));if(event.phase!=='image-recovered'||event.pid!==child.pid)throw denied();
    await options.assertIdle();if(fs.existsSync(path.join(directory,'configuration.json'))||['disk.img','nvram.bin'].some(leaf=>fs.existsSync(path.join(directory,leaf))))throw denied();
    const history=path.join(directory,'image-import-recovery',hash);
    if(!held(path.join(history,'closed.json'),8192).equals(original)||!held(path.join(history,'attempt.json'),8192).equals(intent)||!held(result,8192).equals(original)||!held(attempt,8192).equals(intent))throw denied();
    const proof=parseFactoryJson(held(path.join(history,'recovered.json'),8192).toString('utf8')) as Record<string,unknown>;
    if(Object.keys(proof).sort().join(',')!=='closedWitnessSha256,kind,vmId'||proof.kind!=='aglit-mac-store-image-recovered-v1'||proof.vmId!==vmId||proof.closedWitnessSha256!==hash)throw denied();
    const consumed=held(invocation,8192);fs.writeFileSync(path.join(history,'client-recovery-attempt.json'),consumed,{flag:'wx',mode:0o600});
    // Clear the two fixed current names only after positive native recovery and
    // exact preserved history. Any partial cleanup stays held without replay.
    fs.unlinkSync(attempt);fs.unlinkSync(result);fs.unlinkSync(invocation);recoveringIds.delete(vmId);
  }finally{output.fill(0)}
}

/** One original main-owned child. Unknown shutdown never turns into a forced
 * kill or a successful close; the caller retains this handle and may not quit. */
export class CustomerMacStoreVm {
  readonly ready:Promise<void>;
  readonly closed:Promise<void>;
  readonly pid:number;
  private readonly child:ChildProcessWithoutNullStreams;
  private readonly nonce=randomBytes(32).toString('hex');
  private phase='starting';
  private viewResult?: (error?: Error) => void;
  private startupFailureClosed=false;
  private readonly identity:Readonly<MacStoreVmIdentity>;
  private readonly admission:Readonly<AdmittedMacStoreRuntime>;
  private readonly directory:string;
  constructor(admission:Readonly<AdmittedMacStoreRuntime>, identity:Readonly<MacStoreVmIdentity>) {
    if(!isAdmittedMacVmRuntime(admission)||!identity||
      Object.keys(identity).sort().join(',')!=='configurationSha256,vmId'||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(identity.vmId)||
      !/^[a-f0-9]{64}$/.test(identity.configurationSha256))throw denied();
    this.identity=Object.freeze({...identity});this.admission=admission;
    const directory=path.join(admission.vmRoot,identity.vmId);this.directory=directory;
    const request={kind:'aglit-mac-store-engine-launch-v1',nonce:this.nonce,vmId:identity.vmId,
      vmDirectory:directory,configurationSha256:identity.configurationSha256};
    if(importingIds.has(identity.vmId)||activeVmIds.has(identity.vmId)||recoveringIds.has(identity.vmId))throw denied();
    activeVmIds.add(identity.vmId);
    const child=spawn(admission.helper,['--run'],{env:engineEnvironment(),stdio:['pipe','pipe','pipe']});
    this.child=child;this.pid=child.pid??0;
    let resolveReady!:()=>void,rejectReady!:(error:Error)=>void,closed=false,invalid=false,eventCount=0,buffer=Buffer.alloc(0),stderrBytes=0,everRunning=false,nativeFailure:Error|undefined,nativeCode:string|undefined;
    this.ready=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});
    // The handle remains available if readiness expires while the original
    // native child is saving or alive. No unjoined detached VM process.
    const timer=setTimeout(()=>rejectReady(denied()),30000);
    this.closed=new Promise<void>((resolve,reject)=>{
      child.once('error',()=>{invalid=true;clearTimeout(timer);rejectReady(denied());reject(denied())});
      child.once('close',(code,signal)=>{
        this.viewResult?.(denied());
        closed=true;clearTimeout(timer);const complete=buffer.length===0;buffer.fill(0);
        const clean=!invalid&&complete&&signal===null&&stderrBytes===0;
        // The admitted native catch refuses with exit 1. Its start/restore
        // callback clears vm before reporting START_FAILED and exiting 0.
        const startupExit=this.phase==='refused'&&code===1||this.phase==='failed'&&nativeCode==='MAS_VM_START_FAILED'&&code===0;
        this.startupFailureClosed=clean&&!everRunning&&!!nativeFailure&&startupExit;
        if(clean&&code===0&&['suspended','stopped'].includes(this.phase)||this.startupFailureClosed){activeVmIds.delete(this.identity.vmId);resolve()}
        else {const error=clean&&nativeFailure?nativeFailure:denied();rejectReady(error);reject(error)}
      });
    });
    // Rejections are observable through the retained promises but never become
    // process-level unhandled exceptions before a consumer attaches a waiter.
    void this.ready.catch(()=>{});void this.closed.catch(()=>{});
    child.stdout.on('data',(chunk:Buffer)=>{
      try {
        if(invalid||closed||buffer.length+chunk.length>8192)throw denied();
        const previous=buffer;buffer=Buffer.concat([previous,chunk]);previous.fill(0);
        for(let end;(end=buffer.indexOf(10))>=0;) {
          const packet=Buffer.from(buffer.subarray(0,end)),remaining=Buffer.from(buffer.subarray(end+1));buffer.fill(0);buffer=remaining;
          let value:ReturnType<typeof parseMacStoreEngineEvent>;
          try {value=parseMacStoreEngineEvent(parseFactoryJson(packet.toString('utf8')))} finally {packet.fill(0)}
          const failure=value.phase==='failed'||value.phase==='refused';
          if(value.pid!==this.pid||['context-ready','image-ready','image-recovered','oauth-library-ready'].includes(value.phase))throw denied();
          if(value.phase==='view-ready'||value.phase==='view-unavailable') {
            this.viewResult?.(value.phase==='view-ready'?undefined:denied());
            continue;
          }
          if(++eventCount>32)throw denied();
          this.phase=value.phase;
          if(value.phase==='running'){everRunning=true;clearTimeout(timer);resolveReady()}
          if(failure){
            nativeCode=value.code;
            nativeFailure=Object.assign(Error('Mini computer native engine '+value.phase+' ('+value.code+')'),{code:value.code});
            console.error(JSON.stringify({kind:'aglit-mac-store-vm-native-failure-v1',pid:this.pid,vmId:this.identity.vmId,phase:value.phase,code:value.code}));
            rejectReady(nativeFailure);
          }
        }
      } catch {invalid=true;rejectReady(denied())}
    });
    child.stderr.on('data',(chunk:Buffer)=>{
      if(!stderrBytes)console.error(JSON.stringify({kind:'aglit-mac-store-vm-stderr-violation-v1',pid:this.pid,vmId:this.identity.vmId,phase:this.phase,bytes:chunk.length}));
      invalid=true;stderrBytes+=chunk.length;chunk.fill(0);rejectReady(denied())});
    child.stdin.on('error',()=>rejectReady(denied()));
    child.stdin.write(JSON.stringify(request)+'\n',error=>{if(error)rejectReady(denied())});
  }
  /** Existing closed factory-enrollment request only. The private shared codec
   * retains its original once-request/no-replay boundary and response parser. */
  async enroll(input:Buffer,options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<string> {
    return runCustomerTartBootstrap(this.connectionOptions(input,options));
  }
  async identify(options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<Readonly<{uuid:string;serial:string}>> {
    const raw=await runCustomerMacStoreIdentity(this.connectionOptions(Buffer.alloc(0),options));
    const uuid=/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12})"/.exec(raw)?.[1];
    const serial=/"IOPlatformSerialNumber"\s*=\s*"([A-Za-z0-9]{8,32})"/.exec(raw)?.[1];
    if(!uuid||!serial)throw denied();
    // The source-bound vendor receipt uses the canonical lowercase UUID.
    return Object.freeze({uuid:uuid.toLowerCase(),serial});
  }
  async assertLive():Promise<void> {await this.connectionOptions(Buffer.alloc(0),{signal:AbortSignal.timeout(1000),deadline:performance.now()+1000}).assertLive()}
  async privateAddress(options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<string> {
    const address=(await runCustomerMacStoreAddress(this.connectionOptions(Buffer.alloc(0),options))).trim();
    const parts=address.split('.').map(Number);
    if(!/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(address)||parts.some(v=>v>255)||!(parts[0]===10||parts[0]===192&&parts[1]===168))throw denied();
    return address;
  }
  async probeAdmin(options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<void> {
    await runCustomerMacStoreAdminProbe(this.connectionOptions(Buffer.alloc(0),options));
  }
  async bootstrap(input:Buffer,options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<string> {
    return runCustomerMacStoreVendorBootstrap(this.connectionOptions(input,options,true),{archiveBytes:this.admission.bootstrapArchiveBytes,
      archiveSha256:this.admission.bootstrapArchiveSha256,bytes:this.admission.bootstrapBytes,sha256:this.admission.bootstrapSha256});
  }
  async bootstrapReceipt(options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<string> {
    return runCustomerMacStoreBootstrapReceipt(this.connectionOptions(Buffer.alloc(0),options));
  }
  private connectionOptions(input:Buffer,options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>,currentBootstrap=false):CustomerTartBootstrapOptions {
    return {helper:this.admission.helper,cloneDirectory:this.directory,vmChild:this.child,tartPid:this.pid,input,
      signal:options.signal,deadline:options.deadline,onOwnedChild:options.onOwnedChild,
      assertLive:async()=>{
        if(this.phase!=='running'||this.child.exitCode!==null||this.child.signalCode!==null)throw denied();
        const config=held(path.join(this.directory,'configuration.json'),16384),value=parseFactoryJson(config.toString('utf8')) as Record<string,unknown>;
        if(createHash('sha256').update(config).digest('hex')!==this.identity.configurationSha256||typeof value.bootstrapArchiveSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.bootstrapArchiveSha256)||currentBootstrap&&value.bootstrapArchiveSha256!==this.admission.bootstrapArchiveSha256)throw denied();
        const archive=held(path.join(this.directory,'bootstrap/customer-vendor-bootstrap.zip'),1048832);
        if(createHash('sha256').update(archive).digest('hex')!==value.bootstrapArchiveSha256)throw denied();
      },macVmRuntime:this.admission,macStoreRelay:{nonce:this.nonce,vmId:this.identity.vmId,configurationSha256:this.identity.configurationSha256}};
  }
  /** Cold source reloads must observe guestDidStop, not a saved RAM image. */
  async waitForGuestShutdown():Promise<void> {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      await Promise.race([this.closed,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Mini computer shutdown remains unconfirmed')),120000)})]);
      if(this.phase!=='stopped')throw Error('Mini computer must shut down before reopening development source');
      for(const name of ['state.json','state.vzvmsave']){
        try{fs.lstatSync(path.join(this.directory,name));throw Error('Saved mini computer state was preserved; cold shutdown is unconfirmed')}
        catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
      }
    }finally{clearTimeout(timer)}
  }
  async suspend():Promise<void> {
    if(this.closedBeforeRunning){await this.closed;return}
    this.control('suspend');let timer:ReturnType<typeof setTimeout>|undefined;
    try {await Promise.race([this.closed,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(denied()),120000)})])}
    finally {clearTimeout(timer)}
  }
  /** Positive child closure after a refused startup is not a guest shutdown. */
  get closedBeforeRunning():boolean {return this.startupFailureClosed}
  async openView(): Promise<void> {
    await this.assertLive();
    if (this.admission.mode !== 'desktop' || this.viewResult) throw denied();
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        this.viewResult = undefined;
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(denied()), 5000);
      this.viewResult = finish;
      try { this.control('view'); } catch { finish(denied()); }
    });
  }
  private control(action:'suspend'|'view'):void {
    if(this.child.exitCode!==null||this.child.signalCode!==null||this.child.stdin.destroyed)throw denied();
    this.child.stdin.write(JSON.stringify({kind:'aglit-mac-store-engine-control-v1',nonce:this.nonce,action})+'\n');
  }
}
