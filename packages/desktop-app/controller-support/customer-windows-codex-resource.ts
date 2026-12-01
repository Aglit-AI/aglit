import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {isNativeCustomerWindowsPackageResources} from '../electron/customer-host-package';

// File identities whose full bytes already matched the reviewed digest in this process.
// The stamp covers device, inode, link count, size and both timestamps, so any replacement
// or rewrite of the file forces a fresh full hash.
const verifiedStamps=new Set<string>();

/** Public vendor bytes only. A packaged file grants no account or guest access. */
export async function openCustomerWindowsCodexResource(signal?:AbortSignal) {
 signal?.throwIfAborted();
 if(process.platform!=='win32'||process.arch!=='x64'||!isCustomerHostRuntime())throw Error('Installed Windows Codex resource required');
 const root=process.resourcesPath,file=path.join(root,'customer-windows-codex.msix');
 for(let at=file;;at=path.dirname(at)){const s=await fs.promises.lstat(at);if(s.isSymbolicLink()||(await fs.promises.realpath(at)).toLowerCase()!==at.toLowerCase())throw Error('Canonical packaged Codex resource required');if(at===path.dirname(at))break;}
 const named=await fs.promises.lstat(file,{bigint:true}),held=await fs.promises.open(file,'r');
 const stamp=(s:fs.BigIntStats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeNs,s.birthtimeNs].join(':');
 let closed=false;
 const close=async()=>{if(!closed){closed=true;await held.close();}};
 try{
  const original=await held.stat({bigint:true});
  if(!original.isFile()||original.nlink<1n||original.nlink!==1n&&!isNativeCustomerWindowsPackageResources(root)||original.size!==BigInt(customerWindowsCodexRelease.bytes)||stamp(original)!==stamp(named))throw Error('Exact packaged Codex resource required');
  const assertCurrent=async()=>{
   if(closed||!isCustomerHostRuntime()||stamp(await held.stat({bigint:true}))!==stamp(original)||stamp(await fs.promises.lstat(file,{bigint:true}))!==stamp(original))throw Error('Packaged Codex resource changed');
  };
  if(!verifiedStamps.has(stamp(original))){
   const hash=createHash('sha256');let size=0;
   // Large reads: the default 64 KiB chunks made this multi-hundred-MB hash take minutes on slow disks.
   for await(const bytes of held.createReadStream({start:0,end:customerWindowsCodexRelease.bytes-1,autoClose:false,signal,highWaterMark:8*1024*1024})){size+=bytes.length;hash.update(bytes);}
   if(size!==customerWindowsCodexRelease.bytes)throw Error('Complete packaged Codex bytes required');
   if(hash.digest('hex')!==customerWindowsCodexRelease.sha256)throw Error('Reviewed packaged Codex bytes required');
   verifiedStamps.add(stamp(original));
  }
  signal?.throwIfAborted();
  await assertCurrent();return{path:file,assertCurrent,close};
 }catch(error){await close();throw error;}
}
