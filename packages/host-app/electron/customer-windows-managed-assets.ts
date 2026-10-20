import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isCustomerHostRuntime} from './customer-host-runtime';

export interface CustomerManagedWindowsAssets {
 kind:'aglit-managed-windows-vbox-assets-v1';sourceCommit:string;restoreSelectorVersion:1;prepareSelectorVersion:1;
 signer:{path:'managed-windows/aglit-codex-signed-proxy.js';sha256:string;bytes:number};
}
export function parseCustomerManagedWindowsAssets(value:unknown):Readonly<CustomerManagedWindowsAssets>{
 const v=value as CustomerManagedWindowsAssets;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='kind,prepareSelectorVersion,restoreSelectorVersion,signer,sourceCommit'||v.kind!=='aglit-managed-windows-vbox-assets-v1'||v.restoreSelectorVersion!==1||v.prepareSelectorVersion!==1||typeof v.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(v.sourceCommit)||
  !v.signer||typeof v.signer!=='object'||Array.isArray(v.signer)||Object.keys(v.signer).sort().join(',')!=='bytes,path,sha256'||v.signer.path!=='managed-windows/aglit-codex-signed-proxy.js'||typeof v.signer.sha256!=='string'||!/^[a-f0-9]{64}$/.test(v.signer.sha256)||!Number.isSafeInteger(v.signer.bytes)||v.signer.bytes<1||v.signer.bytes>4*1024**2)throw Error('Installed managed Windows assets unavailable');
 return Object.freeze({...v,signer:Object.freeze({...v.signer})});
}
const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
/** Packaged code metadata only. This supplies no owner, restore or device grant. */
export function openCustomerManagedWindowsAssets(){
 if(process.platform!=='win32'||!isCustomerHostRuntime())throw Error('Installed managed Windows Host required');
 const root=process.resourcesPath,held:{file:string;fd:number;stamp:string;bytes:Buffer}[]=[];
 const open=(relative:string,limit:number)=>{
  const file=path.join(root,...relative.split('/'));
  for(let at=file;;at=path.dirname(at)){const s=fs.lstatSync(at);if(s.isSymbolicLink()||fs.realpathSync(at).toLowerCase()!==at.toLowerCase())throw Error('Canonical installed managed assets required');if(at===path.dirname(at))break;}
  const named=fs.lstatSync(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size<1||s.size>limit||stamp(s)!==stamp(named))throw Error('Bounded installed managed assets required');
   const bytes=fs.readFileSync(fd),row={file,fd,stamp:stamp(s),bytes};held.push(row);return row;
  }catch(error){fs.closeSync(fd);throw error;}
 };
 const close=()=>{for(const row of held.splice(0)){row.bytes.fill(0);fs.closeSync(row.fd);}};
 try{
  const entry=open('customer-host-entry.json',16384),e=JSON.parse(entry.bytes.toString('utf8'));
  if(e?.kind!=='aglit-customer-controller-entry-v1'||typeof e.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(e.sourceCommit))throw Error('Installed Host source required');
  const row=open('managed-windows-assets.json',16384),descriptor=parseCustomerManagedWindowsAssets(JSON.parse(row.bytes.toString('utf8')));
  if(descriptor.sourceCommit!==e.sourceCommit)throw Error('Managed assets belong to another Host source');
  const signer=open(descriptor.signer.path,4*1024**2);
  if(signer.bytes.length!==descriptor.signer.bytes||createHash('sha256').update(signer.bytes).digest('hex')!==descriptor.signer.sha256)throw Error('Installed managed signer bytes changed');
  const assertCurrent=()=>{if(held.length!==3)throw Error('Installed managed assets closed');for(const item of held)if(stamp(fs.fstatSync(item.fd))!==item.stamp||stamp(fs.lstatSync(item.file))!==item.stamp||!fs.readFileSync(item.file).equals(item.bytes))throw Error('Installed managed assets changed');};
  assertCurrent();return {descriptor,signerPath:signer.file,assertCurrent,close};
 }catch(error){close();throw error;}
}
