import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ensureCustomerWindowsPrivateDirectory} from '../../desktop-app/electron/customer-windows-private-custody';
import type {CustomerWindowsCustody} from './customer-windows-guest-custody';
import type {CustomerWindowsGuestLocalOwner} from '../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
import type {CustomerHostVmControlState} from '../../host-setup-shared/src/contracts/customer-host-vm-control';
import {parseCustomerVmDiskResize} from '../../host-setup-shared/src/contracts/customer-host-vm-control';

export type WindowsDiskGeometry={diskBytes:number;diskId:string;partitionId:string;partitionBytes:number;offset:number;expandable:boolean};
type Request={version:1;owner:CustomerWindowsGuestLocalOwner;operationId:string;targetGB:number;diskIdentifier:string;before:WindowsDiskGeometry;state:'pending'|'image-grown'|'applied'};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const need=(v:unknown)=>{if(!v)throw Error('Original Windows disk growth requires verification; existing data preserved');};
export function checkedWindowsDiskGeometry(v:WindowsDiskGeometry){
 need(v&&Object.keys(v).sort().join(',')==='diskBytes,diskId,expandable,offset,partitionBytes,partitionId'&&typeof v.expandable==='boolean'&&[v.diskBytes,v.partitionBytes,v.offset].every(n=>Number.isSafeInteger(n)&&n>0)&&v.diskBytes>v.partitionBytes+v.offset&&[v.diskId,v.partitionId].every(id=>typeof id==='string'&&id.length>0&&id.length<=128));return v;
}
/** One durable request per original enrolled VM. A saved state never applies it. */
export function createCustomerWindowsDiskGrowth(profile:string,custody:CustomerWindowsCustody,owner:()=>Promise<CustomerWindowsGuestLocalOwner>){
 const root=path.join(profile,'customer-windows-disk-growth-v1'),file=path.join(root,'request.json');
 async function read(){
  await ensureCustomerWindowsPrivateDirectory(root);
  let st:fs.Stats;try{st=fs.lstatSync(file);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
  need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=8192);
  const r=JSON.parse(fs.readFileSync(file,'utf8')) as Request;
  need(Object.keys(r).sort().join(',')==='before,diskIdentifier,operationId,owner,state,targetGB,version'&&r.version===1&&uuid.test(r.operationId)&&typeof r.diskIdentifier==='string'&&/^[a-f0-9-]{36}$/i.test(r.diskIdentifier)&&['pending','image-grown','applied'].includes(r.state));
  parseCustomerVmDiskResize({disk_gb:r.targetGB});checkedWindowsDiskGeometry(r.before);
  need(JSON.stringify(r.owner)===JSON.stringify(await owner()));return r;
 }
 function write(r:Request){const next=path.join(root,randomUUID()+'.tmp'),fd=fs.openSync(next,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(r));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(next,file);}
 async function info(){need(custody.readDisk);const d=await custody.readDisk!();need(Number.isSafeInteger(d.bytes)&&d.bytes>0&&/^[a-f0-9-]{36}$/i.test(d.identifier));return d;}
 async function state():Promise<NonNullable<CustomerHostVmControlState['disk']>>{
  const r=await read(),d=await info(),pending=r&&r.state!=='applied';
  if(r)need(r.diskIdentifier===d.identifier);
  // VHDX capacities are MiB aligned. The public contract reports whole decimal GB.
  const diskGB=Math.floor(d.bytes/1e9);
  need(diskGB>=1&&diskGB<=1024);
  return{diskGB,canResize:!!custody.expandDisk&&!pending&&d.bytes<1024e9,...(pending?{pendingDiskGB:r.targetGB}:{})};
 }
 return{
  state,
  async queue(diskGB:number,operationId:string,before:WindowsDiskGeometry){
   parseCustomerVmDiskResize({disk_gb:diskGB});need(uuid.test(operationId));checkedWindowsDiskGeometry(before);need(before.expandable);
   const previous=await read();
   if(previous&&previous.state!=='applied'){need(previous.operationId===operationId&&previous.targetGB===diskGB);return;}
   const d=await info();need(d.bytes===before.diskBytes&&diskGB>=Math.floor(d.bytes/1e9)+1&&diskGB*1e9>d.bytes&&custody.expandDisk);
   write({version:1,owner:await owner(),operationId,targetGB:diskGB,diskIdentifier:d.identifier,before,state:'pending'});
  },
  async apply(signal?:AbortSignal){
   const r=await read();if(!r||r.state==='applied')return;
   const power=await(custody.powerState?.()??custody.readControlState());
   if(power==='suspended'||power==='running')return;
   need(power==='stopped');signal?.throwIfAborted();
   const d=await info();need(d.identifier===r.diskIdentifier);
   const target=r.targetGB*1e9;
   if(d.bytes!==target){need(r.state==='pending'&&d.bytes===r.before.diskBytes&&custody.expandDisk);await custody.expandDisk!(target,d,signal);}
   const after=await info();need(after.bytes===target&&after.identifier===r.diskIdentifier);
   need(JSON.stringify(r.owner)===JSON.stringify(await owner()));r.state='image-grown';write(r);
  },
  async complete(guest:(expand:boolean,expected?:WindowsDiskGeometry)=>Promise<WindowsDiskGeometry>){
   const r=await read();if(!r||r.state==='applied'||r.state==='pending')return;
   const same=(v:WindowsDiskGeometry)=>{checkedWindowsDiskGeometry(v);need(v.expandable&&v.diskBytes===r.targetGB*1e9&&v.diskId===r.before.diskId&&v.partitionId===r.before.partitionId&&v.offset===r.before.offset&&v.partitionBytes>=r.before.partitionBytes);};
   const observed=await guest(false);same(observed);const after=await guest(true,observed);same(after);
   need(after.diskBytes-after.offset-after.partitionBytes<2*1024**2);
   need(JSON.stringify(r.owner)===JSON.stringify(await owner()));r.state='applied';write(r);
  },
 };
}
