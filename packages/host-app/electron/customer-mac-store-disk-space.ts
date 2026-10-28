import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import type {MacStoreGuestRecord} from './customer-mac-store-consumer';
import {completedCustomerMacStoreImage,isAdmittedCustomerMacStoreRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import {parseCustomerLocalOsPrincipal} from './customer-local-os-owner';
import {customerMacVendorImageForDigest} from './customer-mac-vendor-contract';

const minimumBytes=80_000_000_000,maximumBytes=1024**4,active=new Set<string>();
const unavailable=()=>Error('Aglit couldn’t verify this mini computer’s disk expansion. Its existing disk and setup are preserved.');
const uncertain=()=>Error('The previous mini computer disk expansion is unconfirmed. Its disk and saved setup are preserved.');
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const keys=(value:unknown,expected:string):value is Record<string,any>=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===expected);
const identity=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink].join(':');
const stamp=(s:fs.BigIntStats)=>[identity(s),s.size,s.mtimeNs,s.ctimeNs].join(':');
const diskBytes=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>0&&Number(value)<=maximumBytes;
const commandSignals=new Set([null,'SIGINT','SIGTERM','SIGKILL','SIGABRT','SIGSEGV','SIGBUS','SIGPIPE','SIGHUP']);
type Binding={admission:Readonly<AdmittedMacStoreRuntime>;record:Readonly<MacStoreGuestRecord>};
type Dependencies=Binding&{signal:AbortSignal;assertIdle():Promise<void>;onOwnedChild(child:ChildProcess):void};
type Outcome={code:number|null;signal:NodeJS.Signals|null;childClosed:true;spawnError:boolean;canceled:boolean;timedOut:boolean;outputSha256:string};
type Result=Outcome&{stdout:Buffer};

function privateDirectory(file:string){
 const s=fs.lstatSync(file,{bigint:true});
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==BigInt(process.getuid!())||(s.mode&0o077n)||fs.realpathSync(file)!==file)throw unavailable();
 return s;
}
function privateFile(file:string,maximum?:number){
 const s=fs.lstatSync(file,{bigint:true});
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.uid!==BigInt(process.getuid!())||(s.mode&0o777n)!==0o600n||s.size<1n||maximum!==undefined&&s.size>BigInt(maximum)||fs.realpathSync(file)!==file)throw unavailable();
 return s;
}
function held(file:string,maximum:number){
 const before=privateFile(file,maximum),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before))throw unavailable();const bytes=fs.readFileSync(fd);
  if(bytes.length!==Number(before.size)||stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(privateFile(file,maximum))!==stamp(before))throw unavailable();return bytes;
 }finally{fs.closeSync(fd)}
}
function context({admission,record}:Binding){
 if(process.platform!=='darwin'||process.arch!=='arm64'||!isAdmittedCustomerMacStoreRuntime(admission)||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(record.nativeVmId)||record.vmId!=='aglit-'+record.nativeVmId||
  !record.configurationSha256||!/^[a-f0-9]{64}$/.test(record.configurationSha256))throw unavailable();
 const owner=parseCustomerLocalOsPrincipal(record.owner);
 if(owner.uid!==process.getuid!()||customerMacVendorImageForDigest(record.imageDigest).diskFormat!=='asif')throw unavailable();
 const root=path.join(os.homedir(),'Library/Application Support/Aglit Customer Host/store-native-vms'),directory=path.join(root,record.nativeVmId);
 privateDirectory(root);const directoryIdentity=identity(privateDirectory(directory));
 const complete=completedCustomerMacStoreImage(admission,record.nativeVmId,record.imageDigest);
 if(!complete||complete.configurationSha256!==record.configurationSha256||digest(held(path.join(directory,'configuration.json'),16384))!==record.configurationSha256)throw unavailable();
 const disk=path.join(directory,'disk.img'),diskIdentity=identity(privateFile(disk));
 const binding={nativeVmId:record.nativeVmId,vmId:record.vmId,imageDigest:record.imageDigest,configurationSha256:record.configurationSha256,
  owner:{kind:owner.kind,uid:owner.uid,installationId:owner.installationId,hostBinding:owner.hostBinding},directoryIdentity,diskIdentity,
  importClosedSha256:digest(held(path.join(directory,'image-import-closed.json'),8192))};
 return {directory,disk,binding,attempt:path.join(directory,'disk-space-attempt.json'),closed:path.join(directory,'disk-space-closed.json')};
}
function readOptional(file:string){try{return held(file,16384)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error}}
function receipt(c:ReturnType<typeof context>){
 const raw=readOptional(c.attempt),closed=readOptional(c.closed);
 if(!raw&&!closed)return;
 if(!raw||!closed)throw uncertain();
 const attempt=JSON.parse(raw.toString('utf8')),result=JSON.parse(closed.toString('utf8'));
 if(!keys(attempt,'beforeBytes,binding,kind,operation,targetBytes')||attempt.kind!=='aglit-mac-store-disk-space-attempt-v1'||
  !['grow','verify'].includes(attempt.operation)||attempt.targetBytes!==minimumBytes||!diskBytes(attempt.beforeBytes)||JSON.stringify(attempt.binding)!==JSON.stringify(c.binding)||
  !keys(result,'afterBytes,afterDiskIdentity,canceled,childClosed,code,intentSha256,kind,outputSha256,passed,signal,spawnError,timedOut')||
  result.kind!=='aglit-mac-store-disk-space-closed-v1'||result.intentSha256!==digest(raw)||result.childClosed!==true||
  !(result.code===null||Number.isInteger(result.code)&&result.code>=-65535&&result.code<=255)||!commandSignals.has(result.signal)||
  !['canceled','spawnError','timedOut','passed'].every(key=>typeof result[key]==='boolean')||!/^[a-f0-9]{64}$/.test(result.outputSha256)||
  !(result.afterBytes===null||diskBytes(result.afterBytes))||!(result.afterDiskIdentity===null||result.afterDiskIdentity===c.binding.diskIdentity))throw uncertain();
 if(result.passed!==true||result.code!==0||result.signal!==null||result.spawnError||result.canceled||result.timedOut||
  result.afterDiskIdentity!==c.binding.diskIdentity||result.afterBytes<minimumBytes||attempt.operation==='grow'&&result.afterBytes!==minimumBytes)throw uncertain();
 return result;
}
/** Metadata-only maintenance hint. It never authorizes a VM or disk operation. */
export function isCustomerMacStoreDiskSpaceReady(deps:Binding):boolean{
 try{return Boolean(receipt(context(deps)))}catch{return false}
}
function write(file:string,value:object){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 const parent=fs.openSync(path.dirname(file),fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(parent)}finally{fs.closeSync(parent)}
}
function finiteJson(value:unknown,depth=0):void{
 if(depth>16)throw unavailable();
 if(value===null||typeof value==='boolean')return;
 if(typeof value==='number'){if(!Number.isFinite(value))throw unavailable();return}
 if(typeof value==='string'){if(Buffer.byteLength(value)>16384)throw unavailable();return}
 if(Array.isArray(value)){if(value.length>2048)throw unavailable();for(const item of value)finiteJson(item,depth+1);return}
 if(value&&typeof value==='object'){const entries=Object.entries(value);if(entries.length>2048)throw unavailable();for(const [key,item]of entries){if(key.length>256)throw unavailable();finiteJson(item,depth+1)}return}
 throw unavailable();
}
async function command(deps:Dependencies,executable:'/usr/sbin/diskutil'|'/usr/bin/plutil',args:string[],input?:Buffer):Promise<Result>{
 await deps.assertIdle();if(deps.signal.aborted)throw unavailable();
 return new Promise((resolve,reject)=>{
  const child=spawn(executable,args,{stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C',LC_ALL:'C'}});
  const chunks:Buffer[]=[],outputHash=createHash('sha256');let bytes=0,spawnError=false,canceled=false,timedOut=false,overflow=false,closed=false;
  let terminate:ReturnType<typeof setTimeout>|undefined,kill:ReturnType<typeof setTimeout>|undefined,join:ReturnType<typeof setTimeout>|undefined;
  const stop=()=>{if(closed)return;child.kill('SIGINT');terminate??=setTimeout(()=>{if(!closed)child.kill('SIGTERM')},10000);kill??=setTimeout(()=>{if(!closed)child.kill('SIGKILL')},20000);
   join??=setTimeout(()=>{if(!closed)reject(Error('Mini computer disk utility cleanup is unconfirmed. Its disk is preserved.'))},30000);};
  const abort=()=>{canceled=true;stop()};
  const timer=setTimeout(()=>{timedOut=true;stop()},executable==='/usr/sbin/diskutil'?600000:30000);
  child.once('error',()=>{spawnError=true});child.stdin.on('error',()=>{spawnError=true;stop()});
  for(const stream of [child.stdout,child.stderr])stream.on('error',()=>{spawnError=true;stop()});
  child.stdout.on('data',(chunk:Buffer)=>{outputHash.update(chunk);bytes+=chunk.length;if(bytes<=1024*1024)chunks.push(Buffer.from(chunk));else{overflow=true;stop()}});
  child.stderr.on('data',(chunk:Buffer)=>{outputHash.update(chunk);bytes+=chunk.length;if(bytes>1024*1024){overflow=true;stop()}});
  child.once('close',(code,signal)=>{closed=true;clearTimeout(timer);clearTimeout(terminate);clearTimeout(kill);clearTimeout(join);deps.signal.removeEventListener('abort',abort);
   const outcome:Outcome={code,signal,childClosed:true,spawnError,canceled,timedOut,outputSha256:outputHash.digest('hex')};
   if(code!==0||signal!==null||spawnError||canceled||timedOut||overflow)reject(Object.assign(unavailable(),{diskSpaceOutcome:outcome}));
   else resolve({...outcome,stdout:Buffer.concat(chunks)});
  });
  deps.signal.addEventListener('abort',abort,{once:true});
  try{deps.onOwnedChild(child)}catch{spawnError=true;stop()}
  if(deps.signal.aborted)abort();child.stdin.end(input);
 });
}
async function plist(deps:Dependencies,bytes:Buffer):Promise<Record<string,any>>{
 const result=await command(deps,'/usr/bin/plutil',['-convert','json','-o','-','-'],bytes),value=JSON.parse(result.stdout.toString('utf8'));
 finiteJson(value);if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();return value;
}
async function capacity(deps:Dependencies,file:string){
 const result=await command(deps,'/usr/sbin/diskutil',['image','--plist','info',file]),value=await plist(deps,result.stdout);
 const nested=value['Size Info']?.['Total Bytes'],plain=value.Size,total=nested??plain;
 if(!diskBytes(total)||nested!==undefined&&plain!==undefined&&nested!==plain)throw unavailable();return{bytes:total,outcome:result};
}
/** Grow the original detached ASIF image and its filesystem to a fixed minimum.
 * No image path, size, shrink mode, mount, privilege or permission is selectable. */
export async function ensureCustomerMacStoreDiskSpace(deps:Dependencies):Promise<void>{
 if(active.has(deps.record.nativeVmId))throw unavailable();active.add(deps.record.nativeVmId);
 try{
  await deps.assertIdle();const c=context(deps);
  const idle=async()=>{await deps.assertIdle();const now=context(deps);if(JSON.stringify(now.binding)!==JSON.stringify(c.binding))throw unavailable();
   for(const leaf of ['state.vzvmsave','state.json']){try{fs.lstatSync(path.join(c.directory,leaf));throw Error('Shut down this mini computer normally before expanding its disk. Its saved memory is preserved.')}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}}
  };
  await idle();const previous=receipt(c),before=await capacity(deps,c.disk);await idle();
  if(previous){if(before.bytes<minimumBytes)throw uncertain();return}
  const attempt={kind:'aglit-mac-store-disk-space-attempt-v1',binding:c.binding,operation:before.bytes<minimumBytes?'grow':'verify',beforeBytes:before.bytes,targetBytes:minimumBytes};
  write(c.attempt,attempt);const intentSha256=digest(held(c.attempt,16384));
  let result:Outcome=before.outcome,afterBytes:number|null=null,passed=false,afterDiskIdentity:string|null=null,canClose=before.bytes>=minimumBytes;
  try{
   if(before.bytes<minimumBytes){await idle();result=await command(deps,'/usr/sbin/diskutil',['image','--plist','resize','--size','80GB',c.disk]);canClose=true;await plist(deps,(result as Result).stdout)}
   await idle();const after=await capacity(deps,c.disk);await idle();afterBytes=after.bytes;afterDiskIdentity=identity(privateFile(c.disk));
   if(afterBytes<minimumBytes||(before.bytes<minimumBytes?afterBytes!==minimumBytes:afterBytes!==before.bytes)||afterDiskIdentity!==c.binding.diskIdentity)throw unavailable();passed=true;
  }catch(error){
   const failure=error instanceof Error?Object.getOwnPropertyDescriptor(error,'diskSpaceOutcome')?.value:undefined;
   if(failure){result=failure;canClose=true;}
   // A utility that has not actually closed cannot produce a closure witness.
   if(error instanceof Error&&error.message.includes('cleanup is unconfirmed')){canClose=false;throw error;}
   throw error;
  }finally{
   if(canClose&&result.childClosed===true)write(c.closed,{kind:'aglit-mac-store-disk-space-closed-v1',intentSha256,...result,stdout:undefined,afterBytes,afterDiskIdentity,passed});
  }
  if(!receipt(c))throw uncertain();
 }finally{active.delete(deps.record.nativeVmId)}
}
