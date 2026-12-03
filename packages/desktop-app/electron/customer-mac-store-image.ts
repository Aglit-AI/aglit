import fs from 'node:fs';
import type {FileHandle} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {Readable,Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {app} from 'electron';
import {parseFactoryJson} from '../controller-support/customer-mac-factory-contract';
import {admitCustomerVendorManifest,customerMacVendorImageForDigest} from '../controller-support/customer-mac-vendor-contract';
import {isAdmittedMacVmRuntime,isCustomerMacStoreRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';

const registry='https://ghcr.io';
const refused=()=>Error('Verified App Store macOS image is unavailable');
const transientNetworkCodes=new Set(['UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH','EPIPE']);
function networkCode(error:unknown):string {
  const failure=error as NodeJS.ErrnoException|undefined;
  return (failure?.cause as NodeJS.ErrnoException|undefined)?.code??failure?.code??'';
}
// Retry connection-level failures and stop immediately on cancellation.
async function fetchWithRetry(url:string|URL,init:RequestInit&{signal:AbortSignal}):Promise<Response> {
  for(let attempt=1;;attempt++){
    try{return await fetch(url,init)}catch(error){
      const code=networkCode(error);
      if(init.signal.aborted||!transientNetworkCodes.has(code)||attempt>=6)throw error;
      console.warn(`[Desktop macOS VM] Image request to ${new URL(String(url)).hostname} failed with ${code}; retrying (${attempt}/5)`);
      await delay(attempt*2000,undefined,{signal:init.signal});
    }
  }
}
function localImageRuntime(admission?:Readonly<AdmittedMacStoreRuntime>):boolean {
  return app?.isPackaged===false&&process.env.AGLIT_LOCAL_DESKTOP_VM==='1'&&isAdmittedMacVmRuntime(admission)&&admission.mode==='desktop';
}
function imageRoot(admission?:Readonly<AdmittedMacStoreRuntime>):string {
  if(isAdmittedMacVmRuntime(admission)&&admission.mode==='desktop')return admission.vmRoot;
  if(!isCustomerMacStoreRuntime())throw refused();
  return path.join(os.homedir(),'Library/Application Support/Aglit Customer Host/store-native-vms');
}
interface Layer {readonly digest:string;readonly size:number;readonly mediaType:string;readonly annotations:Record<string,string>}
export function macStoreVendorLayers(bytes:Buffer,imageDigest:string):readonly Layer[] {
  const image=customerMacVendorImageForDigest(imageDigest);
  admitCustomerVendorManifest(bytes,imageDigest);
  // The whole immutable manifest digest is admitted above; its OCI layers are arrays.
  const value=JSON.parse(bytes.toString('utf8')) as {layers:Layer[]};
  const layers=value.layers;
  if(layers[0].mediaType!=='application/vnd.cirruslabs.tart.config.v1'||layers[0].size!==image.configLayerBytes||
    layers.at(-1)?.mediaType!=='application/vnd.cirruslabs.tart.nvram.v1'||layers.at(-1)!.size>134217728)throw refused();
  let diskBytes=0;
  for(const layer of layers.slice(1,-1)) {
    const count=Number(layer.annotations?.['org.cirruslabs.tart.uncompressed-size']);
    if(layer.mediaType!=='application/vnd.cirruslabs.tart.disk.v2'||!Number.isSafeInteger(count)||count<1||count>536870912||
      !/^sha256:[a-f0-9]{64}$/.test(layer.annotations?.['org.cirruslabs.tart.uncompressed-content-digest']??''))throw refused();
    diskBytes+=count;
  }
  if(diskBytes!==image.diskFileBytes||layers.some(row=>row.size>536870912))throw refused();
  return Object.freeze(layers.map(row=>Object.freeze({...row,annotations:Object.freeze({...row.annotations})})));
}
async function directory(value:string):Promise<void> {
  const stat=await fs.promises.lstat(value);
  if(!path.isAbsolute(value)||path.resolve(value)!==value||await fs.promises.realpath(value)!==value||!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(stat.mode&0o077))throw refused();
}
interface HeldVerifiedFile {readonly file:string;readonly handle:FileHandle;readonly stamp:string}
const verifiedStamp=(v:fs.BigIntStats)=>[v.dev,v.ino,v.uid,v.gid,v.mode,v.nlink,v.size,v.mtimeNs,v.ctimeNs].join(':');
async function assertVerifiedFile(value:HeldVerifiedFile):Promise<void> {
  if(verifiedStamp(await value.handle.stat({bigint:true}))!==value.stamp||verifiedStamp(await fs.promises.lstat(value.file,{bigint:true}))!==value.stamp||await fs.promises.realpath(value.file)!==value.file)throw refused();
}
async function verifiedFile(file:string,size:number,digest:string,retain=false):Promise<HeldVerifiedFile|undefined> {
  const before=await fs.promises.lstat(file,{bigint:true}),stamp=verifiedStamp(before);
  if(!before.isFile()||before.isSymbolicLink()||before.uid!==BigInt(process.getuid!())||before.nlink!==1n||(before.mode&0o077n)||before.size!==BigInt(size)||await fs.promises.realpath(file)!==file)throw refused();
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);let retained=false;
  try{
    if(verifiedStamp(await handle.stat({bigint:true}))!==stamp)throw refused();
    const hash=createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
    const value={file,handle,stamp};
    if(hash.digest('hex')!==digest)throw refused();await assertVerifiedFile(value);
    if(retain){retained=true;return value}
  }finally{if(!retained)await handle.close()}
}
function desktopImageCache(admission:Readonly<AdmittedMacStoreRuntime>,imageDigest:string):string {
  return path.join(admission.vmRoot,'.image-cache',customerMacVendorImageForDigest(imageDigest).digest);
}
async function cacheDirectory(value:string):Promise<void> {
  try{await fs.promises.mkdir(value,{mode:0o700})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
  await directory(value);
}
async function copyCacheFile(from:string,to:string,size:number):Promise<void> {
  try{await fs.promises.copyFile(from,to,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE_FORCE)}
  catch(error){
    const code=(error as NodeJS.ErrnoException).code;
    if(code==='EEXIST')return;
    if(!['EXDEV','ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(code??''))throw error;
    const capacity=await fs.promises.statfs(path.dirname(to),{bigint:true});
    if(capacity.bavail*capacity.bsize<BigInt(size)+10_000_000_000n)return;
    try{await fs.promises.copyFile(from,to,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE)}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
  }
}
async function seedDesktopImage(source:string,imageDigest:string,cache:string,explicit:boolean):Promise<void> {
  try{await directory(cache)}catch(error){if(!explicit&&(error as NodeJS.ErrnoException).code==='ENOENT')return;throw error}
  const image=customerMacVendorImageForDigest(imageDigest);
  const manifestPath=path.join(cache,'manifest.json');
  let manifest:HeldVerifiedFile|undefined;
  try{manifest=await verifiedFile(manifestPath,image.manifestBytes,imageDigest,true)}catch(error){if(!explicit&&(error as NodeJS.ErrnoException).code==='ENOENT')return;throw error}
  if(!manifest)throw refused();
  try{
    const contents=Buffer.alloc(image.manifestBytes);
    if((await manifest.handle.read(contents,0,contents.length,0)).bytesRead!==contents.length)throw refused();
    const layers=macStoreVendorLayers(contents,imageDigest);
    await assertVerifiedFile(manifest);
    try{await fs.promises.mkdir(source,{mode:0o700})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
    await directory(source);
    try{await fs.promises.writeFile(path.join(source,'manifest.json'),contents,{flag:'wx',mode:0o600})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
    for(const layer of layers){
      const name=layer.digest.slice(7)+'.blob',from=path.join(cache,name);
      try{
        const stat=await fs.promises.lstat(from);
        if(!stat.isFile()||stat.uid!==process.getuid?.()||(stat.mode&0o077)||stat.size!==layer.size)throw refused();
        if(explicit)await fs.promises.copyFile(from,path.join(source,name),fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
        else await copyCacheFile(from,path.join(source,name),layer.size);
      }catch(error){if(!['ENOENT','EEXIST'].includes((error as NodeJS.ErrnoException).code??''))throw error}
    }
  }finally{await manifest.handle.close()}
}
export interface CustomerMacStoreImageVerification {readonly bytes:number}
interface ImageVerification {readonly directory:string;readonly imageDigest:string;readonly held:Map<string,HeldVerifiedFile>}
const imageVerifications=new WeakMap<CustomerMacStoreImageVerification,ImageVerification>();
async function closeVerification(value:ImageVerification):Promise<void> {
  const closed=await Promise.allSettled([...value.held.values()].map(file=>file.handle.close()));value.held.clear();
  if(closed.some(result=>result.status==='rejected'))throw refused();
}
export async function releaseCustomerMacStoreImageVerification(receipt:CustomerMacStoreImageVerification):Promise<void> {
  const value=imageVerifications.get(receipt);if(!value)return;imageVerifications.delete(receipt);await closeVerification(value);
}
async function bytes(response:Response,maximum:number):Promise<Buffer> {
  if(!response.ok||!response.body)throw refused();
  const data:Buffer[]=[];let count=0;
  for await(const value of Readable.fromWeb(response.body as never)) {
    const chunk=Buffer.from(value);count+=chunk.length;if(count>maximum){await response.body.cancel().catch(()=>{});throw refused()}data.push(chunk);
  }
  return Buffer.concat(data);
}
const fileStamp=(v:fs.Stats)=>[v.dev,v.ino,v.uid,v.gid,v.mode,v.nlink,v.size,v.mtimeMs,v.ctimeMs].join(':');
async function interruptedRecord(file:string):Promise<Record<string,unknown>> {
  const before=await fs.promises.lstat(file);
  if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid?.()||before.nlink!==1||(before.mode&0o077)||before.size>4096||await fs.promises.realpath(file)!==file)throw refused();
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{if(fileStamp(await handle.stat())!==fileStamp(before))throw refused();const value=parseFactoryJson((await handle.readFile()).toString('utf8'));if(fileStamp(await handle.stat())!==fileStamp(before)||fileStamp(await fs.promises.lstat(file))!==fileStamp(before))throw refused();return value as Record<string,unknown>}finally{await handle.close()}
}
/** Only an interrupted stream whose original FD was joined and closed below
 * receives this custody record. Unknown/active partials are never deleted. */
async function cleanupInterruptedLayer(source:string,layer:Layer,assertLive:()=>Promise<void>):Promise<void> {
  const partial=path.join(source,layer.digest.slice(7)+'.blob.partial'),record=partial+'.interrupted.json';
  let stat:fs.Stats;
  try{stat=await fs.promises.lstat(partial)}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;try{await fs.promises.lstat(record);throw refused()}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}return}
  // An app exit or crash can kill the stream before its custody record is
  // written. Setup holds the VM's exclusive live lease here, so no other
  // transfer owns this partial; discard the orphan instead of refusing resume.
  let hasRecord=true;try{await fs.promises.lstat(record)}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;hasRecord=false}
  if(!hasRecord){
    if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||stat.nlink!==1||stat.size>layer.size)throw refused();
    await assertLive();await directory(source);
    if(fileStamp(await fs.promises.lstat(partial))!==fileStamp(stat))throw refused();
    console.warn(`[Desktop macOS VM] Discarding orphaned partial layer ${layer.digest.slice(7,19)} (${stat.size}/${layer.size} bytes) left by an earlier interrupted setup`);
    await fs.promises.unlink(partial);return;
  }
  const value=await interruptedRecord(record);
  if(!value||Object.keys(value).sort().join(',')!=='digest,expectedBytes,kind,partialStamp,source'||value.kind!=='aglit-mac-store-interrupted-layer-v1'||value.source!==source||value.digest!==layer.digest||value.expectedBytes!==layer.size||value.partialStamp!==fileStamp(stat)||!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||stat.nlink!==1||(stat.mode&0o077)||stat.size>layer.size)throw refused();
  await assertLive();await directory(source);
  if(fileStamp(await fs.promises.lstat(partial))!==fileStamp(stat))throw refused();
  await fs.promises.unlink(partial);await fs.promises.unlink(record);
}
async function transferLayer(source:string,layer:Layer,get:()=>Promise<Response>,signal:AbortSignal,assertLive:()=>Promise<void>,progress:(count:number)=>void):Promise<void> {
  await cleanupInterruptedLayer(source,layer,assertLive);await assertLive();
  const file=path.join(source,layer.digest.slice(7)+'.blob'),partial=file+'.partial',response=await get();
  let handle:FileHandle;
  try{handle=await fs.promises.open(partial,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600)}catch(error){await response.body?.cancel();throw error}
  const original=await handle.stat();let count=0,completed=false,after:fs.Stats|undefined,pendingWrite:Promise<void>=Promise.resolve();const hash=createHash('sha256');
  try{
    const length=response.headers.get('content-length');if(length!==null&&length!==String(layer.size))throw refused();
    const check=new Transform({transform(data,_,callback){count+=data.length;if(count>layer.size){callback(refused());return}hash.update(data);progress(count);callback(null,data)}});
    // Keep the owned FD until the stream has joined, including network failure.
    const output=new Writable({write(data:Buffer,_,done){
      pendingWrite=(async()=>{let offset=0;while(offset<data.length){const written=await handle.write(data,offset,data.length-offset);if(written.bytesWritten<1)throw refused();offset+=written.bytesWritten}})();
      pendingWrite.then(()=>done(),done);
    }});
    await pipeline(Readable.fromWeb(response.body as never),check,output,{signal});
    await handle.sync();if(count!==layer.size||hash.digest('hex')!==layer.digest.slice(7))throw refused();completed=true;
  }finally{
    await pendingWrite.catch(()=>{});after=await handle.stat();await handle.close();
    {
      if(!completed)await response.body?.cancel().catch(()=>{});
      const current=await fs.promises.lstat(partial);
      if(after.dev!==original.dev||after.ino!==original.ino||fileStamp(current)!==fileStamp(after))throw refused();
      await fs.promises.writeFile(partial+'.interrupted.json',JSON.stringify({kind:'aglit-mac-store-interrupted-layer-v1',source,digest:layer.digest,expectedBytes:layer.size,partialStamp:fileStamp(after)})+'\n',{flag:'wx',mode:0o600});
    }
  }
  await assertLive();await directory(source);if(fileStamp(await fs.promises.lstat(partial))!==fileStamp(after!))throw refused();await fs.promises.link(partial,file);await fs.promises.unlink(partial);await fs.promises.unlink(partial+'.interrupted.json');
}
/** Hold source-bound cached files after one full hash pass. Capacity credit and
 * acquisition share this private one-use receipt, with nanosecond custody checks;
 * the native import still independently checks every full hash. The caller must
 * release the receipt when capacity or acquisition fails before consumption. */
export async function verifyCustomerMacStoreImageCache(vmDirectory:string,imageDigest:string,admission?:Readonly<AdmittedMacStoreRuntime>):Promise<Readonly<CustomerMacStoreImageVerification>> {
  const image=customerMacVendorImageForDigest(imageDigest);
  const root=imageRoot(admission),id=path.basename(vmDirectory);
  if(! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)||vmDirectory!==path.join(root,id))throw refused();
  const value:ImageVerification={directory:vmDirectory,imageDigest,held:new Map()};
  const finish=(bytes:number)=>{const receipt=Object.freeze({bytes});imageVerifications.set(receipt,value);return receipt};
  try{
    await directory(vmDirectory);const source=path.join(vmDirectory,'source');
    if(isAdmittedMacVmRuntime(admission)&&admission.mode==='desktop'){
      const explicit=localImageRuntime(admission)&&process.env.AGLIT_DEV_MAC_VM_IMAGE_CACHE;
      await seedDesktopImage(source,imageDigest,explicit||desktopImageCache(admission,imageDigest),Boolean(explicit));
    }
    try{await directory(source)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return finish(0);throw error}
    const file=path.join(source,'manifest.json');let held:HeldVerifiedFile|undefined;
    try{held=await verifiedFile(file,image.manifestBytes,image.digest,true)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return finish(0);throw error}
    if(!held)throw refused();value.held.set(file,held);
    const manifest=Buffer.alloc(image.manifestBytes),read=await held.handle.read(manifest,0,manifest.length,0);
    if(read.bytesRead!==manifest.length)throw refused();await assertVerifiedFile(held);
    let total=0;
    for(const layer of macStoreVendorLayers(manifest,imageDigest)){
      const file=path.join(source,layer.digest.slice(7)+'.blob');
      try{const held=await verifiedFile(file,layer.size,layer.digest.slice(7),true);if(!held)throw refused();value.held.set(file,held);total+=layer.size}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
    }
    return finish(total);
  }catch(error){await closeVerification(value);throw error}
}

/** Retire only authenticated acquisition leaves after the caller proves the
 * native child closed successfully and committed this exact VM configuration.
 * Interrupted downloads, unknown leaves and every VM/identity/receipt stay put. */
export async function retireCustomerMacStoreImageSource(options:Readonly<{
  directory:string;imageDigest:string;assertCommitted:()=>Promise<void>;
}>,admission?:Readonly<AdmittedMacStoreRuntime>):Promise<Readonly<{removedBytes:number;removedFiles:number;retainedFiles:number}>> {
  const image=customerMacVendorImageForDigest(options.imageDigest),root=imageRoot(admission);
  const vmId=path.basename(options.directory);
  if(Object.keys(options).sort().join(',')!=='assertCommitted,directory,imageDigest'||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(vmId)||options.directory!==path.join(root,vmId))throw refused();
  const source=path.join(options.directory,'source');await directory(options.directory);await directory(source);await options.assertCommitted();
  const identity=(v:fs.BigIntStats)=>[v.dev,v.ino,v.uid,v.gid,v.mode].join(':');
  const originalVm=identity(await fs.promises.lstat(options.directory,{bigint:true})),originalSource=identity(await fs.promises.lstat(source,{bigint:true}));
  const live=async()=>{
    await options.assertCommitted();await directory(options.directory);await directory(source);
    if(identity(await fs.promises.lstat(options.directory,{bigint:true}))!==originalVm||identity(await fs.promises.lstat(source,{bigint:true}))!==originalSource)throw refused();
  };
  const manifest=await verifiedFile(path.join(source,'manifest.json'),image.manifestBytes,image.digest,true);if(!manifest)throw refused();
  let removedBytes=0,removedFiles=0;
  try{
    const bytes=Buffer.alloc(image.manifestBytes),read=await manifest.handle.read(bytes,0,bytes.length,0);
    if(read.bytesRead!==bytes.length)throw refused();await assertVerifiedFile(manifest);
    const layers=macStoreVendorLayers(bytes,options.imageDigest);
    let cache:string|undefined;
    if(isAdmittedMacVmRuntime(admission)&&admission.mode==='desktop'){
      try{
        const candidate=desktopImageCache(admission,options.imageDigest);
        await cacheDirectory(path.dirname(candidate));await cacheDirectory(candidate);await live();await assertVerifiedFile(manifest);
        try{await fs.promises.writeFile(path.join(candidate,'manifest.json'),bytes,{flag:'wx',mode:0o600})}
        catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;await verifiedFile(path.join(candidate,'manifest.json'),bytes.length,image.digest)}
        cache=candidate;
      }catch{console.warn('Desktop macOS image cache is unavailable; continuing setup cleanup')}
    }
    for(const layer of layers){
      await live();let file:HeldVerifiedFile|undefined;
      try{file=await verifiedFile(path.join(source,layer.digest.slice(7)+'.blob'),layer.size,layer.digest.slice(7),true)}
      catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error}
      if(!file)throw refused();
      try{
        await live();await assertVerifiedFile(manifest);await assertVerifiedFile(file);
        if(cache){
          try{await directory(cache);await copyCacheFile(file.file,path.join(cache,path.basename(file.file)),layer.size)}
          catch{cache=undefined;console.warn('Desktop macOS image could not be retained in the cache')}
          await live();await assertVerifiedFile(file);
        }
        await fs.promises.unlink(file.file);removedBytes+=layer.size;removedFiles++;
      }finally{await file.handle.close()}
    }
    await live();await assertVerifiedFile(manifest);
    const remaining=await fs.promises.readdir(source);
    return Object.freeze({removedBytes,removedFiles,retainedFiles:remaining.filter(leaf=>leaf!=='manifest.json').length});
  }finally{await manifest.handle.close()}
}

type ImageRange = {start:number;end:number;size:number};
type GetImageResource = (relative:string,signal?:AbortSignal,range?:ImageRange)=>Promise<Response>;
class InterruptedImageRange extends Error {}

/** Keep one bounded OCI layer in memory. Only verified bytes enter the native
 * importer, and a lost response can resume at the last received byte. */
async function downloadStreamedLayer(layer:Layer,get:GetImageResource,signal:AbortSignal,report:(count:number)=>void):Promise<Buffer> {
  const buffer=Buffer.allocUnsafe(layer.size);
  const transfers=new AbortController(),scope=AbortSignal.any([signal,transfers.signal]);
  const jobs=Math.min(4,Math.ceil(layer.size/(16*1024**2)));
  let completed=0;
  const parts=Array.from({length:jobs},async(_,index)=>{
    let at=Math.floor(index*layer.size/jobs);
    const end=Math.floor((index+1)*layer.size/jobs)-1;
    let consecutiveFailures=0;
    try{
      while(at<=end){
        scope.throwIfAborted();
        const previous=at,deadline=AbortSignal.timeout(120000);
        const requestSignal=AbortSignal.any([scope,deadline]);
        try{
          const response=await get(`blobs/${layer.digest}`,requestSignal,{start:at,end,size:layer.size});
          for await(const chunk of Readable.fromWeb(response.body as never,{signal:requestSignal})){
            if(chunk.length>end+1-at)throw refused();
            buffer.set(chunk,at);at+=chunk.length;completed+=chunk.length;
            report(completed);
          }
          if(at<=end)throw new InterruptedImageRange();
        }catch(error){
          scope.throwIfAborted();
          const code=networkCode(error);
          // A complete range with a bad trailer or an integrity/format error
          // must fail closed. Only transfer interruptions may request more bytes.
          if(at>end||!(error instanceof InterruptedImageRange||deadline.aborted||transientNetworkCodes.has(code)))throw error;
          consecutiveFailures=at===previous?consecutiveFailures+1:0;
          if(consecutiveFailures>=6)throw error;
          console.warn('[Desktop macOS VM] Retrying an interrupted image range');
          await delay(1000*Math.max(1,consecutiveFailures),undefined,{signal:scope});
        }
      }
    }catch(error){
      transfers.abort(error);
      throw error;
    }
  });
  try{
    await Promise.all(parts);
    scope.throwIfAborted();
    if(completed!==layer.size||createHash('sha256').update(buffer).digest('hex')!==layer.digest.slice(7))throw refused();
    return buffer;
  }finally{
    await Promise.allSettled(parts);
  }
}

/** The fixed public OCI reference is the existing product image authority. No
 * employee cache, external path, registry override or caller-selected URL enters
 * this sandbox acquisition path. The token exists only for anonymous public pull. */
export async function acquireCustomerMacStoreImage(options:Readonly<{
  directory:string;imageDigest:string;verification:Readonly<CustomerMacStoreImageVerification>;signal:AbortSignal;assertLive:()=>Promise<void>;
  progress:(downloadedBytes:number,phase:'download'|'verify')=>void;
  importImage:(stream?: (output:NodeJS.WritableStream,signal:AbortSignal)=>Promise<void>)=>Promise<void>;
  stream:boolean;
}>,admission?:Readonly<AdmittedMacStoreRuntime>):Promise<void> {
  if(!options||Object.keys(options).sort().join(',')!=='assertLive,directory,imageDigest,importImage,progress,signal,stream,verification')throw refused();
  if(options.stream&&(!isAdmittedMacVmRuntime(admission)||admission.mode!=='desktop'||options.verification.bytes!==0))throw refused();
  const image=customerMacVendorImageForDigest(options.imageDigest),repository=image.repository.slice('ghcr.io/'.length);
  const vmId=path.basename(options.directory),root=imageRoot(admission);
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(vmId)||options.directory!==path.join(root,vmId))throw refused();
  const verified=imageVerifications.get(options.verification);
  if(!verified||verified.directory!==options.directory||verified.imageDigest!==options.imageDigest)throw refused();
  imageVerifications.delete(options.verification);
  try{
    await directory(options.directory);await options.assertLive();
    const source=path.join(options.directory,'source');
    try{await fs.promises.mkdir(source,{mode:0o700})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
    await directory(source);
    if(options.verification.bytes===image.compressedBytes){
      for(const file of verified.held.values()){
        options.signal.throwIfAborted();await options.assertLive();await assertVerifiedFile(file);
      }
      options.progress(image.compressedBytes,'verify');
      options.signal.throwIfAborted();await options.assertLive();await options.importImage();return;
    }
    let token:Promise<string>|undefined;
    async function authorize() {
      const auth=await fetchWithRetry(`${registry}/token?service=ghcr.io&scope=repository:${repository}:pull`,{redirect:'error',credentials:'omit',signal:AbortSignal.any([options.signal,AbortSignal.timeout(30000)]),headers:{'Accept-Encoding':'identity'}});
      const authBytes=await bytes(auth,32768);
      try{const value=parseFactoryJson(authBytes.toString('utf8')) as Record<string,unknown>;if(!value||Object.keys(value).some(k=>!['token','expires_in','issued_at'].includes(k))||typeof value.token!=='string'||!/^[-A-Za-z0-9._~+/=]{1,16384}$/.test(value.token))throw refused();return value.token}finally{authBytes.fill(0)}
    }
    const get:GetImageResource=async(relative,signal=options.signal,range)=>{
      let refreshed=false;
      let url=new URL(`${registry}/v2/${repository}/${relative}`);
      for(let redirects=0;redirects<=4;redirects++){
        await options.assertLive();
        if(url.protocol!=='https:'||url.username||url.password||url.hash||url.href.length>16384||!['ghcr.io','pkg-containers.githubusercontent.com'].includes(url.hostname))throw refused();
        const registryToken=url.hostname==='ghcr.io'?(token??=authorize().catch(error=>{
          token=undefined;
          throw error;
        })):undefined;
        const response=await fetchWithRetry(url,{redirect:'manual',credentials:'omit',signal,headers:{
          'Accept-Encoding':'identity',
          ...(range?{Range:`bytes=${range.start}-${range.end}`}:{}),
          ...(registryToken?{Authorization:`Bearer ${await registryToken}`,Accept:'application/vnd.oci.image.manifest.v1+json'}:{}),
        }});
        if(response.status===401&&registryToken&&!refreshed){
          await response.body?.cancel();
          if(token===registryToken)token=undefined;
          refreshed=true;
          continue;
        }
        if(range&&[408,429,500,502,503,504].includes(response.status)){
          await response.body?.cancel();
          throw new InterruptedImageRange();
        }
        if([301,302,303,307,308].includes(response.status)){
          const location=response.headers.get('location');await response.body?.cancel();if(!location||redirects===4)throw refused();url=new URL(location,url);continue;
        }
        if(!response.ok||!response.body||!['','identity'].includes(response.headers.get('content-encoding')??'')){await response.body?.cancel();throw refused()}
        if(range){
          const length=response.headers.get('content-length');
          const full=response.status===200&&range.start===0&&range.end===range.size-1;
          const partial=response.status===206&&response.headers.get('content-range')===`bytes ${range.start}-${range.end}/${range.size}`;
          if((!full&&!partial)||(length!==null&&length!==String(range.end-range.start+1))){
            await response.body.cancel();
            throw refused();
          }
        }
        return response;
      }
      throw refused();
    };
    try{
      const manifest=await bytes(await get(`manifests/sha256:${image.digest}`),image.manifestBytes);
      const layers=macStoreVendorLayers(manifest,options.imageDigest);
      const manifestPath=path.join(source,'manifest.json');
      try{await fs.promises.writeFile(manifestPath,manifest,{flag:'wx',mode:0o600})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;await verifiedFile(manifestPath,manifest.length,image.digest)}
      let total=0;
      if(options.stream){
        await options.importImage(async(output,signal)=>{
          for(const layer of layers){
            signal.throwIfAborted();
            const data=await downloadStreamedLayer(layer,get,signal,count=>options.progress(total+count,'download'));
            await new Promise<void>((resolve,reject)=>output.write(data,error=>error?reject(error):resolve()));
            total+=data.length;
          }
          if(total!==image.compressedBytes)throw refused();
        });
        return;
      }
      for(const layer of layers){
        await directory(source);await options.assertLive();const digest=layer.digest.slice(7),file=path.join(source,digest+'.blob');
        try{
          const cached=verified.held.get(file);
          if(cached)await assertVerifiedFile(cached);else await verifiedFile(file,layer.size,digest);
          total+=layer.size;options.progress(total,'verify');continue;
        }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
        await transferLayer(source,layer,()=>get(`blobs/${layer.digest}`),options.signal,options.assertLive,count=>options.progress(total+count,'download'));total+=layer.size;
      }
      if(total!==image.compressedBytes)throw refused();await options.assertLive();await options.importImage();
    }finally{token=undefined}
  }finally{await closeVerification(verified)}
}
