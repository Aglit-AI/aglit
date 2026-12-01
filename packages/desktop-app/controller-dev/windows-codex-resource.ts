import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {app} from 'electron';
import {isCustomerHostRuntime} from './windows-runtime';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from '../electron/customer-windows-native';
import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';

declare const __AGLIT_WINDOWS_SOURCE_STORE_PACKAGE__:string;
const original=JSON.parse(__AGLIT_WINDOWS_SOURCE_STORE_PACKAGE__) as Readonly<{name:string;fullName:string;root:string;signatureKind:number}>;
// File identities whose full bytes already matched the reviewed digest in this process.
// Any replacement or rewrite changes the stamp and forces a fresh full hash.
const verifiedStamps=new Set<string>();
/** Public vendor software only, from the original admitted Store package.
 * This adapter is selected only by the registered source-development compiler. */
function assertSource(){
 const capability=(process as unknown as Record<symbol,{kind:string}|undefined>)[Symbol.for('aglit.native-windows-shared-development-v1')];
 if(app.isPackaged||process.platform!=='win32'||process.arch!=='x64'||process.env.NODE_ENV!=='development'||!isCustomerHostRuntime()||capability?.kind!=='aglit-native-windows-shared-development-v1')throw Error('Original registered Windows source Host required');
 const program=String.raw`$ErrorActionPreference='Stop';$p=@(Get-AppxPackage -Name 'AglitLabs.AglitAI');if($p.Count -ne 1 -or $p[0].Status -ne 'Ok' -or $p[0].IsDevelopmentMode -or [int]$p[0].SignatureKind -ne 3){throw 'Original Store package required'};[pscustomobject]@{name=$p[0].Name;fullName=$p[0].PackageFullName;root=$p[0].InstallLocation;signatureKind=[int]$p[0].SignatureKind}|ConvertTo-Json -Compress`;
 const value=JSON.parse(execFileSync(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{env:customerWindowsPowerShellEnvironment(),encoding:'utf8',maxBuffer:8192,timeout:20000,windowsHide:true,stdio:['ignore','pipe','pipe']}));
 if(original.name!=='AglitLabs.AglitAI'||original.signatureKind!==3||Object.keys(value).sort().join(',')!=='fullName,name,root,signatureKind'||value.name!==original.name||value.fullName!==original.fullName||value.root!==original.root||value.signatureKind!==3)throw Error('Original Store source resource changed');
}
async function open(signal?:AbortSignal){
 signal?.throwIfAborted();assertSource();
 const file=path.join(original.root,'app','resources','customer-windows-codex.msix');
 for(let at=file;;at=path.dirname(at)){const s=await fs.promises.lstat(at);if(s.isSymbolicLink()||(await fs.promises.realpath(at)).toLowerCase()!==at.toLowerCase())throw Error('Canonical original Store resource required');if(at===path.dirname(at))break;}
 const named=await fs.promises.lstat(file,{bigint:true}),held=await fs.promises.open(file,'r');
 const stamp=(s:fs.BigIntStats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join(':');
 let closed=false;const close=async()=>{if(!closed){closed=true;await held.close();}};
 try{
  const initial=await held.stat({bigint:true});if(!initial.isFile()||initial.nlink<1n||initial.size!==BigInt(customerWindowsCodexRelease.bytes)||stamp(initial)!==stamp(named))throw Error('Exact reviewed source Codex resource required');
  const assertCurrent=async()=>{signal?.throwIfAborted();assertSource();if(closed||stamp(await held.stat({bigint:true}))!==stamp(initial)||stamp(await fs.promises.lstat(file,{bigint:true}))!==stamp(initial))throw Error('Original source Codex resource changed');};
  if(!verifiedStamps.has(stamp(initial))){
   // Large reads: default 64 KiB chunks made this multi-hundred-MB hash take many minutes.
   const hash=createHash('sha256');let bytes=0;for await(const part of held.createReadStream({start:0,end:customerWindowsCodexRelease.bytes-1,autoClose:false,signal,highWaterMark:8*1024*1024})){bytes+=part.length;hash.update(part);}
   if(bytes!==customerWindowsCodexRelease.bytes||hash.digest('hex')!==customerWindowsCodexRelease.sha256)throw Error('Reviewed original source Codex bytes required');
   verifiedStamps.add(stamp(initial));
  }
  await assertCurrent();return{path:file,assertCurrent,close};
 }catch(error){await close();throw error;}
}
export const openCustomerWindowsCodexResource=Object.assign(open,{sourceDevelopment:true as const});
