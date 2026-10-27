import fs from 'node:fs';
import type {FileHandle} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {Readable,Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {parseFactoryJson} from './customer-mac-factory-contract';
import {admitCustomerVendorManifest,customerMacVendorImageForDigest} from './customer-mac-vendor-contract';
import {isCustomerMacStoreRuntime} from './customer-mac-store-runtime';

const registry='https://ghcr.io';
const refused=()=>Error('Verified App Store macOS image is unavailable');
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
async function verifiedFile(file:string,size:number,digest:string):Promise<void> {
  const before=await fs.promises.lstat(file);
  const stamp=(v:fs.Stats)=>[v.dev,v.ino,v.uid,v.mode,v.nlink,v.size,v.mtimeMs,v.ctimeMs].join(':');
  if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid?.()||before.nlink!==1||(before.mode&0o077)||before.size!==size||await fs.promises.realpath(file)!==file)throw refused();
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    if(stamp(await handle.stat())!==stamp(before))throw refused();
    const hash=createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
    if(hash.digest('hex')!==digest||stamp(await handle.stat())!==stamp(before)||stamp(await fs.promises.lstat(file))!==stamp(before))throw refused();
  }finally{await handle.close()}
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
/** Credit only complete source-bound cached layers, never arbitrary file sizes
 * or an interrupted download. The native import still checks every full hash. */
export async function verifiedCustomerMacStoreImageBytes(vmDirectory:string,imageDigest:string):Promise<number> {
  const image=customerMacVendorImageForDigest(imageDigest);
  const root=path.join(os.homedir(),'Library/Application Support/Aglit Customer Host/store-native-vms'),id=path.basename(vmDirectory);
  if(!isCustomerMacStoreRuntime()||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)||vmDirectory!==path.join(root,id))throw refused();
  await directory(vmDirectory);const source=path.join(vmDirectory,'source');
  try{await directory(source)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 0;throw error}
  const file=path.join(source,'manifest.json');
  try{await verifiedFile(file,image.manifestBytes,image.digest)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 0;throw error}
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);let manifest:Buffer;
  try{const before=await handle.stat();if(before.size!==image.manifestBytes)throw refused();manifest=Buffer.alloc(before.size);const read=await handle.read(manifest,0,manifest.length,0);if(read.bytesRead!==manifest.length||fileStamp(await handle.stat())!==fileStamp(before)||fileStamp(await fs.promises.lstat(file))!==fileStamp(before))throw refused()}finally{await handle.close()}
  let total=0;
  for(const layer of macStoreVendorLayers(manifest!,imageDigest)){
    try{await verifiedFile(path.join(source,layer.digest.slice(7)+'.blob'),layer.size,layer.digest.slice(7));total+=layer.size}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
  }
  return total;
}

/** The fixed public OCI reference is the existing product image authority. No
 * employee cache, external path, registry override or caller-selected URL enters
 * this sandbox acquisition path. The token exists only for anonymous public pull. */
export async function acquireCustomerMacStoreImage(options:Readonly<{
  directory:string;imageDigest:string;signal:AbortSignal;assertLive:()=>Promise<void>;
  progress:(downloadedBytes:number,phase:'download'|'verify')=>void;importImage:()=>Promise<void>;
}>):Promise<void> {
  if(!options||!isCustomerMacStoreRuntime()||Object.keys(options).sort().join(',')!=='assertLive,directory,imageDigest,importImage,progress,signal')throw refused();
  const image=customerMacVendorImageForDigest(options.imageDigest),repository=image.repository.slice('ghcr.io/'.length);
  const vmId=path.basename(options.directory),root=path.join(os.homedir(),'Library/Application Support/Aglit Customer Host/store-native-vms');
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(vmId)||options.directory!==path.join(root,vmId))throw refused();
  await directory(options.directory);await options.assertLive();
  const source=path.join(options.directory,'source');
  try{await fs.promises.mkdir(source,{mode:0o700})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
  await directory(source);
  const auth=await fetch(`${registry}/token?service=ghcr.io&scope=repository:${repository}:pull`,{redirect:'error',credentials:'omit',signal:options.signal,headers:{'Accept-Encoding':'identity'}});
  const authBytes=await bytes(auth,32768);
  let token:string;
  try{const value=parseFactoryJson(authBytes.toString('utf8')) as Record<string,unknown>;if(!value||Object.keys(value).some(k=>!['token','expires_in','issued_at'].includes(k))||typeof value.token!=='string'||!/^[-A-Za-z0-9._~+/=]{1,16384}$/.test(value.token))throw refused();token=value.token}finally{authBytes.fill(0)}
  const get=async(relative:string):Promise<Response>=>{
    let url=new URL(`${registry}/v2/${repository}/${relative}`);
    for(let redirects=0;redirects<=4;redirects++){
      await options.assertLive();
      if(url.protocol!=='https:'||url.username||url.password||url.hash||url.href.length>16384||!['ghcr.io','pkg-containers.githubusercontent.com'].includes(url.hostname))throw refused();
      const response=await fetch(url,{redirect:'manual',credentials:'omit',signal:options.signal,headers:{'Accept-Encoding':'identity',...(url.hostname==='ghcr.io'?{Authorization:`Bearer ${token}`,Accept:'application/vnd.oci.image.manifest.v1+json'}:{})}});
      if([301,302,303,307,308].includes(response.status)){
        const location=response.headers.get('location');await response.body?.cancel();if(!location||redirects===4)throw refused();url=new URL(location,url);continue;
      }
      if(!response.ok||!response.body||!['','identity'].includes(response.headers.get('content-encoding')??'')){await response.body?.cancel();throw refused()}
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
    for(const layer of layers){
      await directory(source);await options.assertLive();const digest=layer.digest.slice(7),file=path.join(source,digest+'.blob');
      try{
        await verifiedFile(file,layer.size,digest);total+=layer.size;options.progress(total,'verify');continue;
      }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
      await transferLayer(source,layer,()=>get(`blobs/${layer.digest}`),options.signal,options.assertLive,count=>options.progress(total+count,'download'));total+=layer.size;
    }
    if(total!==image.compressedBytes)throw refused();await options.assertLive();await options.importImage();
  }finally{token=''}
}
