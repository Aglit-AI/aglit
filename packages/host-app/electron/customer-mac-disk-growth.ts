import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
const maximumImageBytes = 1024 * 1000 ** 3;
const recoveryType = '52637672-7900-11aa-aa11-00306543ecac';
const apfsType = '7c3457ef-0000-11aa-aa11-00306543ecac';
const iscType = '69646961-6700-11aa-aa11-00306543ecac';
const unavailableImageInspectors=new Set<string>();
const stamp = (s: fs.BigIntStats) => [s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function need(value: unknown): asserts value { if (!value) throw Error('Original stopped Mac disk required'); }
type Partition = { index: number; type: string; uuid: string; first: number; last: number; bytes: number };
export type MacDiskInspection = { diskBytes: number; sectorBytes: number; partitions: Partition[];
  recoverySha256: string; mainContainerBytes: number; mainContainerFreeBytes: number;
  containerUuid: string; volumes: { uuid: string; roles: string[] }[] };
export type MacDiskGrowthOwner = { directory: string; configurationSha256: string;
  assertOriginalStopped(): Promise<void>; progress?(phase: string): void };
function directory(file: string) { const s=fs.lstatSync(file,{bigint:true});need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===BigInt(process.getuid!())&&!(s.mode&0o077n)&&fs.realpathSync(file)===file); }
function regular(file: string,maximum=maximumImageBytes) { const s=fs.lstatSync(file,{bigint:true});need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid!())&&!(s.mode&0o077n)&&s.size>0n&&s.size<=BigInt(maximum)&&fs.realpathSync(file)===file);return s; }
// plutil reads stdin; execFile does not provide an input option.
async function plist(args: string[]):Promise<any> {
 const {stdout}=await execute('/usr/sbin/diskutil',args,{encoding:'buffer',maxBuffer:4*1024**2});
 const {spawn}=await import('node:child_process');
 return await new Promise((resolve,reject)=>{const child=spawn('/usr/bin/plutil',['-convert','json','-o','-','-'],{stdio:['pipe','pipe','pipe']});let out=Buffer.alloc(0),bad=false;child.stdout.on('data',b=>{if(out.length+b.length>4*1024**2){bad=true;child.kill('SIGTERM')}else out=Buffer.concat([out,b])});child.stderr.resume();child.once('error',reject);child.once('close',code=>{if(code!==0||bad)return reject(Error('Native disk metadata unavailable'));try{resolve(JSON.parse(out.toString('utf8')))}catch(e){reject(e)}});child.stdin.on('error',reject);child.stdin.end(stdout);});
}
async function mutateDisk(args:string[]) {
 // Drain output and join the exact child. Output limits never signal a utility
 // that could be in the middle of relocating Recovery or updating APFS.
 await new Promise<void>((resolve,reject)=>{const child=spawn('/usr/sbin/diskutil',args,{stdio:['ignore','pipe','pipe']});let bytes=0;for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{bytes+=chunk.length});child.once('error',reject);child.once('close',(code,signal)=>code===0&&!signal&&bytes<=16*1024**2?resolve():reject(Error('Native disk operation requires verification')));});
}
function crc32(bytes: Buffer) { let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}return(c^0xffffffff)>>>0; }
function number64(b: Buffer,offset: number) {const n=b.readBigUInt64LE(offset);need(n<=BigInt(Number.MAX_SAFE_INTEGER));return Number(n);}
function guid(b: Buffer) {need(b.length===16);return[b.readUInt32LE(0).toString(16).padStart(8,'0'),b.readUInt16LE(4).toString(16).padStart(4,'0'),b.readUInt16LE(6).toString(16).padStart(4,'0'),b.subarray(8,10).toString('hex'),b.subarray(10).toString('hex')].join('-');}
function read(fd: number,size: number,at: number) {const b=Buffer.alloc(size);need(fs.readSync(fd,b,0,size,at)===size);return b;}
function gpt(fd: number,sector: number,capacity: number) {
 const headers=[read(fd,sector,sector),read(fd,sector,capacity-sector)];let firstTable:Buffer|undefined;
 for(let index=0;index<2;index++){
  const h=headers[index];need(h.subarray(0,8).toString('ascii')==='EFI PART');const length=h.readUInt32LE(12);need(length>=92&&length<=sector);const copy=Buffer.from(h.subarray(0,length)),expected=h.readUInt32LE(16);copy.writeUInt32LE(0,16);need(crc32(copy)===expected);
  need(number64(h,24)===(index===0?1:capacity/sector-1)&&number64(h,32)===(index===0?capacity/sector-1:1));
  const count=h.readUInt32LE(80),size=h.readUInt32LE(84),at=number64(h,72);need(count>0&&count<=4096&&size>=128&&size<=4096&&count*size<=4*1024**2);
  const table=read(fd,count*size,at*sector);need(crc32(table)===h.readUInt32LE(88));if(firstTable)need(table.equals(firstTable));else firstTable=table;
 }
 const table=firstTable!,size=headers[0].readUInt32LE(84),count=headers[0].readUInt32LE(80),parts:Partition[]=[];
 for(let i=0;i<count;i++){const e=table.subarray(i*size,(i+1)*size);if(e.subarray(0,16).equals(Buffer.alloc(16)))continue;const first=number64(e,32),last=number64(e,40);need(first>1&&last>=first&&last<capacity/sector-1);parts.push({index:i+1,type:guid(e.subarray(0,16)),uuid:guid(e.subarray(16,32)),first,last,bytes:(last-first+1)*sector});}
 need(parts.length===3&&parts[0].type===iscType&&parts[1].type===apfsType&&parts[2].type===recoveryType&&parts.every((p,i)=>i===0||parts[i-1].last<p.first));return parts;
}
async function attached<T>(image: string,readOnly: boolean,run:(device:string)=>Promise<T>) {
 const value=await plist(['image','attach','--plist',...(readOnly?['--readOnly']:[]),'--noMount',image]);const roots=value['system-entities']?.filter((x:any)=>x['content-hint']==='GUID_partition_scheme');need(Array.isArray(roots)&&roots.length===1);
 const device=String(roots[0]['dev-entry']).replace(/^(?!\/dev\/)/,'/dev/');need(/^\/dev\/disk[0-9]+$/.test(device));
 try{return await run(device)}finally{await execute('/usr/sbin/diskutil',['eject',device],{encoding:'utf8',maxBuffer:65536})}
}
export async function inspectMacDiskImage(image: string):Promise<MacDiskInspection> {
 regular(image);
 return attached(image,true,async device=>{
  const info=await plist(['info','-plist',device]);const sector=info.DeviceBlockSize,capacity=info.TotalSize;need([512,4096].includes(sector)&&Number.isSafeInteger(capacity)&&capacity>0&&capacity<=maximumImageBytes&&capacity%sector===0);
  const fd=fs.openSync(device.replace('/dev/disk','/dev/rdisk'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let partitions:Partition[],recoverySha256:string;
  try{partitions=gpt(fd,sector,capacity);const r=partitions[2],hash=createHash('sha256');let at=r.first*sector,left=r.bytes;while(left){const n=Math.min(left,1024**2);const bytes=Buffer.alloc(n);const count=await new Promise<number>((resolve,reject)=>fs.read(fd,bytes,0,n,at,(error,count)=>error?reject(error):resolve(count)));need(count===n);hash.update(bytes);at+=n;left-=n}recoverySha256=hash.digest('hex');}finally{fs.closeSync(fd)}
  const main=await plist(['info','-plist',device+'s'+partitions[1].index]);need(/^disk[0-9]+$/.test(main.APFSContainerReference));const value=await plist(['apfs','list','-plist',main.APFSContainerReference]);need(value.Containers?.length===1);const c=value.Containers[0];need(c.PhysicalStores?.length===1&&c.PhysicalStores[0].DeviceIdentifier===device.slice(5)+'s'+partitions[1].index&&c.CapacityCeiling===partitions[1].bytes);
  const volumes=c.Volumes.map((v:any)=>({uuid:String(v.APFSVolumeUUID),roles:Array.isArray(v.Roles)?[...v.Roles].sort():[]})).sort((a:any,b:any)=>a.uuid.localeCompare(b.uuid));need(volumes.every((v:any)=>/^[a-f0-9-]{36}$/i.test(v.uuid))&&/^[a-f0-9-]{36}$/i.test(c.APFSContainerUUID)&&volumes.some((v:any)=>v.roles.includes('System'))&&volumes.some((v:any)=>v.roles.includes('Data')));
  return {diskBytes:capacity,sectorBytes:sector,partitions,recoverySha256,mainContainerBytes:c.CapacityCeiling,mainContainerFreeBytes:c.CapacityFree,containerUuid:String(c.APFSContainerUUID),volumes};
 });
}
async function hashFile(file:string) {
 const before=regular(file),handle=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),hash=createHash('sha256');
 try{const buffer=Buffer.alloc(1024**2);let at=0;while(at<Number(before.size)){const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,Number(before.size)-at),at);need(bytesRead>0);hash.update(buffer.subarray(0,bytesRead));at+=bytesRead}need(stamp(await handle.stat({bigint:true}))===stamp(before)&&stamp(regular(file))===stamp(before));return hash.digest('hex')}finally{await handle.close()}
}
function writeJournal(file:string,value:unknown) {const temporary=file+'.next';const bytes=JSON.stringify(value);const fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(temporary,file);const parent=fs.openSync(path.dirname(file),fs.constants.O_RDONLY);try{fs.fsyncSync(parent)}finally{fs.closeSync(parent)}}
/** Only an admitted original-VM custodian supplies this directory and owner check.
 * The Darwin exclusive-open lock joins the native engine's flock on its config.
 * No caller-selected VM, disk path, image import, recovery deletion or shrink. */
export async function growOriginalMacDisk(owner:MacDiskGrowthOwner,targetBytes:number,operationId:string) {
 need(process.platform==='darwin'&&Number.isSafeInteger(targetBytes)&&targetBytes>=64*1000**3&&targetBytes<=maximumImageBytes&&targetBytes%1000**3===0&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operationId)&&/^[a-f0-9]{64}$/.test(owner.configurationSha256));directory(owner.directory);await owner.assertOriginalStopped();
 const config=path.join(owner.directory,'configuration.json'),configBefore=regular(config,16384);
 // O_EXLOCK is the public Darwin open(2) flag, not a JS/in-memory lock.
 const lock=fs.openSync(config,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK|0x20);
 const image=path.join(owner.directory,'disk.img'),journal=path.join(owner.directory,'disk-growth.json'),backup=path.join(owner.directory,'disk-before-resize-'+operationId+'.img');let changed=false,prepared=false,record:any;
 const current=async()=>{await owner.assertOriginalStopped();directory(owner.directory);need(stamp(fs.fstatSync(lock,{bigint:true}))===stamp(configBefore)&&stamp(regular(config,16384))===stamp(configBefore)&&createHash('sha256').update(read(lock,Number(configBefore.size),0)).digest('hex')===owner.configurationSha256);for(const leaf of ['state.json','state.vzvmsave'])need(!fs.existsSync(path.join(owner.directory,leaf)));};
 try{
  await current();if(fs.existsSync(journal)){const st=regular(journal,65536);const previous=JSON.parse(fs.readFileSync(journal,'utf8'));need(previous.kind==='aglit-original-mac-disk-growth-v1'&&['committed','rolled-back'].includes(previous.state)&&Number(st.size)>0);}
  owner.progress?.('Checking the original disk');const before=await inspectMacDiskImage(image);await current();need(targetBytes>=before.diskBytes);if(targetBytes===before.diskBytes)return{operationId,state:'unchanged' as const,before,after:before};need(targetBytes-before.diskBytes>before.partitions[2].bytes);
  const free=fs.statfsSync(owner.directory,{bigint:true});need(free.bavail*free.bsize>=BigInt(before.partitions[2].bytes+10*1000**3));need(!fs.existsSync(backup));
  owner.progress?.('Creating the original disk recovery copy');// A 16 MiB write limit permits native clonefile, but prevents cp's full-copy fallback.
  await execute('/bin/sh',['-c','ulimit -f 32768; exec /bin/cp -c -p -n "$1" "$2"','aglit-original-disk-clone',image,backup],{encoding:'utf8',maxBuffer:65536});fs.chmodSync(backup,0o600);const originalSha256=await hashFile(image);need(await hashFile(backup)===originalSha256);await current();
  record={kind:'aglit-original-mac-disk-growth-v1',operationId,state:'prepared',configurationSha256:owner.configurationSha256,targetBytes,before,backup:path.basename(backup),originalSha256};writeJournal(journal,record);prepared=true;
  owner.progress?.('Growing the virtual disk');record.state='resizing-image';writeJournal(journal,record);changed=true;await mutateDisk(['image','resize','--image-only','--size',String(targetBytes),image]);await current();const enlarged=await inspectMacDiskImage(image);
  need(enlarged.diskBytes===targetBytes&&enlarged.recoverySha256===before.recoverySha256&&enlarged.partitions[2].bytes===before.partitions[2].bytes&&JSON.stringify(enlarged.partitions.map(p=>[p.type,p.uuid]))===JSON.stringify(before.partitions.map(p=>[p.type,p.uuid]))&&enlarged.partitions[0].first===before.partitions[0].first&&enlarged.partitions[0].last===before.partitions[0].last&&enlarged.partitions[1].first===before.partitions[1].first&&enlarged.partitions[1].last===before.partitions[1].last&&enlarged.partitions[2].first>enlarged.partitions[1].last+1);
  record.state='growing-filesystem';writeJournal(journal,record);owner.progress?.('Growing the Mac filesystem');await attached(image,false,async device=>{await mutateDisk(['apfs','resizeContainer',device+'s2','0'])});await current();owner.progress?.('Verifying the filesystem and Recovery');const after=await inspectMacDiskImage(image);
  need(after.diskBytes===targetBytes&&after.recoverySha256===before.recoverySha256&&after.partitions[2].bytes===before.partitions[2].bytes&&after.partitions[1].last+1===after.partitions[2].first&&after.mainContainerBytes>before.mainContainerBytes&&after.mainContainerBytes-before.mainContainerBytes<=targetBytes-before.diskBytes&&(targetBytes-before.diskBytes)-(after.mainContainerBytes-before.mainContainerBytes)<4096&&after.containerUuid===before.containerUuid&&JSON.stringify(after.volumes)===JSON.stringify(before.volumes)&&JSON.stringify(after.partitions.map(p=>[p.type,p.uuid]))===JSON.stringify(before.partitions.map(p=>[p.type,p.uuid])));await current();record={...record,state:'committed',after};writeJournal(journal,record);return record;
 }catch(error){
  if(prepared){record={...record,state:changed?'recovery-required':'rolled-back'};writeJournal(journal,record);}
  // Preserve both images on uncertainty. Never signal a native disk utility,
  // overwrite a possibly reopened guest, or replay an interrupted mutation.
  throw error;
 }finally{fs.closeSync(lock)}
}

/** Qualify an interrupted completed growth without replaying either disk mutation.
 * Apple aligns the relocated trailing Recovery/GPT boundary to 4 KiB; older
 * images can surrender up to 4095 bytes to that alignment. */
export async function finalizeOriginalMacDiskGrowth(owner:MacDiskGrowthOwner,operationId:string) {
 need(process.platform==='darwin');directory(owner.directory);await owner.assertOriginalStopped();
 const config=path.join(owner.directory,'configuration.json'),beforeConfig=regular(config,16384);
 const lock=fs.openSync(config,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK|0x20);
 try {
  const current=async()=>{await owner.assertOriginalStopped();directory(owner.directory);need(stamp(fs.fstatSync(lock,{bigint:true}))===stamp(beforeConfig)&&stamp(regular(config,16384))===stamp(beforeConfig)&&createHash('sha256').update(read(lock,Number(beforeConfig.size),0)).digest('hex')===owner.configurationSha256);for(const leaf of ['state.json','state.vzvmsave'])need(!fs.existsSync(path.join(owner.directory,leaf)));};
  await current();need(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operationId));
  const journal=path.join(owner.directory,'disk-growth.json');regular(journal,65536);const record=JSON.parse(fs.readFileSync(journal,'utf8'));
  need(record.kind==='aglit-original-mac-disk-growth-v1'&&record.state==='recovery-required'&&record.operationId===operationId&&record.configurationSha256===owner.configurationSha256&&record.backup==='disk-before-resize-'+operationId+'.img'&&Number.isSafeInteger(record.targetBytes)&&record.targetBytes<=maximumImageBytes&&/^[a-f0-9]{64}$/.test(record.originalSha256));
  const backup=path.join(owner.directory,record.backup);need(await hashFile(backup)===record.originalSha256);
  const before=await inspectMacDiskImage(backup),after=await inspectMacDiskImage(path.join(owner.directory,'disk.img'));
  need(JSON.stringify(before)===JSON.stringify(record.before));const diskGrowth=record.targetBytes-before.diskBytes,mainGrowth=after.mainContainerBytes-before.mainContainerBytes;
  need(after.diskBytes===record.targetBytes&&diskGrowth>before.partitions[2].bytes&&mainGrowth>0&&mainGrowth<=diskGrowth&&diskGrowth-mainGrowth<4096&&after.recoverySha256===before.recoverySha256&&after.containerUuid===before.containerUuid&&JSON.stringify(after.volumes)===JSON.stringify(before.volumes)&&JSON.stringify(after.partitions.map(p=>[p.type,p.uuid]))===JSON.stringify(before.partitions.map(p=>[p.type,p.uuid]))&&after.partitions[0].first===before.partitions[0].first&&after.partitions[0].last===before.partitions[0].last&&after.partitions[1].first===before.partitions[1].first&&after.partitions[1].last+1===after.partitions[2].first&&after.partitions[2].bytes===before.partitions[2].bytes);
  await current();const result={...record,state:'committed',after};writeJournal(journal,result);return result;
 }finally{fs.closeSync(lock)}
}

export type MacDiskRequestOwner = Pick<MacDiskGrowthOwner,'directory'|'configurationSha256'> & {assertOriginal():Promise<void>;originalDiskBytes?:number};
function growthRequest(owner:MacDiskRequestOwner) {
 const file=path.join(owner.directory,'disk-growth-request.json');if(!fs.existsSync(file))return;
 regular(file,4096);const r=JSON.parse(fs.readFileSync(file,'utf8'));
 need(Object.keys(r).sort().join(',')==='configurationSha256,kind,operationId,state,targetBytes'&&r.kind==='aglit-original-mac-disk-growth-request-v1'&&r.configurationSha256===owner.configurationSha256&&['pending','applied'].includes(r.state)&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(r.operationId)&&Number.isSafeInteger(r.targetBytes)&&r.targetBytes>=64*1000**3&&r.targetBytes<=maximumImageBytes&&r.targetBytes%1000**3===0);return r;
}
/** An unresolved native mutation fences boot; a pending request never replays it. */
export function assertMacDiskGrowthSettled(owner:Pick<MacDiskGrowthOwner,'directory'|'configurationSha256'>) {
 const file=path.join(owner.directory,'disk-growth.json');if(!fs.existsSync(file))return;
 regular(file,65536);const r=JSON.parse(fs.readFileSync(file,'utf8'));
 if(r.kind!=='aglit-original-mac-disk-growth-v1'||r.configurationSha256!==owner.configurationSha256||!['committed','rolled-back'].includes(r.state))throw Error('Disk resizing needs verification before this mini computer can start. Its recovery copy is preserved.');
}
export async function readMacDiskGrowthState(owner:MacDiskRequestOwner) {
 await owner.assertOriginal();directory(owner.directory);assertMacDiskGrowthSettled(owner);regular(path.join(owner.directory,'configuration.json'),16384);need(await hashFile(path.join(owner.directory,'configuration.json'))===owner.configurationSha256);
 const image=path.join(owner.directory,'disk.img');regular(image);let bytes:number,nativeAdapter=true;
 try{if(unavailableImageInspectors.has(owner.directory))throw Error('Native image inspection unavailable');const info=await plist(['image','info','--plist',image]);bytes=info['Size Info']?.['Total Bytes'];need(info['Image Format']==='ASIF');}
 catch(error){
  // App Sandbox can deny DiskImages service access. Never substitute a host
  // listener or unsandboxed utility. The committed native journal is a read-only
  // capacity receipt; it grants no resize capability.
  nativeAdapter=false;if(unavailableImageInspectors.size<128)unavailableImageInspectors.add(owner.directory);bytes=owner.originalDiskBytes!;const journal=path.join(owner.directory,'disk-growth.json');
  if(fs.existsSync(journal)){regular(journal,65536);const record=JSON.parse(fs.readFileSync(journal,'utf8'));need(record.kind==='aglit-original-mac-disk-growth-v1'&&record.configurationSha256===owner.configurationSha256&&record.state==='committed'&&record.after?.diskBytes===record.targetBytes);bytes=record.targetBytes;}
  if(!Number.isSafeInteger(bytes))throw error;
 }
 need(Number.isSafeInteger(bytes)&&bytes>0&&bytes<=maximumImageBytes&&bytes%1000**3===0);
 const request=growthRequest(owner);await owner.assertOriginal();return {diskGB:bytes/1000**3,canResize:nativeAdapter&&bytes/1000**3<=1017&&(!request||request.state==='applied'),...(!nativeAdapter?{resizeUnavailableReason:'native-adapter-required' as const}:{}),...(request?.state==='pending'?{pendingDiskGB:request.targetBytes/1000**3}:{})};
}

export async function queueOriginalMacDiskGrowth(owner:MacDiskRequestOwner,diskGB:number,operationId:string) {
 need(Number.isInteger(diskGB)&&diskGB>=64&&diskGB<=1024&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operationId));
 const state=await readMacDiskGrowthState(owner),previous=growthRequest(owner);
 if(previous?.state==='pending'){need(previous.operationId===operationId&&previous.targetBytes===diskGB*1000**3);return state;}
 need(state.canResize&&diskGB>state.diskGB&&(diskGB-state.diskGB)*1000**3>6*1000**3);await owner.assertOriginal();
 assertMacDiskGrowthSettled(owner);need(JSON.stringify(growthRequest(owner))===JSON.stringify(previous));
 writeJournal(path.join(owner.directory,'disk-growth-request.json'),{kind:'aglit-original-mac-disk-growth-request-v1',configurationSha256:owner.configurationSha256,operationId,state:'pending',targetBytes:diskGB*1000**3});
 return readMacDiskGrowthState(owner);
}
export async function applyPendingMacDiskGrowth(owner:MacDiskGrowthOwner) {
 await owner.assertOriginalStopped();directory(owner.directory);assertMacDiskGrowthSettled(owner);const request=growthRequest({...owner,assertOriginal:owner.assertOriginalStopped});
 if(!request||request.state!=='pending')return;
 // A saved RAM state must be resumed and macOS shut down before its disk grows.
 if(['state.json','state.vzvmsave'].some(leaf=>fs.existsSync(path.join(owner.directory,leaf))))return;
 await growOriginalMacDisk(owner,request.targetBytes,request.operationId);await owner.assertOriginalStopped();
 need(JSON.stringify(growthRequest({...owner,assertOriginal:owner.assertOriginalStopped}))===JSON.stringify(request));
 writeJournal(path.join(owner.directory,'disk-growth-request.json'),{...request,state:'applied'});
}
