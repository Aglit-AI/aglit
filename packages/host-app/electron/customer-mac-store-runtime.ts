import fs from 'node:fs';
import path from 'node:path';
import {execFile,spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import os from 'node:os';
import {parseFactoryJson,validateCustomerMacFactorySourceValue} from './customer-mac-factory-contract';
import vendorSchema from '../../../scripts/vm/mac/customer-vendor-bootstrap.schema.json';
import guestArchive from '../../host-setup-shared/src/contracts/customer-mac-store-guest-archive.cjs';
import {runCustomerTartBootstrap,runCustomerMacStoreVendorBootstrap,runCustomerMacStoreIdentity,runCustomerMacStoreAdminProbe,type CustomerTartBootstrapOptions} from './customer-tart-bootstrap-client';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {macStoreEngineCodePrefix,parseMacStoreEnginePackage,parseMacStoreEngineEvent} from '../../host-setup-shared/src/contracts/customer-mac-store-engine';

export const isCustomerMacStoreRuntime = () => process.platform === 'darwin' && (process as NodeJS.Process & {readonly mas?:boolean}).mas === true;
const execute = promisify(execFile);
const admittedPackages = new WeakSet<object>();
export interface AdmittedMacStoreRuntime {readonly helper:string;readonly bootstrapArchive:string;readonly bootstrapArchiveSha256:string;readonly bootstrapSha256:string;readonly bootstrapArchiveBytes:number;readonly bootstrapBytes:number}
const denied = () => Error('Signed App Store VM runtime is unavailable');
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
  if(!isCustomerMacStoreRuntime()||!path.isAbsolute(resources)||path.resolve(resources)!==resources||fs.realpathSync(resources)!==resources)throw denied();
  const bundle=path.resolve(resources,'../..'),helper=path.join(resources,'store-vm-engine');
  const descriptor=parseMacStoreEnginePackage(parseFactoryJson(held(path.join(resources,'store-vm-engine.json'),8192).toString('utf8')));
  if(descriptor.sourceCommit!==sourceCommit||descriptor.version!==version)throw denied();
  const archivePath=path.join(resources,'customer-vendor-bootstrap.zip');
  const archiveBytes=held(archivePath,1048832),archiveMetadata=held(path.join(resources,'customer-vendor-bootstrap-archive.json'),65536);
  const archive=parseFactoryJson(archiveMetadata.toString('utf8')) as Record<string,unknown>;
  if(!archive||Object.keys(archive).sort().join(',')!=='archiveBytes,archiveSha256,kind,nativeManifest'||archive.kind!=='aglit-mac-store-guest-bootstrap-archive-v1')throw denied();
  validateCustomerMacFactorySourceValue(archive.nativeManifest,vendorSchema.$defs.nativeManifest);
  const native=archive.nativeManifest as {bytes:number;sha256:string};
  const proof=guestArchive.verifyMacStoreGuestArchive(archiveBytes,{bytes:native.bytes,sha256:native.sha256});
  if(proof.archiveBytes!==archive.archiveBytes||proof.archiveSha256!==archive.archiveSha256)throw denied();
  const bytes=held(helper,8*1024**2),prefix=macStoreEngineCodePrefix(bytes);
  if(prefix.bytes!==descriptor.codePrefixBytes||prefix.sha256!==descriptor.codePrefixSha256)throw denied();
  const options={encoding:'utf8' as const,timeout:30000,maxBuffer:8192,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}};
  try {
    await execute('/usr/bin/codesign',['--verify','--deep','--strict',bundle],options);
    await execute('/usr/bin/codesign',['--verify','--strict','-R','=anchor apple generic and identifier "ai.aglit.desktop.store.vm-engine" and entitlement["com.apple.security.app-sandbox"] exists and entitlement["com.apple.security.inherit"] exists and entitlement["com.apple.security.virtualization"] exists',helper],options);
    const result=await execute(helper,['--context'],options);
    if(result.stderr.length||result.stdout.length>8192)throw denied();
    const value=parseMacStoreEngineEvent(parseFactoryJson(result.stdout.trim()));
    if(value.phase!=='context-ready')throw denied();
    if(!held(helper,8*1024**2).equals(bytes)||!held(archivePath,1048832).equals(archiveBytes)||!held(path.join(resources,'customer-vendor-bootstrap-archive.json'),65536).equals(archiveMetadata))throw denied();
  } catch { throw denied(); }
  const admitted=Object.freeze({helper,bootstrapArchive:archivePath,bootstrapArchiveSha256:proof.archiveSha256,bootstrapSha256:native.sha256,bootstrapArchiveBytes:proof.archiveBytes,bootstrapBytes:native.bytes});admittedPackages.add(admitted);return admitted;
}

export interface MacStoreVmIdentity {
  readonly vmId:string; readonly configurationSha256:string;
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
  private readonly identity:Readonly<MacStoreVmIdentity>;
  private readonly admission:Readonly<AdmittedMacStoreRuntime>;
  private readonly directory:string;
  constructor(admission:Readonly<AdmittedMacStoreRuntime>, identity:Readonly<MacStoreVmIdentity>) {
    if(!isCustomerMacStoreRuntime()||!admittedPackages.has(admission)||!identity||
      Object.keys(identity).sort().join(',')!=='configurationSha256,vmId'||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(identity.vmId)||
      !/^[a-f0-9]{64}$/.test(identity.configurationSha256))throw denied();
    this.identity=Object.freeze({...identity});this.admission=admission;
    const directory=path.join(os.homedir(),'Library/Application Support/Aglit Customer Host/store-native-vms',identity.vmId);this.directory=directory;
    const request={kind:'aglit-mac-store-engine-launch-v1',nonce:this.nonce,vmId:identity.vmId,
      vmDirectory:directory,configurationSha256:identity.configurationSha256};
    const child=spawn(admission.helper,['--run'],{env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},stdio:['pipe','pipe','pipe']});
    this.child=child;this.pid=child.pid??0;
    let resolveReady!:()=>void,rejectReady!:(error:Error)=>void,closed=false,invalid=false,eventCount=0,buffer=Buffer.alloc(0),stderrBytes=0;
    this.ready=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});
    // The handle remains available if readiness expires while the original
    // native child is saving or alive. No unjoined detached VM process.
    const timer=setTimeout(()=>rejectReady(denied()),30000);
    this.closed=new Promise<void>((resolve,reject)=>{
      child.once('error',()=>{clearTimeout(timer);rejectReady(denied());reject(denied())});
      child.once('close',(code,signal)=>{
        closed=true;clearTimeout(timer);buffer.fill(0);
        if(!invalid&&code===0&&signal===null&&stderrBytes===0&&['suspended','stopped'].includes(this.phase))resolve();
        else {rejectReady(denied());reject(denied())}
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
          if(++eventCount>32)throw denied();
          const packet=Buffer.from(buffer.subarray(0,end)),remaining=Buffer.from(buffer.subarray(end+1));buffer.fill(0);buffer=remaining;
          let value:ReturnType<typeof parseMacStoreEngineEvent>;
          try {value=parseMacStoreEngineEvent(parseFactoryJson(packet.toString('utf8')))} finally {packet.fill(0)}
          const failure=value.phase==='failed'||value.phase==='refused';
          if(value.pid!==this.pid||value.phase==='context-ready')throw denied();
          this.phase=value.phase;
          if(value.phase==='running'){clearTimeout(timer);resolveReady()}
          if(failure)rejectReady(denied());
        }
      } catch {invalid=true;rejectReady(denied())}
    });
    child.stderr.on('data',(chunk:Buffer)=>{invalid=true;stderrBytes+=chunk.length;chunk.fill(0);rejectReady(denied())});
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
    return Object.freeze({uuid:uuid.toUpperCase(),serial});
  }
  async probeAdmin(options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<void> {
    await runCustomerMacStoreAdminProbe(this.connectionOptions(Buffer.alloc(0),options));
  }
  async bootstrap(input:Buffer,options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):Promise<string> {
    return runCustomerMacStoreVendorBootstrap(this.connectionOptions(input,options),{archiveBytes:this.admission.bootstrapArchiveBytes,
      archiveSha256:this.admission.bootstrapArchiveSha256,bytes:this.admission.bootstrapBytes,sha256:this.admission.bootstrapSha256});
  }
  private connectionOptions(input:Buffer,options:Readonly<{signal:AbortSignal;deadline:number;onOwnedChild?:(child:import('node:child_process').ChildProcess)=>void}>):CustomerTartBootstrapOptions {
    return {helper:this.admission.helper,cloneDirectory:this.directory,vmChild:this.child,tartPid:this.pid,input,
      signal:options.signal,deadline:options.deadline,onOwnedChild:options.onOwnedChild,
      assertLive:async()=>{
        if(this.phase!=='running'||this.child.exitCode!==null||this.child.signalCode!==null)throw denied();
        const config=held(path.join(this.directory,'configuration.json'),16384),value=parseFactoryJson(config.toString('utf8')) as Record<string,unknown>;
        if(createHash('sha256').update(config).digest('hex')!==this.identity.configurationSha256||value.bootstrapArchiveSha256!==this.admission.bootstrapArchiveSha256)throw denied();
        const archive=held(path.join(this.directory,'bootstrap/customer-vendor-bootstrap.zip'),1048832);
        if(createHash('sha256').update(archive).digest('hex')!==this.admission.bootstrapArchiveSha256)throw denied();
      },macStoreRelay:{nonce:this.nonce,vmId:this.identity.vmId,configurationSha256:this.identity.configurationSha256}};
  }
  show():void {this.control('show')}
  async suspend():Promise<void> {
    this.control('suspend');let timer:ReturnType<typeof setTimeout>|undefined;
    try {await Promise.race([this.closed,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(denied()),120000)})])}
    finally {clearTimeout(timer)}
  }
  private control(action:'show'|'suspend'):void {
    if(this.child.exitCode!==null||this.child.signalCode!==null||this.child.stdin.destroyed)throw denied();
    this.child.stdin.write(JSON.stringify({kind:'aglit-mac-store-engine-control-v1',nonce:this.nonce,action})+'\n');
  }
}
