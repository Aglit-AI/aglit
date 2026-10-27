import path from 'node:path';
import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {createHash,randomBytes,verify} from 'node:crypto';
import type {CustomerManagedWindowsVBoxEnrollment} from '../../host-setup-shared/src/contracts/customer-managed-windows-vbox';
import type {CustomerWindowsGuestLocalOwner} from '../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
import type {CustomerWindowsCustody} from './customer-windows-guest-custody';
import {runCustomerWindowsVerification} from './customer-windows-guest-custody';
import type {CustomerWindowsGuestUser} from './customer-windows-guest-credential-policy';
import {managedWindowsGuestAdmission,customerWindowsManagedGuestUiRelay} from './customer-windows-managed-guest-program';
import {openCustomerWindowsGuestUi} from './customer-windows-guest-ui';

// Only the native managed VBox adapter admits this private renewal frame. The
// original customer/Hyper-V lease renewal additionally requires fresh native proof.
const ownerAndLifetime=String.raw`
const nativeOwner=JSON.parse(process.env.AGLIT_NATIVE_VBOX_OWNER||'null');delete process.env.AGLIT_NATIVE_VBOX_OWNER;
const nativeOwnerKeys='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId';
if(!nativeOwner||Object.keys(nativeOwner).sort().join(',')!==nativeOwnerKeys)throw Error();
const originalAssertScope=assertScope;
assertScope=function(){originalAssertScope();const file=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile','native-local-owner.json'),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>4096||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error();const current=JSON.parse(fs.readFileSync(file,'utf8'));if(!current||Object.keys(current).sort().join(',')!==nativeOwnerKeys||Object.keys(nativeOwner).some(k=>current[k]!==nativeOwner[k]))throw Error();};
let grantExpiresAt=Date.now()+15*60*1000;const renewedChallenges=new Set();
`;
const renewalFrame=String.raw`
 if(scope&&v&&v.kind==='renew'){
  if(Object.keys(v).sort().join(',')!=='challenge,kind,signature'||typeof v.challenge!=='string'||!/^[a-f0-9]{64}$/.test(v.challenge)||typeof v.signature!=='string'||v.signature.length>1400||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.signature)||renewedChallenges.has(v.challenge))throw Error();
  assertScope();const key=privateBytes(keyFile,16384),body=Buffer.from('aglit-managed-windows-guest-ui-v1\n'+scope.deviceId+'\n'+scope.vmId+'\n'+v.challenge),signature=Buffer.from(v.signature,'base64');
  try{if(!crypto.verify('sha256',body,crypto.createPublicKey(crypto.createPrivateKey(key)),signature))throw Error();}finally{key.fill(0);body.fill(0);signature.fill(0);}
  renewedChallenges.add(v.challenge);if(renewedChallenges.size>512)renewedChallenges.delete(renewedChallenges.values().next().value);
  grantExpiresAt=Date.now()+15*60*1000;return;
 }
`;
for(const marker of ['function stop(){','function frame(v){','setInterval(()=>{if(Date.now()>=expiresAt)stop();},1000).unref();'])if(customerWindowsManagedGuestUiRelay.split(marker).length!==2)throw Error('Managed relay renewal closure changed');
const renewableRelay=customerWindowsManagedGuestUiRelay
 .replace('function stop(){',()=>ownerAndLifetime+'\nfunction stop(){')
 .replace('function frame(v){',()=>'function frame(v){\n'+renewalFrame)
 .replace('setInterval(()=>{if(Date.now()>=expiresAt)stop();},1000).unref();',()=>"setInterval(()=>{if(Date.now()>=grantExpiresAt||Date.now()>=expiresAt)stop();},1000).unref();");
const originalRelay=Buffer.from(customerWindowsManagedGuestUiRelay).toString('base64');
if(managedWindowsGuestAdmission.split(originalRelay).length!==2)throw Error('Managed relay admission closure changed');
const renewableAdmission=managedWindowsGuestAdmission.replace(originalRelay,()=>Buffer.from(renewableRelay).toString('base64'));

const ownerAdmission=String.raw`
 $owner=$packet.owner;$scope=$packet.scope
 if((@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId' -or $owner.kind -cne 'customer-windows-local-guest-owner-v1'){throw 'Native owner required'}
 $profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
 $file=Join-Path $profile 'native-local-owner.json';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 foreach($p in @((Split-Path $profile),$profile,$file)){
  $s=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
  if(($s.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Current private native owner required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Current private native owner required'}}
 }
 $actual=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
 if((@($actual.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($owner.PSObject.Properties.Name|Sort-Object)-join ',')){throw 'Current native owner changed'}
 foreach($name in $owner.PSObject.Properties.Name){if($actual.$name -cne $owner.$name){throw 'Current native owner changed'}}
 if($scope.guestNodePath -cne 'native-local-application-node'){throw 'Fixed managed Node selector required'}
 $scope.guestNodePath=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\application\resources\app.asar.unpacked\dist-electron\runtime\node.exe'
 __ADMISSION__
 $info.EnvironmentVariables['LOCALAPPDATA']=[Environment]::GetFolderPath('LocalApplicationData')
 $info.EnvironmentVariables['AGLIT_NATIVE_VBOX_OWNER']=($owner|ConvertTo-Json -Compress)
 if($info.Arguments.Length+$info.FileName.Length+4 -gt 32766){throw 'Bounded fixed managed Node command required'}
`.replace('__ADMISSION__',()=>renewableAdmission);

const program=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$child=$null
try{
 $input=[Console]::OpenStandardInput();$bytes=New-Object 'Collections.Generic.List[byte]'
 while($true){$b=$input.ReadByte();if($b -lt 0){throw 'Native scope required'};if($b -eq 10){break};$bytes.Add([byte]$b);if($bytes.Count -gt 16384){throw 'Bounded native scope required'}}
 $packet=[Text.UTF8Encoding]::new($false,$true).GetString($bytes.ToArray())|ConvertFrom-Json
 if((@($packet.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'owner,scope'){throw 'Closed native scope required'}
 __OWNER_ADMISSION__
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info;if(!$child.Start()){throw 'Managed relay unavailable'}
 $child.StandardInput.WriteLine(($scope.proof|ConvertTo-Json -Compress));$child.StandardInput.Flush()
 $toGuest=$input.CopyToAsync($child.StandardInput.BaseStream);$fromGuest=$child.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput());$errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
 while(!$child.WaitForExit(100)){if($toGuest.IsCompleted){$child.StandardInput.Close()};if($toGuest.IsFaulted -or $fromGuest.IsFaulted){throw 'Managed relay detached'}}
 $fromGuest.GetAwaiter().GetResult();if($child.ExitCode -ne 0){throw 'Managed relay failed'}
}catch{[Console]::Error.WriteLine('Original managed VBox transport unavailable');exit 1}
finally{if($child){if(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Owned managed relay closure unconfirmed'}};$child.Dispose()}}
`.replace('__OWNER_ADMISSION__',()=>ownerAdmission);

/** Fresh native grant only: close stdin immediately after the challenge, join
 * that exact collector and return no channels or persistent process. */
export const managedWindowsVBoxViewerGrantProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$child=$null
try{
 $packet=[Console]::In.ReadToEnd()|ConvertFrom-Json
 if((@($packet.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'owner,scope'){throw 'Closed native scope required'}
 __OWNER_ADMISSION__
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info;if(!$child.Start()){throw 'Managed grant collector unavailable'}
 $child.StandardInput.WriteLine(($scope.proof|ConvertTo-Json -Compress));$child.StandardInput.Close()
 $read=$child.StandardOutput.ReadToEndAsync();$errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
 if(!$child.WaitForExit(12000)){throw 'Managed grant collector timed out'}
 if($child.ExitCode -ne 0 -or !$read.Wait(2000) -or $read.Result.Length -gt 16384 -or !$errors.Wait(2000)){throw 'Managed grant collector failed'}
 [Console]::Write($read.Result)
}catch{[Console]::Error.WriteLine('Original managed VBox grant unavailable');exit 1}
finally{if($child){if(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Owned managed grant collector closure unconfirmed'}};$child.Dispose()}}
`.replace('__OWNER_ADMISSION__',()=>ownerAdmission);


// The managed relay closure exceeds Windows' command-line limit. Its compiled
// bytes enter private stdin; this small trampoline admits only that exact hash.
const bootstrap=String.raw`
$ErrorActionPreference='Stop'
try{
 $input=[Console]::OpenStandardInput();$bytes=[Collections.Generic.List[byte]]::new()
 while($true){$b=$input.ReadByte();if($b -lt 0){throw 'Fixed program required'};if($b -eq 10){break};$bytes.Add([byte]$b);if($bytes.Count -gt 131072){throw 'Bounded fixed program required'}}
 $packet=[Text.UTF8Encoding]::new($false,$true).GetString($bytes.ToArray())|ConvertFrom-Json
 if((@($packet.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'program' -or $packet.program -isnot [string] -or $packet.program.Length -gt 100000){throw 'Closed fixed program required'}
 $source=[Convert]::FromBase64String($packet.program);$h=[Security.Cryptography.SHA256]::Create()
 try{$sha=([BitConverter]::ToString($h.ComputeHash($source))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}
 if($sha -cne '__PROGRAM_SHA__'){throw 'Reviewed fixed managed relay required'}
 &([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($source)))
}catch{[Console]::Error.WriteLine('Original managed VBox transport unavailable');exit 1}
`.replace('__PROGRAM_SHA__',createHash('sha256').update(program).digest('hex'));

const oracle=String.raw`$ErrorActionPreference='Stop';$exe=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe';$i=Get-Item -LiteralPath $exe -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Native Oracle executable required'};$s=Get-AuthenticodeSignature -LiteralPath $exe;if($s.Status -ne 'Valid' -or !$s.SignerCertificate -or $s.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)'){throw 'Native Oracle publisher required'};[Console]::Write($exe)`;
const relays=new Set<ReturnType<typeof spawn>>();
export function assertManagedWindowsVBoxRelaysClosed():void{if(relays.size)throw Error('Owned managed VBox relays remain open');}
function signedGrant(value:unknown,e:Readonly<CustomerManagedWindowsVBoxEnrollment>,challenge:string){
 const v=value as Record<string,unknown>;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='challenge,deviceId,kind,publicKeyFingerprint,sdkToken,signature,vmId'||v.kind!=='aglit-managed-windows-guest-ui-ready-v1'||v.challenge!==challenge||v.deviceId!==e.deviceId||v.vmId!==e.vmId||v.publicKeyFingerprint!==e.publicKeyFingerprint||typeof v.signature!=='string'||v.signature.length>1400||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.signature)||typeof v.sdkToken!=='string'||!/^[A-Za-z0-9._~-]{16,8190}$/.test(v.sdkToken))throw Error('Fresh signed managed VBox grant required');
 const body=Buffer.from('aglit-managed-windows-guest-ui-v1\n'+e.deviceId+'\n'+e.vmId+'\n'+challenge),signature=Buffer.from(v.signature,'base64');
 try{if(!verify('sha256',body,e.devicePublicKey,signature))throw Error('Fresh signed managed VBox grant required');}finally{body.fill(0);signature.fill(0);}
 const sdkToken=Buffer.from(v.sdkToken),proof=v.signature;v.sdkToken=null;return {sdkToken,signature:proof};
}

/** Called only inside the existing runtime's private password callback after
 * administrative and actual sealed/native ownership have independently matched. */
export async function openManagedWindowsVBoxProductUi(deps:{custody:CustomerWindowsCustody;owner:Readonly<CustomerWindowsGuestLocalOwner>;
 enrollment:Readonly<CustomerManagedWindowsVBoxEnrollment>;nodeSha256:string;passwordFile:string;user:CustomerWindowsGuestUser;signal:AbortSignal;assertLive():Promise<void>;releaseCustody():Promise<void>;renewGrant(challenge:string):Promise<string>}){
 deps.signal.throwIfAborted();await deps.assertLive();
 const paths=await deps.custody.ownedPaths(),record=await deps.custody.ownerRecord(),e=deps.enrollment;
 if(record.vmId!==e.vmId||record.installationId!==e.installationId||record.hostBinding!==e.hostBinding||record.sid!==e.runtimeSid||
  path.win32.dirname(deps.passwordFile).toLowerCase()!==paths.root.toLowerCase()||!/^guest-password-[a-f0-9-]{36}\.tmp$/.test(path.win32.basename(deps.passwordFile))||
  !['admin','aglit'].includes(deps.user)||!/^[a-f0-9]{64}$/.test(deps.nodeSha256))throw Error('Original managed VBox transport custody required');
 const executable=await runCustomerWindowsVerification(oracle);
 const env:NodeJS.ProcessEnv={};for(const name of ['SystemRoot','WINDIR','COMSPEC','TEMP','TMP','LOCALAPPDATA','USERPROFILE','HOMEDRIVE','HOMEPATH'])if(process.env[name])env[name]=process.env[name];
 env.PATH=path.win32.dirname(executable)+';'+path.win32.join(process.env.SystemRoot!,'System32');env.VBOX_USER_HOME=path.win32.join(paths.root,'engine');
 const encoded=Buffer.from(bootstrap,'utf16le').toString('base64');if(encoded.length+executable.length+deps.passwordFile.length+1024>32766)throw Error('Bounded native managed command line required');
 deps.signal.throwIfAborted();
 // Native lease revocation/expiry closes this exact tracked child. A fixed
 // VBox timeout would drop healthy streams even after successful renewal.
 const child=spawn(executable,['--nologo','guestcontrol',record.vmId,'run','--exe','C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe','--username',deps.user,'--passwordfile',deps.passwordFile,'--profile','--wait-stdout','--wait-stderr','--','-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 relays.add(child);child.stdin.on('error',()=>{});let settled=false,code:number|null=null,closed=false,closing:Promise<void>|undefined;
 let view:Awaited<ReturnType<typeof openCustomerWindowsGuestUi>>|undefined;
 const listeners=new Set<()=>void>(),invalidate=()=>{for(const listener of listeners){try{listener();}catch{}}};
 const exited=new Promise<void>(resolve=>{child.once('error',()=>{invalidate();});child.once('close',value=>{code=value;settled=true;relays.delete(child);deps.signal.removeEventListener('abort',revoke);invalidate();void view?.detach().catch(()=>{});void deps.releaseCustody().catch(()=>{});resolve();});});
 const output=new PassThrough();output.on('error',()=>{});
 const close=()=>closing??=(async()=>{closed=true;deps.signal.removeEventListener('abort',revoke);invalidate();child.stdin.end();let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([exited,new Promise<never>((_r,reject)=>{timer=setTimeout(()=>reject(Error('Owned managed VBox relay closure unconfirmed')),12000);})]);if(code!==0)throw Error('Owned managed VBox relay failed');}finally{if(timer)clearTimeout(timer);if(settled)await deps.releaseCustody();}})();
 const revoke=()=>{invalidate();void(view?view.detach():close()).catch(()=>{});};
 deps.signal.addEventListener('abort',revoke,{once:true});
 const challenge=randomBytes(32).toString('hex');let token:Buffer|undefined;
 try{
  token=await new Promise<Buffer>((resolve,reject)=>{let pending=Buffer.alloc(0);const timer=setTimeout(()=>finish(Error('Signed managed VBox authorization unavailable')),60000);
   const finish=(error?:Error,value?:Buffer)=>{clearTimeout(timer);child.stdout.removeListener('data',data);child.removeListener('close',failed);child.removeListener('error',failed);deps.signal.removeEventListener('abort',failed);pending.fill(0);error?reject(error):resolve(value!);};
   const failed=()=>finish(Error('Signed managed VBox authorization unavailable'));
   const data=(bytes:Buffer)=>{const old=pending;pending=Buffer.concat([pending,bytes]);old.fill(0);const at=pending.indexOf(10);if(at<0){if(pending.length>16384)failed();return;}try{
    if(at>16384)throw Error();const grant=signedGrant(JSON.parse(pending.subarray(0,at).toString('utf8')),e,challenge);
    const rest=Buffer.from(pending.subarray(at+1));finish(undefined,grant.sdkToken);if(rest.length)output.write(rest);child.stdout.pipe(output);
   }catch{failed();}};
   child.stdout.on('data',data);child.once('close',failed);child.once('error',failed);deps.signal.addEventListener('abort',failed,{once:true});
   if(deps.signal.aborted){failed();return;}
   const scope={guestSid:e.guestSid,guestHardwareId:e.guestHardwareId,guestNodePath:'native-local-application-node',guestNodeSha256:deps.nodeSha256,
    proof:{kind:'aglit-managed-windows-guest-ui-scope-v1',deviceId:e.deviceId,vmId:e.vmId,publicKeyFingerprint:e.publicKeyFingerprint,challenge}};
   // The guest derives its actual LocalApplicationData path instead of trusting
   // the login name as a Windows profile directory.
   const packet=Buffer.from(JSON.stringify({program:Buffer.from(program).toString('base64')})+'\n'+JSON.stringify({owner:deps.owner,scope})+'\n');child.stdin.write(packet,()=>packet.fill(0));
  });
  deps.signal.throwIfAborted();await deps.assertLive();if(settled)throw Error('Original managed VBox transport detached');
  const renewSdkToken=async()=>{
   await deps.assertLive();if(closed||settled)throw Error('Original managed VBox view detached');
   const nonce=randomBytes(32).toString('hex'),grant=signedGrant(JSON.parse(await deps.renewGrant(nonce)),e,nonce);
   try{
    await deps.assertLive();if(closed||settled)throw Error('Original managed VBox view detached');
    const packet=Buffer.from(JSON.stringify({kind:'renew',challenge:nonce,signature:grant.signature})+'\n');
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Managed relay renewal unresolved')),5000);child.stdin.write(packet,error=>{clearTimeout(timer);packet.fill(0);error?reject(error):resolve();});});
    await deps.assertLive();return grant.sdkToken;
   }catch(error){grant.sdkToken.fill(0);throw error;}
  };
  view=await openCustomerWindowsGuestUi({input:child.stdin,output,sdkToken:token,close,renewSdkToken,isLive:()=>!closed&&!settled&&!deps.signal.aborted,onInvalidated:listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},assertLive:async()=>{deps.signal.throwIfAborted();if(closed||settled)throw Error('Original managed VBox view detached');await deps.assertLive();}});
  deps.signal.throwIfAborted();return view;
 }catch(error){token?.fill(0);output.destroy();try{await view?.detach();}catch{}try{await close();}catch{}throw error;}
}
