import fs from 'node:fs';
import path from 'node:path';
import {parseHostGenerationTicket,parseHostGenerationReady,parseVendorWarmRecord,hostGenerationDenied,type HostGenerationTicket,type HostGenerationReady,type VendorWarmRecord} from './customer-host-generation-contract';
import {generationDirectoryFor,generationPrivateRead,generationHash} from './customer-host-generation-native';

export function vendorWarmTicket(profile:string):HostGenerationTicket&{mode:'vendor-customer'}{
  const ticket=parseHostGenerationTicket(JSON.parse(generationPrivateRead(path.join(profile,'host-generation-pending.json')).toString('utf8')));
  if(ticket.kind!=='aglit-host-generation-ticket-v2'||ticket.mode!=='vendor-customer')throw hostGenerationDenied();return ticket;
}
const file=(profile:string,ticket:HostGenerationTicket,phase:VendorWarmRecord['phase'])=>path.join(generationDirectoryFor(profile,ticket.sourceCommit),'vendor-warm-'+phase+'-'+ticket.requestId+'.json');
export function readVendorWarm(profile:string,ticket:HostGenerationTicket,phase:VendorWarmRecord['phase']):VendorWarmRecord{
  const value=parseVendorWarmRecord(JSON.parse(generationPrivateRead(file(profile,ticket,phase),16384).toString('utf8')));
  if(value.phase!==phase||value.requestId!==ticket.requestId||value.sourceCommit!==ticket.sourceCommit||value.version!==ticket.version||
      value.receiptSha256!==ticket.receiptSha256||value.previousPid!==ticket.previousPid||value.previousBirth!==ticket.previousBirth||
      generationHash(vendorWarmCanonical(value.identity))!==ticket.identitySha256)throw hostGenerationDenied();return value;
}
export const vendorWarmCanonical=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
export const sameVendorWarm=(a:VendorWarmRecord,b:VendorWarmRecord)=>vendorWarmCanonical({...a,phase:null,candidatePid:null,proofSha256:null,activeEnrollmentSha256:null})===vendorWarmCanonical({...b,phase:null,candidatePid:null,proofSha256:null,activeEnrollmentSha256:null});
/** An uncertain transfer preserves the running VM until the incumbent records
 * the exact active proof received over its admitted native child pipe. */
export function vendorWarmActiveAcknowledged(profile:string,ticket:HostGenerationTicket,expected:HostGenerationReady|undefined):boolean{
  if(!expected)return false;
  try{const proof=parseHostGenerationReady(JSON.parse(generationPrivateRead(path.join(generationDirectoryFor(profile,ticket.sourceCommit),'active-'+ticket.requestId+'.json')).toString('utf8')));
    return proof.kind==='aglit-host-generation-ready-v2'&&proof.phase==='active'&&vendorWarmCanonical(proof)===vendorWarmCanonical(expected);
  }catch{return false;}
}
export function writeVendorWarm(profile:string,ticket:HostGenerationTicket,value:VendorWarmRecord):void{
  parseVendorWarmRecord(value);
  if(value.requestId!==ticket.requestId||value.sourceCommit!==ticket.sourceCommit||generationHash(vendorWarmCanonical(value.identity))!==ticket.identitySha256)throw hostGenerationDenied();
  const directory=generationDirectoryFor(profile,ticket.sourceCommit),before=fs.lstatSync(directory);
  if(!before.isDirectory()||before.isSymbolicLink()||before.uid!==process.getuid?.()||(before.mode&0o077)||fs.realpathSync(directory)!==directory)throw hostGenerationDenied();
  const fd=fs.openSync(file(profile,ticket,value.phase),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const after=fs.lstatSync(directory);if(after.ino!==before.ino||after.dev!==before.dev||after.uid!==before.uid||after.mode!==before.mode)throw hostGenerationDenied();
  const parent=fs.openSync(directory,fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  if(vendorWarmCanonical(readVendorWarm(profile,ticket,value.phase))!==vendorWarmCanonical(value))throw hostGenerationDenied();
}
