import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {createHash,randomBytes,randomUUID,verify} from 'node:crypto';
import {customerWindowsPowerShell} from './customer-windows-native';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {ensureCustomerWindowsPrivateDirectory} from './customer-windows-guest-custody';
import {readCustomerManagedWindowsHyperV,type CustomerManagedWindowsHyperVState} from './customer-windows-managed-hyperv';
import {managedWindowsKnownHostsOption} from './customer-windows-ssh-options';
import {managedWindowsGuestSshProgram} from './customer-windows-managed-guest-program';
import {managedWindowsDirectProgram} from './customer-windows-managed-direct-program';
import {openCustomerWindowsGuestUi,type CustomerWindowsGuestUiLease} from './customer-windows-guest-ui';
export {openManagedWindowsVBoxProductUi,assertManagedWindowsVBoxRelaysClosed} from './customer-windows-managed-vbox-ui';

const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const directHelpers=new Set<string>();

/** Native consent plus protected original-host/VM enrollment and a live signed
 * device-key challenge are all required. This never starts/stops a managed VM. */
export async function openCustomerManagedWindowsProductUi(assertConsent:(state:CustomerManagedWindowsHyperVState)=>Promise<void>):Promise<{
 url:string;token:string;detach():Promise<void>;isLive():boolean;onInvalidated(listener:()=>void):()=>void;
}> {
 const before=await readCustomerManagedWindowsHyperV();
 if(!before?.enrollment.transport)throw new Error('Existing authenticated guest transport must be administratively enrolled');
 await assertConsent(before);
 const current=await readCustomerManagedWindowsHyperV();
 if(!current||JSON.stringify(current.enrollment)!==JSON.stringify(before.enrollment)||current.power!=='running')throw new Error('Original running managed VM enrollment required');
 const enrollment=current.enrollment,t=enrollment.transport!;
 const enrollmentFile=path.win32.join(process.env.ProgramData!,'Aglit AI Host Controller','managed','host-vm-enrollment.json');
 const enrollmentBytes=await fs.promises.readFile(enrollmentFile);const enrollmentSha=digest(enrollmentBytes);enrollmentBytes.fill(0);
 const assertLive=async()=>{
  if(!isCustomerHostRuntime())throw new Error('Native host runtime required');
  const st=await fs.promises.lstat(enrollmentFile);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>32768)throw new Error('Original managed enrollment revoked');
  const bytes=await fs.promises.readFile(enrollmentFile);try{if(digest(bytes)!==enrollmentSha)throw new Error('Original managed enrollment revoked');}finally{bytes.fill(0);}
 };
 const challenge=randomBytes(32).toString('hex');
 const proof={kind:'aglit-managed-windows-guest-ui-scope-v1',deviceId:enrollment.deviceId,vmId:enrollment.vmId,
  publicKeyFingerprint:enrollment.publicKeyFingerprint,challenge};
 const guestScope={guestSid:t.guestSid,guestHardwareId:t.guestHardwareId,guestNodePath:t.guestNodePath,guestNodeSha256:t.guestNodeSha256,proof};
 const env:NodeJS.ProcessEnv={};
 for(const name of ['SystemRoot','WINDIR','COMSPEC','ProgramData','TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE'])if(process.env[name])env[name]=process.env[name];
 env.PATH=path.win32.join(process.env.SystemRoot!,'System32');
 let executable:string,args:string[],firstRecord:object,helper:string|undefined;
 if(t.kind==='existing-pinned-ssh-v1'){
  executable=path.win32.join(process.env.SystemRoot!,'System32','OpenSSH','ssh.exe');
  const st=await fs.promises.lstat(executable);
  if(!st.isFile()||st.isSymbolicLink()||(await fs.promises.realpath(executable)).toLowerCase()!==executable.toLowerCase())throw new Error('Existing native OpenSSH required');
  // Small fixed bootstrap avoids the Windows 32767-character command limit.
  // Only this compiled program hash is executable; no renderer code input.
  const sourceSha=createHash('sha256').update(managedWindowsGuestSshProgram).digest('hex');
  const bootstrap=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
try{
 # OpenSSH supplies an overlapped pipe. Console's synchronous wrapper can read
 # already-buffered bytes, then stall on subsequent packets and EOF.
 Add-Type -TypeDefinition 'using System;using System.IO;using System.Runtime.InteropServices;using System.Threading.Tasks;public static class AglitManagedGuestInput{[DllImport("kernel32.dll",SetLastError=true)]public static extern IntPtr GetStdHandle(int n);[DllImport("kernel32.dll",SetLastError=true)]public static extern uint GetFileType(IntPtr h);public static async Task Pump(Stream input,Stream output){var buffer=new byte[32768];try{int count;while((count=await input.ReadAsync(buffer,0,buffer.Length).ConfigureAwait(false))!=0){await output.WriteAsync(buffer,0,count).ConfigureAwait(false);await output.FlushAsync().ConfigureAwait(false);}}finally{Array.Clear(buffer,0,buffer.Length);}}}'
 $nativeHandle=[AglitManagedGuestInput]::GetStdHandle(-10)
 if([AglitManagedGuestInput]::GetFileType($nativeHandle) -ne 3){throw 'Original native stdin pipe required'}
 $safeNativeHandle=[Microsoft.Win32.SafeHandles.SafeFileHandle]::new($nativeHandle,$false)
 $nativeInput=[IO.FileStream]::new($safeNativeHandle,[IO.FileAccess]::Read,1,$true)
 $bytes=New-Object 'Collections.Generic.List[byte]'
 while($true){$b=$nativeInput.ReadByte();if($b -lt 0){throw 'Private native packet required'};if($b -eq 10){break};$bytes.Add([byte]$b);if($bytes.Count -gt 131072){throw 'Bounded native packet required'}}
 $packet=[Text.UTF8Encoding]::new($false,$true).GetString($bytes.ToArray())|ConvertFrom-Json
 if((@($packet.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'program,scope' -or $packet.program -isnot [string] -or $packet.program.Length -gt 100000){throw 'Closed native packet required'}
 $program=[Convert]::FromBase64String($packet.program);$sha=[Security.Cryptography.SHA256]::Create()
 try{$actual=([BitConverter]::ToString($sha.ComputeHash($program))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($actual -cne '__SOURCE_SHA__'){throw 'Admitted fixed native program required'}
 $scope=$packet.scope;&([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($program)))
}catch{[Console]::Error.WriteLine('Original managed guest transport unavailable');exit 1}
`.replace('__SOURCE_SHA__',sourceSha);
  const command='powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(bootstrap,'utf16le').toString('base64');
  args=['-F','NUL','-T','-i',t.sshIdentityFile,'-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
   '-o',managedWindowsKnownHostsOption(t.sshKnownHostsFile),'-o','GlobalKnownHostsFile=NUL','-o','HostKeyAlias='+t.sshHostKeyAlias,
   '-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','ProxyCommand=none','-o','ProxyJump=none',
   '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2',
   t.sshUser+'@'+t.guestAddress,command];
  firstRecord={program:Buffer.from(managedWindowsGuestSshProgram).toString('base64'),scope:guestScope};
 }else{
  executable=customerWindowsPowerShell();
  const profile=path.win32.join(process.env.APPDATA!,'Aglit Customer Host');await ensureCustomerWindowsPrivateDirectory(profile);
  const directory=path.win32.join(profile,'managed-relays');await ensureCustomerWindowsPrivateDirectory(directory);
  helper=path.win32.join(directory,'direct-'+randomUUID()+'.ps1');
  // Fixed source only; never embed a credential, challenge, enrollment or token.
  await fs.promises.writeFile(helper,'\ufeff'+managedWindowsDirectProgram,{flag:'wx'});directHelpers.add(helper);
  args=['-NoLogo','-NoProfile','-NonInteractive','-File',helper];firstRecord={enrollment,proof};
 }
 const child=spawn(executable,args,{env,windowsHide:true,stdio:['pipe','pipe','ignore']});child.stdin.on('error',()=>{});
 let closed=false,settled=false,exitCode:number|null=null,spawnFailed=false,closePromise:Promise<void>|undefined;
 const invalidationListeners=new Set<()=>void>();
 const invalidate=()=>{for(const listener of invalidationListeners){try{listener();}catch{/* Presentation cannot interrupt relay closure. */}}};
 const exited=new Promise<void>(resolve=>{
  child.once('error',()=>{spawnFailed=true;settled=true;invalidate();resolve();});child.once('close',code=>{exitCode=code;settled=true;invalidate();resolve();});
 });
 const output=new PassThrough();output.on('error',()=>{});
 const close=()=>closePromise??=(async()=>{
  closed=true;invalidate();child.stdin.end();let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   await Promise.race([exited,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Owned managed guest relay has not settled')),12000);})]);
   if(helper&&directHelpers.has(helper)){const st=await fs.promises.lstat(helper);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||digest(await fs.promises.readFile(helper))!==createHash('sha256').update('\ufeff'+managedWindowsDirectProgram).digest('hex'))throw new Error('Owned relay helper bytes changed');await fs.promises.unlink(helper);directHelpers.delete(helper);}
   if(spawnFailed||exitCode!==0)throw new Error('Owned managed guest relay did not settle cleanly');
  }finally{if(timer)clearTimeout(timer);}
 })();
 let token:Buffer|undefined;
 try{
  token=await new Promise<Buffer>((resolve,reject)=>{
   let pending=Buffer.alloc(0);
   const timer=setTimeout(()=>finish(new Error('Original signed guest UI authorization unavailable')),60000);
   const finish=(error?:Error,value?:Buffer)=>{clearTimeout(timer);child.stdout.removeListener('data',data);child.removeListener('error',failed);child.removeListener('close',failed);pending.fill(0);if(error)reject(error);else resolve(value!);};
   const failed=()=>finish(new Error('Original signed guest UI authorization unavailable'));
   const data=(chunk:Buffer)=>{
    const old=pending;pending=Buffer.concat([pending,chunk]);old.fill(0);const at=pending.indexOf(10);
    if(at<0){if(pending.length>16384)finish(new Error('Original signed guest UI authorization unavailable'));return;}
    try{
     if(at>16384)throw Error();const v=JSON.parse(pending.subarray(0,at).toString('utf8'));
     if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='challenge,deviceId,kind,publicKeyFingerprint,sdkToken,signature,vmId'||
      v.kind!=='aglit-managed-windows-guest-ui-ready-v1'||v.deviceId!==enrollment.deviceId||v.vmId!==enrollment.vmId||v.challenge!==challenge||v.publicKeyFingerprint!==enrollment.publicKeyFingerprint||
      typeof v.signature!=='string'||v.signature.length>1400||! /^[A-Za-z0-9+/]+={0,2}$/.test(v.signature)||typeof v.sdkToken!=='string'||! /^[A-Za-z0-9._~-]{16,8190}$/.test(v.sdkToken))throw Error();
     const signature=Buffer.from(v.signature,'base64'),body=Buffer.from('aglit-managed-windows-guest-ui-v1\n'+enrollment.deviceId+'\n'+enrollment.vmId+'\n'+challenge);
     const valid=verify('sha256',body,t.devicePublicKey,signature);signature.fill(0);body.fill(0);if(!valid)throw Error();
     const credential=Buffer.from(v.sdkToken);v.sdkToken=null;const rest=Buffer.from(pending.subarray(at+1));
     finish(undefined,credential);if(rest.length)output.write(rest);child.stdout.pipe(output);
    }catch{finish(new Error('Original signed guest UI authorization unavailable'));}
   };
   child.stdout.on('data',data);child.once('error',failed);child.once('close',failed);
   const packet=Buffer.from(JSON.stringify(firstRecord)+'\n');child.stdin.write(packet,()=>packet.fill(0));
  });
  await assertLive();if(settled)throw new Error('Original managed guest transport detached');
  const lease:CustomerWindowsGuestUiLease={input:child.stdin,output,sdkToken:token,isLive:()=>!closed&&!settled,onInvalidated:listener=>{invalidationListeners.add(listener);return()=>{invalidationListeners.delete(listener);};},assertLive:async()=>{
   if(closed||settled)throw new Error('Original managed guest view detached');await assertLive();
  },close};
  return await openCustomerWindowsGuestUi(lease);
 }catch(error){token?.fill(0);output.destroy();try{await close();}catch{}throw error;}
}
