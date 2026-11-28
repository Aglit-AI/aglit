import type {CustomerWindowsGuestUser} from './customer-windows-guest-credential-policy';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { customerWindowsGuestUiProgram } from './customer-windows-guest-ui-program';
import { readCustomerWindowsNativeFacts } from '../../desktop-app/electron/customer-windows-native';
import { runCustomerWindowsVerification, type CustomerWindowsCustody } from './customer-windows-guest-custody';
import type { CustomerWindowsGuestUiLease } from './customer-windows-guest-ui';

// Existing native Oracle admission, independently checked before streaming.
const executableAdmission=String.raw`
$ErrorActionPreference='Stop'
$exe=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe'
$item=Get-Item -LiteralPath $exe -Force
if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Installed executable required'}
$sig=Get-AuthenticodeSignature -LiteralPath $exe
if($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)'){throw 'Verified Oracle publisher required'}
[Console]::Write($exe)
`;
type NativeOwner=Readonly<{kind:'customer-windows-local-guest-owner-v1';installationId:string;hostBinding:string;vmId:string;guestSid:string;guestHardwareId:string;enrollmentRevision:string}>;

// A rejected open/close is not proof that its native guestcontrol child closed.
// Retain every owned occurrence until its actual ChildProcess close event.
const ownedGuestUiRelays=new Set<ReturnType<typeof spawn>>();
export function assertCustomerWindowsGuestUiRelaysClosed():void {
  if(ownedGuestUiRelays.size)throw new Error('Owned Windows guest UI relay closure remains unconfirmed');
}

/** Called only from the private DPAPI runtime credential callback. The password
 * file is retired by that callback immediately after this ready handshake.
 * No credentials, arbitrary executable, renderer paths or destination inputs. */
export async function openCustomerWindowsGuestUiLease(deps:{
  custody:CustomerWindowsCustody;owner:NativeOwner;nodeSha256:string;
  passwordFile:string;user:CustomerWindowsGuestUser;assertLive():Promise<void>;
}):Promise<CustomerWindowsGuestUiLease> {
  await deps.assertLive();
  if(!['aglit','admin'].includes(deps.user)||!/^[a-f0-9]{64}$/.test(deps.nodeSha256))throw new Error('Admitted guest Node checksum required');
  const owner=await deps.custody.ownerRecord(),paths=await deps.custody.ownedPaths();
  const facts=await readCustomerWindowsNativeFacts();
  if(owner.sid!==facts.sid||owner.hostBinding!==facts.hostBinding||owner.vmId!==deps.owner.guestHardwareId||
    owner.installationId!==deps.owner.installationId||owner.hostBinding!==deps.owner.hostBinding||deps.owner.vmId!=='aglit-'+owner.vmId||
    path.win32.dirname(deps.passwordFile).toLowerCase()!==paths.root.toLowerCase()||
    !/^guest-password-[a-f0-9-]{36}\.tmp$/.test(path.win32.basename(deps.passwordFile)))throw new Error('Original native guest custody required');
  const openLegacyRelay=async()=>{
  const executable=await runCustomerWindowsVerification(executableAdmission);
  if(executable.toLowerCase()!==path.win32.join(facts.programFiles,'Oracle','VirtualBox','VBoxManage.exe').toLowerCase())throw new Error('System-installed guest transport required');
  const env:NodeJS.ProcessEnv={};
  for(const name of ['SystemRoot','WINDIR','COMSPEC','TEMP','TMP','LOCALAPPDATA','USERPROFILE','HOMEDRIVE','HOMEPATH'])if(process.env[name])env[name]=process.env[name];
  env.PATH=path.win32.dirname(executable)+';'+path.win32.join(process.env.SystemRoot!,'System32');
  env.VBOX_USER_HOME=path.win32.join(paths.root,'engine');
  return spawn(executable,['--nologo','guestcontrol',owner.vmId,'run','--exe','C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    '--username',deps.user,'--passwordfile',deps.passwordFile,'--profile','--wait-stdout','--wait-stderr','--timeout','900000','--',
    '-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(customerWindowsGuestUiProgram,'utf16le').toString('base64')],
    {env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  };
  const child=deps.custody.openUiRelay?await deps.custody.openUiRelay(deps.user,deps.passwordFile):await openLegacyRelay();
  ownedGuestUiRelays.add(child);
  child.stdin.on('error',()=>{});
  let settled=false,exitCode:number|null=null,spawnFailed=false;
  const invalidationListeners=new Set<()=>void>();let closing=false;
  const invalidate=()=>{for(const listener of invalidationListeners){try{listener();}catch{/* Native closure must notify every observer. */}}};
  const exited=new Promise<void>(resolve=>{
    child.once('error',()=>{spawnFailed=true;settled=true;invalidate();resolve();});
    child.once('close',code=>{ownedGuestUiRelays.delete(child);exitCode=code;settled=true;invalidate();resolve();});
  });
  let closePromise:Promise<void>|undefined;
  const close=()=>closePromise??=(async()=>{
    closing=true;invalidate();
    child.stdin.end();
    let deadline:ReturnType<typeof setTimeout>|undefined;
    try {
      await Promise.race([exited,new Promise<never>((_resolve,reject)=>{deadline=setTimeout(()=>reject(new Error('Owned guest UI relay has not settled')),10000);})]);
      if(spawnFailed||exitCode!==0)throw new Error('Owned guest UI relay did not settle cleanly');
    }finally{if(deadline)clearTimeout(deadline);}
  })();
  const output=new PassThrough();output.on('error',()=>{});
  let token:Buffer|undefined;
  try {
    token=await new Promise<Buffer>((resolve,reject)=>{
      let pending=Buffer.alloc(0);
      const timer=setTimeout(()=>finish(new Error('Original guest UI authorization unavailable')),20000);
      const finish=(error?:Error,value?:Buffer)=>{
        clearTimeout(timer);child.stdout.removeListener('data',data);child.removeListener('error',failed);child.removeListener('close',failed);
        pending.fill(0);if(error)reject(error);else resolve(value!);
      };
      const failed=()=>finish(new Error('Original guest UI authorization unavailable'));
      const data=(chunk:Buffer)=>{
        const previous=pending;pending=Buffer.concat([pending,chunk]);previous.fill(0);
        const at=pending.indexOf(10);
        if(at<0){if(pending.length>16384)finish(new Error('Original guest UI authorization unavailable'));return;}
        try {
          if(at>16384)throw Error();
          const v=JSON.parse(pending.subarray(0,at).toString('utf8'));
          if(['aglit-windows-guest-ui-failure-v1','aglit-windows-direct-failure-v1'].includes(v?.kind)&&(['guard,kind,line,nativeClass','guard,kind,line,nativeClass,resource'].includes(Object.keys(v).sort().join(',')))&&(!('resource' in v)||Number.isInteger(v.resource)&&v.resource>=0&&v.resource<=10)&&Number.isInteger(v.guard)&&v.guard>=-1&&v.guard<128&&Number.isInteger(v.line)&&v.line>0&&/^[A-Za-z]+Exception$/.test(v.nativeClass)){finish(new Error((v.kind==='aglit-windows-direct-failure-v1'?'Native UI stream failed ':'Guest UI initialization failed ')+v.nativeClass+':'+v.line+':guard'+v.guard+('resource' in v?':resource'+v.resource:'')));return;}
          if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='enrollmentRevision,installationId,kind,sdkToken'||
            v.kind!=='aglit-windows-guest-ui-ready-v1'||v.installationId!==deps.owner.installationId||v.enrollmentRevision!==deps.owner.enrollmentRevision||
            typeof v.sdkToken!=='string'||! /^[A-Za-z0-9._~-]{16,8190}$/.test(v.sdkToken))throw Error();
          const credential=Buffer.from(v.sdkToken);v.sdkToken=null;
          const rest=Buffer.from(pending.subarray(at+1));
          finish(undefined,credential);if(rest.length)output.write(rest);child.stdout.pipe(output);
        }catch{finish(new Error('Original guest UI authorization unavailable'));}
      };
      child.stdout.on('data',data);child.once('error',failed);child.once('close',failed);
      const record=Buffer.from(JSON.stringify({owner:deps.owner,nodeSha256:deps.nodeSha256})+'\n');
      child.stdin.write(record,()=>record.fill(0));
    });
    await deps.assertLive();if(settled)throw new Error('Original guest UI transport unavailable');
    return {input:child.stdin,output,sdkToken:token,isLive:()=>!settled&&!closing,onInvalidated:listener=>{invalidationListeners.add(listener);return()=>{invalidationListeners.delete(listener);};},assertLive:async()=>{
      if(settled)throw new Error('Guest UI transport detached');await deps.assertLive();
    },close};
  }catch(error){
    token?.fill(0);output.destroy();child.stdin.end();
    // Never terminate the VM or its app. A failed owned native transport is
    // bounded by its own deadline; failed settlement is retained as a blocker.
    try{await close();}catch{}
    throw error;
  }
}
