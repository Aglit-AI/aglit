import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {app} from 'electron';
import {hostDevelopmentRoot} from './profile';
import {isPrivateCustomerProfile} from '../../desktop-app/electron/customer-host-package';
import {parseCustomerWindowsDevelopmentGuestBaseline} from '../../host-setup-shared/src/contracts/customer-windows-guest-baseline-contract';

/** Main-only retirement of this task's reproducible unselected packaging copy.
 * Retain the admitted archive, descriptor, sources, credentials and VM storage. */
export function retireWindowsDevelopmentPackaging(input:{sourceCommit:string;artifact:string;apply:boolean},assertOwner:()=>void){
 const nativeProcess=process as NodeJS.Process&{noAsar?:boolean},previousNoAsar=nativeProcess.noAsar;
 // This synchronous, main-only operation must inspect the physical archive,
 // rather than Electron's virtual app.asar directory. Restore before yielding.
 nativeProcess.noAsar=true;
 try{
 assertOwner();
 if(app.isPackaged||process.env.NODE_ENV!=='development'||process.platform!=='win32'||typeof input.apply!=='boolean'||!/^[a-f0-9]{40}$/.test(input.sourceCommit)||!/^guest-(native-(custody|verifier)|hyperv-(broker-package|package)|chat-fix)-[0-9]{13}$/.test(input.artifact))throw Error('Original development package retirement required');
 const hostRoot=path.resolve(__dirname,'..'),repo=path.resolve(hostRoot,'../..');
 const root=path.join(hostDevelopmentRoot(),'development-application-v1');
 if(!isPrivateCustomerProfile(root))throw Error('Private development archive root required');
 const read=(file:string,max:number)=>{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max||fs.realpathSync(file)!==file)throw Error('Original bounded development descriptor required');return JSON.parse(fs.readFileSync(file,'utf8'));};
 const pointer=path.join(root,'current.json'),selected=read(pointer,1024),selectedBytes=fs.readFileSync(pointer);
 if(selected.kind!=='aglit-local-development-build-v1'||!/^[a-f0-9]{40}$/.test(selected.sourceCommit)||selected.sourceCommit===input.sourceCommit)throw Error('Selected packaging copy is protected');
 const baseline=parseCustomerWindowsDevelopmentGuestBaseline(read(path.join(root,'builds',input.sourceCommit,'baseline.json'),3*1024**2));
 if(baseline.sourceCommit!==input.sourceCommit)throw Error('Original source descriptor required');
 const cache=path.join(repo,'packages','desktop-app','.cache');
 const candidate=path.join(cache,input.artifact,'win-unpacked');
 if(path.relative(cache,candidate)!==path.join(input.artifact,'win-unpacked')||fs.realpathSync(candidate)!==candidate)throw Error('Original task packaging path required');
 const stamp=(file:string)=>{const s=fs.lstatSync(file);return[s.dev,s.ino,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');};
 const identity=stamp(candidate);
 const expected=new Map(baseline.files.map(f=>[f.path,f]));
 let count=0;
 const walk=(directory:string)=>{const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Canonical package directory required');
  for(const name of fs.readdirSync(directory)){const file=path.join(directory,name),s=fs.lstatSync(file);if(s.isSymbolicLink())throw Error('Package link preserved');
   if(s.isDirectory()){walk(file);continue;}
   const relative=path.relative(candidate,file).split(path.sep).join('/'),pin=expected.get(relative);
   if(!pin||!s.isFile()||s.size!==pin.bytes)throw Error('Unexpected package content preserved');
   const before=stamp(file),hash=createHash('sha256'),fd=fs.openSync(file,'r');
   try{const buffer=Buffer.alloc(1024**2);let bytes;while((bytes=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,bytes));}finally{fs.closeSync(fd);}
   if(hash.digest('hex')!==pin.sha256||stamp(file)!==before)throw Error('Changed package content preserved');
   count++;
  }
 };
 walk(candidate);if(count!==expected.size)throw Error('Incomplete original packaging copy preserved');
 const powershell=path.join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const adapter=path.join(repo,'packages','desktop-app','scripts','inspect-dev-generation-windows.ps1');
 const native=(action:string)=>{const value=JSON.parse(execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',adapter,'-Action',action,...(action==='inventory'?[]:['-Candidate',candidate])],{windowsHide:true,encoding:'utf8',timeout:40000,maxBuffer:64*1024**2}).replace(/^\uFEFF/,''));if(value.complete!==true||!Array.isArray(value.references))throw Error('Complete native inventory required');return value.references as string[];};
 const referenced=(rows:string[])=>rows.some(row=>row.toLowerCase().includes(candidate.toLowerCase()));
 if(referenced(native('inventory')))throw Error('Live development package preserved');
 native('development-package');
 assertOwner();
 if(!fs.readFileSync(pointer).equals(selectedBytes)||stamp(candidate)!==identity||referenced(native('inventory')))throw Error('Original development selection changed');
 native('development-package');
 if(!fs.readFileSync(pointer).equals(selectedBytes)||stamp(candidate)!==identity)throw Error('Original packaging copy changed');
 const record={kind:'aglit-development-package-retirement-v1',...input,candidate,files:count,selected:selected.sourceCommit,state:'intent',freeBefore:fs.statfsSync(cache).bavail*fs.statfsSync(cache).bsize,freeAfter:0};
 if(!input.apply)return {...record,state:'would-remove',freeAfter:record.freeBefore};
 const ledger=path.join(root,'package-retirement-'+randomUUID()+'.json');
 fs.writeFileSync(ledger,JSON.stringify(record),{flag:'wx',mode:0o600});
 fs.rmSync(candidate,{recursive:true});
 if(fs.existsSync(candidate))throw Error('Package retirement remains unconfirmed');
 record.state='removed';const after=fs.statfsSync(cache);record.freeAfter=after.bavail*after.bsize;
 fs.writeFileSync(ledger,JSON.stringify(record),{mode:0o600});
 return record;
 }finally{nativeProcess.noAsar=previousNoAsar;}
}
