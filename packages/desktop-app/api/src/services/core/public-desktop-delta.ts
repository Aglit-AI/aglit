import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {CancellationToken} from 'builder-util-runtime';
import {GenericDifferentialDownloader} from 'electron-updater/out/differentialDownloader/GenericDifferentialDownloader';
import {parseReceipt,publicReleaseUrl,type ReleaseReceipt} from '../../../../../../scripts/deploy/github-package-contract.cjs';
import type {NodeHttpExecutor} from './node-http-executor';
import type {PublicDesktopTransferProgress} from './public-desktop-transfer';
import {assertDesktopDownloadCapacity} from './public-desktop-download-capacity';

export type PublicDesktopDeltaBaseline = {archivePath:string;receipt:ReleaseReceipt};
const MAP_LIMIT=8*1024*1024;
const same=(a:fs.Stats,b:fs.Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.nlink===b.nlink;

async function hashFile(fd:number,asset:ReleaseReceipt['assets'][number]):Promise<void> {
  const before=fs.fstatSync(fd),sha256=crypto.createHash('sha256'),sha512=crypto.createHash('sha512');
  if(!before.isFile()||before.nlink!==1||before.size!==asset.size)throw Error('Delta file differs from its receipt');
  let size=0;
  for await(const bytes of fs.createReadStream('',{fd,autoClose:false,start:0})){
    size+=bytes.length;if(size>asset.size)throw Error('Delta file exceeds its receipt');
    sha256.update(bytes);sha512.update(bytes);
  }
  if(size!==asset.size||!same(before,fs.fstatSync(fd))||sha256.digest('hex')!==asset.sha256||sha512.digest('base64')!==asset.sha512)throw Error('Delta file differs from its receipt');
}

/** Reuse only the exact freshly offered public receipt, without creating a ZIP.
 * A missing, changed or incompatible cache stays a normal full-download miss.
 * This reader never retires a baseline held by another runtime or pending update. */
export async function reusePublicDesktopZipBaseline(input:{baseline:unknown;receipt:ReleaseReceipt;profileRoot:string}):Promise<string|null> {
  let fd:number|undefined;
  try {
    const platform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
    if(!platform||!input||Object.keys(input).sort().join(',')!=='baseline,profileRoot,receipt'||typeof input.profileRoot!=='string'||!path.isAbsolute(input.profileRoot)||
        !input.baseline||typeof input.baseline!=='object'||Array.isArray(input.baseline))return null;
    const baseline=input.baseline as PublicDesktopDeltaBaseline;
    if(Object.keys(baseline).sort().join(',')!=='archivePath,receipt'||typeof baseline.archivePath!=='string'||!path.isAbsolute(baseline.archivePath))return null;
    const old=parseReceipt(baseline.receipt),next=parseReceipt(input.receipt);
    const ordered=(value:unknown):unknown=>Array.isArray(value)?value.map(ordered):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,field])=>[key,ordered(field)])):value;
    if(next.package!=='desktop-app'||next.platform!==platform||JSON.stringify(ordered(old))!==JSON.stringify(ordered(next)))return null;
    const canonical=(value:string)=>platform==='win'?value.toLowerCase():value;
    const profile=path.resolve(input.profileRoot),root=path.join(profile,'deploy','managed-updates'),archive=path.resolve(baseline.archivePath),asset=next.assets[platform==='mac'?1:2];
    if(canonical(fs.realpathSync(profile))!==canonical(profile)||canonical(fs.realpathSync(root))!==canonical(root)||
        !canonical(archive).startsWith(canonical(root)+path.sep)||path.basename(archive)!==asset.name||canonical(fs.realpathSync(archive))!==canonical(archive))return null;
    const stamp=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].join(':');
    const named=fs.lstatSync(archive,{bigint:true});
    if(!named.isFile()||named.isSymbolicLink()||named.nlink!==1n||named.size!==BigInt(asset.size))return null;
    fd=fs.openSync(archive,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    const held=fs.fstatSync(fd,{bigint:true});if(stamp(held)!==stamp(named))return null;
    const sha256=crypto.createHash('sha256'),sha512=crypto.createHash('sha512'),buffer=Buffer.alloc(64*1024),deadline=Date.now()+120000;let size=0;
    for(;;){
      if(Date.now()>deadline)return null;
      const count=await new Promise<number>((resolve,reject)=>fs.read(fd!,buffer,0,buffer.length,size,(error,read)=>error?reject(error):resolve(read)));
      if(Date.now()>deadline)return null;
      if(!count)break;
      size+=count;if(size>asset.size)throw Error('Warm public ZIP exceeded its receipt');
      sha256.update(buffer.subarray(0,count));sha512.update(buffer.subarray(0,count));
    }
    if(size!==asset.size||sha256.digest('hex')!==asset.sha256||sha512.digest('base64')!==asset.sha512||
        stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(held)||stamp(fs.lstatSync(archive,{bigint:true}))!==stamp(held))return null;
    return archive;
  }catch{return null;}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}

async function blockmap(repository:string,receipt:ReleaseReceipt,signal:AbortSignal) {
  const asset=receipt.assets[2];
  if(asset.size>MAP_LIMIT||!asset.name.endsWith('.zip.blockmap'))throw Error('Bounded Mac ZIP blockmap required');
  const response=await fetch(repository+'/releases/download/v'+receipt.version+'/'+asset.name,{
    headers:{Accept:'application/octet-stream','User-Agent':'Aglit-Desktop-Updater'},signal,credentials:'omit',
  });
  if(!response.ok||!response.body)throw Error('Public ZIP blockmap unavailable');
  const reader=response.body.getReader(),chunks:Buffer[]=[];let size=0;
  try{for(;;){const value=await reader.read();if(value.done)break;size+=value.value.length;if(size>asset.size)throw Error('Public ZIP blockmap exceeds its receipt');chunks.push(Buffer.from(value.value));}}
  finally{await reader.cancel();}
  const bytes=Buffer.concat(chunks);
  if(size!==asset.size||crypto.createHash('sha256').update(bytes).digest('hex')!==asset.sha256||crypto.createHash('sha512').update(bytes).digest('base64')!==asset.sha512)throw Error('Public ZIP blockmap differs from its receipt');
  const map=JSON.parse(gunzipSync(bytes,{maxOutputLength:16*1024*1024}).toString('utf8'));
  // ZIP blockmaps describe one complete file. Bound the planner's work before
  // passing metadata to the existing differential engine; filenames are not paths.
  if(!map||Object.keys(map).sort().join(',')!=='files,version'||map.version!=='2'||!Array.isArray(map.files)||map.files.length!==1)throw Error('Invalid ZIP blockmap');
  const file=map.files[0];
  if(!file||Object.keys(file).sort().join(',')!=='checksums,name,offset,sizes'||file.name!=='file'||file.offset!==0||!Array.isArray(file.sizes)||!Array.isArray(file.checksums)||!file.sizes.length||file.sizes.length>500000||file.sizes.length!==file.checksums.length)throw Error('Invalid ZIP blockmap');
  let total=0;
  for(let i=0;i<file.sizes.length;i++){
    const count=file.sizes[i];
    if(!Number.isSafeInteger(count)||count<1||count>1024*1024||typeof file.checksums[i]!=='string'||!/^[A-Za-z0-9+/]{24}$/.test(file.checksums[i]))throw Error('Invalid ZIP blockmap');
    total+=count;if(total>receipt.assets[1].size)throw Error('ZIP blockmap exceeds its inspected file');
  }
  if(total!==receipt.assets[1].size)throw Error('ZIP blockmap does not cover its inspected file');
  return map;
}

/** The differential engine expects Electron's redirect events. Our Node
 * executor returns the first HTTP response, so admit the public asset's final
 * URL before asking that engine for byte ranges. Signed CDN query parameters
 * stay in memory; the complete reconstructed ZIP still has both receipt hashes. */
async function publicZipUrl(repository:string,receipt:ReleaseReceipt,signal:AbortSignal):Promise<URL> {
  let url=new URL(repository+'/releases/download/v'+receipt.version+'/'+receipt.assets[1].name);
  const hosts=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com']);
  for(let redirects=0;redirects<=8;redirects++) {
    if(url.protocol!=='https:'||url.username||url.password||url.port||!hosts.has(url.hostname))throw Error('Public ZIP redirect unavailable');
    const response=await fetch(url,{method:'HEAD',redirect:'manual',credentials:'omit',signal,headers:{'User-Agent':'Aglit-Desktop-Updater'}});
    try {
      if([301,302,303,307,308].includes(response.status)) {
        const location=response.headers.get('location');if(!location)throw Error('Public ZIP redirect unavailable');
        url=new URL(location,url);continue;
      }
      if(response.status!==200||response.headers.get('content-length')!==String(receipt.assets[1].size))throw Error('Public ZIP size differs from its receipt');
      return url;
    }finally{await response.body?.cancel()}
  }
  throw Error('Public ZIP redirect unavailable');
}

/** Reuse the installed differential engine; the result remains an exact signed
 * full ZIP. Missing/incompatible cache or ranges fall back to the normal download.
 * Windows currently publishes an EXE blockmap, not a ZIP blockmap, so it falls back.
 */
export async function tryPublicDesktopZipDelta(input:{
  baseline:unknown;receipt:ReleaseReceipt;repository:string;profileRoot:string;
  destination:string;executor:NodeHttpExecutor;onProgress?:(progress:PublicDesktopTransferProgress)=>void;onPayloadBytes?:(count:number)=>void;onAttemptStarted?:()=>void;
}):Promise<boolean> {
  let oldFd:number|undefined,newFd:number|undefined,ownsOutput=false;
  let capacityTimer:ReturnType<typeof setInterval>|undefined,capacityFailed=false;
  const cancellation=new CancellationToken(),abort=new AbortController();
  const timeout=setTimeout(()=>{abort.abort();cancellation.cancel();},120000);timeout.unref?.();
  try{
    if(process.platform!=='darwin'||process.arch!=='arm64'||!input.baseline||typeof input.baseline!=='object'||Array.isArray(input.baseline))return false;
    const baseline=input.baseline as PublicDesktopDeltaBaseline;
    if(Object.keys(baseline).sort().join(',')!=='archivePath,receipt'||typeof baseline.archivePath!=='string')return false;
    const old=parseReceipt(baseline.receipt),next=parseReceipt(input.receipt),repository=publicReleaseUrl('desktop-app',input.repository);
    if(old.package!=='desktop-app'||next.package!=='desktop-app'||old.platform!=='mac'||next.platform!=='mac')return false;
    const earlier=old.version.split('.').map(Number),later=next.version.split('.').map(Number);
    const changed=earlier.findIndex((value,index)=>value!==later[index]);
    if(changed<0||earlier[changed]>=later[changed])return false;
    const root=path.resolve(input.profileRoot,'deploy','managed-updates'),oldFile=path.resolve(baseline.archivePath),destination=path.resolve(input.destination);
    if(!oldFile.startsWith(root+path.sep)||!destination.startsWith(root+path.sep)||oldFile===destination||path.basename(oldFile)!==old.assets[1].name||path.basename(destination)!==next.assets[1].name||fs.realpathSync(oldFile)!==oldFile||fs.realpathSync(path.dirname(destination))!==path.dirname(destination))return false;
    try{fs.lstatSync(destination);return false;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    oldFd=fs.openSync(oldFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    await hashFile(oldFd,old.assets[1]);
    assertDesktopDownloadCapacity(input.profileRoot,next.assets[1].size);
    input.onAttemptStarted?.();
    const before=fs.fstatSync(oldFd),oldMap=await blockmap(repository,old,abort.signal),newMap=await blockmap(repository,next,abort.signal);
    const newUrl=await publicZipUrl(repository,next,abort.signal);
    // Opening /dev/fd duplicates our held, verified archive. The engine cannot
    // follow a later replacement of the baseline's on-disk pathname.
    assertDesktopDownloadCapacity(input.profileRoot,next.assets[1].size);
    capacityTimer=setInterval(()=>{
      try{assertDesktopDownloadCapacity(input.profileRoot,1024*1024);}
      catch{capacityFailed=true;abort.abort();cancellation.cancel();}
    },100);capacityTimer.unref?.();
    ownsOutput=true;
    // Count received ZIP response bytes independently of throttled engine progress,
    // including a partial failed range before the normal full-download fallback.
    const measuredExecutor=Object.create(input.executor) as NodeHttpExecutor;
    measuredExecutor.createRequest=(options,callback)=>input.executor.createRequest(options,response=>{
      if(response.statusCode===200||response.statusCode===206)response.on('data',(bytes:Buffer)=>input.onPayloadBytes?.(bytes.length));
      callback(response);
    });
    await new GenericDifferentialDownloader({size:next.assets[1].size,sha512:next.assets[1].sha512},measuredExecutor,{
      newUrl,
      oldFile:'/dev/fd/'+oldFd,newFile:destination,isUseMultipleRangeRequest:false,
      requestHeaders:{'User-Agent':'Aglit-Desktop-Updater'},cancellationToken:cancellation,
      logger:{info:()=>{},warn:()=>{},error:()=>{}},onProgress:input.onProgress,
    }).download(oldMap,newMap);
    clearInterval(capacityTimer);capacityTimer=undefined;
    if(capacityFailed||abort.signal.aborted||!same(before,fs.fstatSync(oldFd)))throw Error('Delta baseline changed');
    assertDesktopDownloadCapacity(input.profileRoot);
    newFd=fs.openSync(destination,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    await hashFile(newFd,next.assets[1]);
    if(!same(fs.fstatSync(newFd),fs.lstatSync(destination)))throw Error('Delta output changed');
    ownsOutput=false;
    return true;
  }catch{return false;}
  finally{
    clearInterval(capacityTimer);
    clearTimeout(timeout);abort.abort();cancellation.cancel();
    if(newFd!==undefined)fs.closeSync(newFd);
    if(oldFd!==undefined)fs.closeSync(oldFd);
    if(ownsOutput)fs.rmSync(input.destination,{force:true});
  }
}
