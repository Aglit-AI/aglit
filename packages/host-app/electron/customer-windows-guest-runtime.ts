import {parseCustomerWindowsPublicReleaseToolsProof,type CustomerPublicReleaseCheck} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import {WINDOWS_RELEASE_GUEST_PROGRAM,WINDOWS_RELEASE_GUEST_NATIVE} from './customer-windows-release-guest';
import fs from 'node:fs';
import {customerWindowsDefaultGuestCredential,validCustomerWindowsGuestCredential,validCustomerWindowsChosenPassword,type CustomerWindowsGuestUser} from './customer-windows-guest-credential-policy';
import {customerWindowsGuestProgram} from './customer-windows-guest-program';
import {installedCustomerWindowsGuestBaseline,customerWindowsInstallNativeBaseline,customerWindowsGuestArchivePath} from './customer-windows-guest-baseline-install';
import {customerWindowsGuestSignIn,type CustomerWindowsGuestSignInChoice} from './customer-windows-guest-sign-in';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import type {CustomerWindowsGuestLocalOwner} from '../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
import {customerWindowsSharedAppBootstrap,customerWindowsProviderCopy,customerWindowsApplicationCopyPlan} from './customer-windows-guest-bootstrap';
import type {CustomerWindowsAccountReference} from './customer-windows-accounts';
import {CustomerWindowsGuestCustody} from './customer-windows-guest-custody';
import {readCustomerWindowsNativeReadiness} from './customer-windows-readiness';
import {CUSTOMER_DOWNLOAD_GUEST_OBSERVATION} from './customer-download-guest-observation';
import {openCustomerWindowsGuestUiLease} from './customer-windows-guest-ui-native';
import {openCustomerWindowsGuestUi} from './customer-windows-guest-ui';
import {parseCustomerWindowsActivation,parseCustomerWindowsApplicationBootstrap,
 type CustomerWindowsActivationCheckpoint,type CustomerWindowsApplicationBootstrap} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';

export interface CustomerWindowsProtectedStorage {
  isEncryptionAvailable():boolean;encryptString(value:string):Buffer;decryptString(value:Buffer):string;
}
type ActivationCheckpoint=CustomerWindowsActivationCheckpoint;
type SecretRecord={kind:'customer-windows-provisioning-v1';sid:string;hostBinding:string;installationId:string;vmId:string;
  user:CustomerWindowsGuestUser;password:string;credentialPolicy?:'shared-admin-v1';state:'prepared'|'enrolled';enrollment?:CustomerWindowsGuestLocalOwner;signInMode?:'automatic'|'password';pendingPassword?:string;activationTracking?:1;activation?:ActivationCheckpoint};
const validGuestPassword=validCustomerWindowsChosenPassword;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const guestIdentityScript=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$computer=Get-CimInstance Win32_ComputerSystem
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($computer.Model -ne 'VirtualBox' -or $hardware -ne $r.hardwareId -or $sid -notmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'Original native Windows VM required'}
$os=Get-CimInstance Win32_OperatingSystem;$tpm=Get-CimInstance -Namespace root/cimv2/security/microsofttpm -ClassName Win32_Tpm
if($os.ProductType -ne 1 -or [int]$os.BuildNumber -lt 22000 -or !$tpm -or $tpm.SpecVersion -notmatch '^2\.0' -or !(Confirm-SecureBootUEFI)){throw 'Supported Windows 11 TPM and Secure Boot required'}
[pscustomobject]@{guestSid=$sid;guestHardwareId=$hardware;localAppData=[Environment]::GetFolderPath('LocalApplicationData');home=[Environment]::GetFolderPath('UserProfile')}|ConvertTo-Json -Compress
`;
const guestOwnerWriter=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or $hardware -ne $r.guestHardwareId -or $sid.Value -ne $r.guestSid){throw 'Original native Windows VM required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
$profile=Join-Path $parent 'profile'
function PrivateAcl($p,$isDirectory){
 $item=Get-Item -LiteralPath $p -Force
 if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native guest profile required'}
 if($isDirectory){$acl=New-Object Security.AccessControl.DirectorySecurity}else{$acl=New-Object Security.AccessControl.FileSecurity}
 $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($account in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){
  if($isDirectory){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
  else{$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($account,'FullControl','Allow')))}
 }
 Set-Acl -LiteralPath $p -AclObject $acl
}
foreach($p in @($parent,$profile)){
 if(Test-Path -LiteralPath $p){
  $item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
  if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected){throw 'Existing profile preserved'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing profile preserved'}}
 }else{New-Item -ItemType Directory -Path $p|Out-Null;PrivateAcl $p $true}
}
$file=Join-Path $profile 'native-local-owner.json'
$json=$r|ConvertTo-Json -Compress
if(Test-Path -LiteralPath $file){
 $item=Get-Item -LiteralPath $file -Force
 $acl=Get-Acl -LiteralPath $file
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.Length -gt 4096 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected -or (Get-Content -LiteralPath $file -Raw).Trim() -ne $json){throw 'Existing enrollment preserved'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing enrollment preserved'}}
}else{New-Item -ItemType File -Path $file|Out-Null;PrivateAcl $file $false;[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))}
[Console]::Write('enrolled')
`;
// Assertion never creates or repairs a missing enrollment/profile.
const guestOwnerAssertion=guestOwnerWriter
 .replace('New-Item -ItemType Directory -Path $p|Out-Null;PrivateAcl $p $true',"throw 'Existing native guest profile required'")
 .replace("New-Item -ItemType File -Path $file|Out-Null;PrivateAcl $file $false;[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))","throw 'Existing native guest enrollment required'");
const guestProvisioningCleanup=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.guestHardwareId -or $sid -ne $r.guestSid){throw 'Original guest provisioning required'}
$winlogon=Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
if($winlogon.AutoAdminLogon -ne '0' -or $winlogon.DefaultPassword -or [int]$winlogon.AutoLogonCount -ne 0){throw 'Temporary automatic login not retired'}
# Remove only this generated answer at documented cached-answer locations.
# A foreign or changed cached answer is preserved and blocks completion.
foreach($relative in @('Panther\unattend.xml','Panther\Unattend\unattend.xml','System32\Sysprep\unattend.xml')){
 $file=Join-Path $env:SystemRoot $relative
 if(!(Test-Path -LiteralPath $file)){continue}
 $item=Get-Item -LiteralPath $file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 65536){throw 'Foreign cached answer preserved'}
 $text=[IO.File]::ReadAllText($file)
 if($text -notmatch "Aglit's Windows guest answer template" -or $text -notmatch 'Aglit Mini Computer'){throw 'Foreign cached answer preserved'}
 Remove-Item -LiteralPath $file -Force
}
[Console]::Write('retired')
`;
const localSdkScript=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or $hardware -ne $r.owner.guestHardwareId -or $sid -ne $r.owner.guestSid){throw 'Native guest identity changed'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$marker=Get-Content -LiteralPath (Join-Path $profile 'native-local-owner.json') -Raw|ConvertFrom-Json
foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$name -ne $r.owner.$name){throw 'Native guest enrollment changed'}}
if($r.path -notin @('/customer-guest/configuration','/customer-guest/session-authority')){throw 'Native SDK operation unavailable'}
$file=Join-Path $profile 'ipc\sdk-ipc.json'
$item=Get-Item -LiteralPath $file -Force
if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.Length -gt 16384){throw 'Private native SDK unavailable'}
$acl=Get-Acl -LiteralPath $file
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid){throw 'Private native SDK unavailable'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native SDK unavailable'}}
$cfg=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
if(!$cfg.token -or $cfg.token.Length -gt 16384){throw 'Private native SDK unavailable'}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117'+$r.path)
$request.Method='POST';$request.AllowAutoRedirect=$false;$request.Timeout=8000;$request.ReadWriteTimeout=8000
$request.ContentType='application/json';$request.Headers.Add('x-aglit-sdk-authorization',[string]$cfg.token)
$bytes=[Text.Encoding]::UTF8.GetBytes(($r.body|ConvertTo-Json -Depth 12 -Compress));$request.ContentLength=$bytes.Length
$stream=$request.GetRequestStream();try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose();[Array]::Clear($bytes,0,$bytes.Length)}
$response=$request.GetResponse();try{
 if([int]$response.StatusCode -ne 200){throw 'Native SDK operation failed'}
 $reader=[IO.StreamReader]::new($response.GetResponseStream());$buffer=New-Object char[] 8193;$read=$reader.ReadBlock($buffer,0,8193)
 if($read -gt 8192){throw 'Native SDK response too large'}
 [Console]::Write([string]::new($buffer,0,$read))
}finally{$response.Dispose()}
`;

/** Private guestcontrol authority; the factory exposes no password or arbitrary command IPC. */
export class CustomerWindowsGuestRuntime {
 constructor(private readonly deps:{custody:CustomerWindowsGuestCustody;storage:CustomerWindowsProtectedStorage;assertRuntime():void}){}
 private async location(){this.deps.assertRuntime();if(!this.deps.storage.isEncryptionAvailable())throw new Error('Windows protected guest storage unavailable');return this.deps.custody.ownedPaths();}
 private async load():Promise<SecretRecord|null>{
  const paths=await this.location();const file=path.win32.join(paths.root,'guest-provisioning.dpapi');
  let stat:fs.Stats;try{stat=await fs.promises.lstat(file)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>16384||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw new Error('Private guest provisioning record required');
  const encrypted=await fs.promises.readFile(file);try{
   const v=JSON.parse(this.deps.storage.decryptString(encrypted)) as SecretRecord;const owner=await this.deps.custody.ownerRecord();
   if(!v||v.kind!=='customer-windows-provisioning-v1'||v.sid!==owner.sid||v.hostBinding!==owner.hostBinding||v.installationId!==owner.installationId||v.vmId!==owner.vmId||!validCustomerWindowsGuestCredential(v)||!['prepared','enrolled'].includes(v.state))throw new Error('Original protected guest provisioning required');
   const allowed=new Set(['kind','sid','hostBinding','installationId','vmId','user','password','credentialPolicy','state','enrollment','signInMode','pendingPassword','activationTracking','activation']);
   if(Object.keys(v).some(key=>!allowed.has(key))||(v.signInMode!==undefined&&!['automatic','password'].includes(v.signInMode))||(v.pendingPassword!==undefined&&!validGuestPassword(v.pendingPassword)))throw new Error('Closed private provisioning record required');
   if(v.state==='enrolled'&&!v.enrollment)throw new Error('Actual native enrollment required');
   if(v.activationTracking!==undefined&&v.activationTracking!==1)throw new Error('Closed activation tracking required');
   if(v.activation!==undefined){if(!v.enrollment||v.state!=='enrolled')throw new Error('Closed native activation checkpoint required');v.activation=parseCustomerWindowsActivation(v.activation);}
   if(v.enrollment){const e=v.enrollment;if(Object.keys(e).sort().join(',')!=='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'||e.kind!=='customer-windows-local-guest-owner-v1'||e.installationId!==v.installationId||e.hostBinding!==v.hostBinding||e.vmId!=='aglit-'+v.vmId||e.guestHardwareId!==v.vmId||typeof e.guestSid!=='string'||!/^S-1-5-21-(\d+-){3}\d+$/.test(e.guestSid)||typeof e.enrollmentRevision!=='string'||!uuid.test(e.enrollmentRevision))throw new Error('Original native enrollment required');}
   return v;
  }finally{encrypted.fill(0);}
 }
 private async save(v:SecretRecord){const paths=await this.location();const encrypted=this.deps.storage.encryptString(JSON.stringify(v));const temp=path.win32.join(paths.root,randomUUID()+'.dpapi.tmp');try{await fs.promises.writeFile(temp,encrypted,{flag:'wx'});await fs.promises.rename(temp,path.win32.join(paths.root,'guest-provisioning.dpapi'));}finally{encrypted.fill(0);}}
 private async password<T>(v:SecretRecord,action:(file:string)=>Promise<T>):Promise<T>{
  const paths=await this.location();const file=path.win32.join(paths.root,'guest-password-'+randomUUID()+'.tmp');
  const bytes=Buffer.from(v.password+'\n');try{await fs.promises.writeFile(file,bytes,{flag:'wx'});return await action(file);}finally{bytes.fill(0);const stat=await fs.promises.lstat(file).catch(()=>null);if(stat?.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1)await fs.promises.unlink(file);}
 }
 async prepare(signal:AbortSignal):Promise<void>{
  if(await this.load())throw new Error('Existing guest provisioning preserved');
  const owner=await this.deps.custody.ownerRecord();const v:SecretRecord={kind:'customer-windows-provisioning-v1',sid:owner.sid,hostBinding:owner.hostBinding,installationId:owner.installationId,vmId:owner.vmId,...customerWindowsDefaultGuestCredential,state:'prepared',activationTracking:1};
  await this.save(v);await this.password(v,file=>this.deps.custody.prepareUnattended(file,v.user,signal));
 }
 private async run(source:string,data:object,signal?:AbortSignal,timeout=30000):Promise<string>{
  const v=await this.load();if(!v)throw new Error('Private guest provisioning unavailable');
  return this.runRecord(v,source,data,signal,timeout);
 }
 private async runRecord(v:SecretRecord,source:string,data:object,signal?:AbortSignal,timeout=30000):Promise<string>{
  const record=Buffer.from(JSON.stringify(data)),code=Buffer.from(source,'utf16le');
  if(record.length<2||record.length>4*1024**2||code.length<2||code.length>262144){record.fill(0);code.fill(0);throw new Error('Bounded private guest program required');}
  const input=Buffer.from(JSON.stringify({code:code.toString('base64'),data:record.toString('base64'),scope:{guestHardwareId:v.vmId,guestSid:v.enrollment?.guestSid??null}}));
  record.fill(0);code.fill(0);
  try{return await this.password(v,file=>this.deps.custody.guestControl(['run','--exe','C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe','--username',v.user,'--passwordfile',file,'--profile','--wait-stdout','--wait-stderr','--timeout',String(timeout),'--','-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(customerWindowsGuestProgram,'utf16le').toString('base64')],input,timeout+5000,signal));}
  finally{input.fill(0);}
 }
 async enroll(signal:AbortSignal):Promise<Readonly<CustomerWindowsGuestLocalOwner>>{
  const v=await this.load();if(!v)throw new Error('Private Windows installation must finish first');
  const result=JSON.parse(await this.run(guestIdentityScript,{hardwareId:v.vmId},signal)) as {guestSid:string;guestHardwareId:string;localAppData:string;home:string};
  if(!result||Object.keys(result).sort().join(',')!=='guestHardwareId,guestSid,home,localAppData'||result.guestHardwareId!==v.vmId||!/^S-1-5-21-(\d+-){3}\d+$/.test(result.guestSid)||!path.win32.isAbsolute(result.localAppData)||!path.win32.isAbsolute(result.home))throw new Error('Actual Windows guest proof unavailable');
  const owner:CustomerWindowsGuestLocalOwner=v.enrollment??{kind:'customer-windows-local-guest-owner-v1',installationId:v.installationId,hostBinding:v.hostBinding,vmId:'aglit-'+v.vmId,guestSid:result.guestSid,guestHardwareId:result.guestHardwareId,enrollmentRevision:randomUUID()};
  if(owner.guestSid!==result.guestSid||owner.guestHardwareId!==result.guestHardwareId)throw new Error('Native guest enrollment changed');
  // Persist the exact proposed revision before writing it, so an interrupted
  // cleanup retries this enrollment rather than proposing/adopting a new one.
  v.enrollment=owner;await this.save(v);
  if(await this.run(guestOwnerWriter,owner,signal)!=='enrolled')throw new Error('Native Windows guest enrollment unavailable');
  if(await this.run(guestProvisioningCleanup,owner,signal)!=='retired')throw new Error('Private answer cleanup required');
  await this.deps.custody.retireAnswerMedia(signal);
  v.state='enrolled';v.enrollment=owner;await this.save(v);return Object.freeze({...owner});
 }
 async assertEnrolledVm(vmId:string):Promise<void>{
  const v=await this.load();if(!v||v.state!=='enrolled'||!v.enrollment||vmId!==v.vmId)throw new Error('Actual enrolled Windows VM required');
  const result=JSON.parse(await this.run(guestIdentityScript,{hardwareId:v.vmId}));
  if(result.guestSid!==v.enrollment.guestSid||result.guestHardwareId!==v.enrollment.guestHardwareId)throw new Error('Native enrolled Windows guest changed');
  if(await this.run(guestOwnerAssertion,v.enrollment)!=='enrolled')throw new Error('Existing private native guest enrollment required');
 }
 async signInConfigured():Promise<boolean>{const v=await this.load();return !!v?.signInMode&&!v.pendingPassword;}
 async configureSignIn(choose:(vmId:string,signal:AbortSignal)=>Promise<CustomerWindowsGuestSignInChoice>,signal:AbortSignal):Promise<void>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Enrolled native guest required');
  if(v.signInMode&&!v.pendingPassword){await this.assertEnrolledVm(v.vmId);return;}
  // Recover only this native owner's saved transition, never a guessed account.
  let newPasswordActive=false;
  if(v.pendingPassword){
   try{const identity=JSON.parse(await this.runRecord({...v,password:v.pendingPassword},guestIdentityScript,{hardwareId:v.vmId},signal));if(identity.guestSid!==v.enrollment.guestSid||identity.guestHardwareId!==v.vmId)throw Error();newPasswordActive=true;}catch{await this.assertEnrolledVm(v.vmId);}
  }else await this.assertEnrolledVm(v.vmId);
  let choice:CustomerWindowsGuestSignInChoice|undefined;
  try{
   if(!v.pendingPassword){choice=await choose(v.vmId,signal);if(signal.aborted)throw new Error('Guest sign-in cancelled');if(choice.mode==='password'){const value=choice.password.toString('utf8');if(!validGuestPassword(value)||!Buffer.from(value).equals(choice.password))throw new Error('Native guest password required');v.pendingPassword=value;await this.save(v);}}
   const mode=v.pendingPassword?'password':choice?.mode;
   if(mode!=='automatic'&&mode!=='password')throw new Error('Explicit native guest sign-in choice required');
   const record=newPasswordActive?{...v,password:v.pendingPassword!}:v;
   if(await this.runRecord(record,guestOwnerAssertion,v.enrollment,signal)!=='enrolled')throw new Error('Existing exact native guest ownership required');
   if(signal.aborted)throw new Error('Guest sign-in cancelled');
   const output=await this.runRecord(record,customerWindowsGuestSignIn,{owner:v.enrollment,user:v.user,mode,password:v.password,oldPassword:v.password,newPassword:v.pendingPassword,changePassword:mode==='password'&&!newPasswordActive},signal);
   if(output!=='configured')throw new Error('Guest sign-in choice unavailable');
   if(v.pendingPassword)v.password=v.pendingPassword;
   delete v.pendingPassword;v.signInMode=mode;await this.save(v);await this.assertEnrolledVm(v.vmId);
  }finally{if(choice?.mode==='password')choice.password.fill(0);}
 }
 async installSharedApplication(signal:AbortSignal):Promise<CustomerWindowsApplicationBootstrap>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Enrolled native Windows guest required');await this.assertEnrolledVm(v.vmId);
  const baseline=installedCustomerWindowsGuestBaseline();
  const files=baseline.files.map(row=>({name:row.path.replace(/\//g,'\\'),sha256:row.sha256})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const prepare=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.guestHardwareId -or $sid.Value -ne $r.guestSid){throw 'Native VM required'};$p=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\application';if(!(Test-Path -LiteralPath $p)){New-Item -ItemType Directory -Path $p|Out-Null;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};Set-Acl -LiteralPath $p -AclObject $acl};$st=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected){throw 'Existing application preserved'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing application preserved'}};[Console]::Write($p)`;
  const target=await this.run(prepare,v.enrollment,signal);
  if(!path.win32.isAbsolute(target)||!target.endsWith('\\Aglit Customer Guest\\application'))throw new Error('Private guest application path unavailable');
  const sourceCommit=baseline.sourceCommit,version=baseline.version;
  const plan=JSON.parse(await this.run(customerWindowsApplicationCopyPlan,{owner:v.enrollment,sourceCommit,version,files,manifestSha256:createHash('sha256').update(JSON.stringify(files)).digest('hex')},signal,120000));
  if(!plan||Object.keys(plan).sort().join(',')!=='fresh,missing'||typeof plan.fresh!=='boolean'||!Array.isArray(plan.missing)||plan.missing.length>files.length||plan.missing.some((name:unknown)=>typeof name!=='string'||!files.some(item=>item.name===name)))throw new Error('Exact native baseline resume proof unavailable');
  // A private qualification/customer build may carry the immutable guest archive.
  // No repository token or host account material is required inside the guest.
  const bundled=customerWindowsGuestArchivePath();
  let archivePath:string|undefined;
  let bundledStat:fs.Stats|undefined;
  try{bundledStat=await fs.promises.lstat(bundled);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  if(bundledStat){
   const stamp=(st:fs.Stats)=>[st.dev,st.ino,st.nlink,st.size,st.mtimeMs,st.ctimeMs].join(':');
   const original=stamp(bundledStat);
   if(!bundledStat.isFile()||bundledStat.isSymbolicLink()||bundledStat.nlink!==1||bundledStat.size!==baseline.bytes||(await fs.promises.realpath(bundled)).toLowerCase()!==bundled.toLowerCase())throw new Error('Pinned bundled Windows archive required');
   const hash=createHash('sha256');for await(const bytes of fs.createReadStream(bundled))hash.update(bytes);
   if(hash.digest('hex')!==baseline.sha256||stamp(await fs.promises.lstat(bundled))!==original)throw new Error('Bundled Windows archive changed');
   archivePath=path.win32.join(path.win32.dirname(target),'native-baseline-'+baseline.sha256+'.zip');
   if(signal.aborted)throw new Error('Native archive transfer cancelled');
   const existing=await this.run(String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId -or $sid -ne $r.owner.guestSid){throw 'Original guest archive required'};$expected=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Aglit Customer Guest\native-baseline-'+$r.sha256+'.zip');if($r.path -cne $expected){throw 'Original private archive path required'};if(!(Test-Path -LiteralPath $expected)){[Console]::Write('missing');exit};$st=Get-Item -LiteralPath $expected -Force;$acl=Get-Acl -LiteralPath $expected;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -ne $r.bytes -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Existing guest archive preserved'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Existing guest archive preserved'}};if((Get-FileHash -LiteralPath $expected -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.sha256){throw 'Existing guest archive preserved'};[Console]::Write('present')`,{owner:v.enrollment,path:archivePath,sha256:baseline.sha256,bytes:baseline.bytes},signal,120000);
   if(existing!=='present'&&existing!=='missing')throw new Error('Exact private archive state required');
   if(existing==='missing')await this.password(v,file=>this.deps.custody.guestControl(['copyto','--username',v.user,'--passwordfile',file,'--no-replace',bundled,archivePath],undefined,25*60*1000+5000,signal));
   // The guest independently verifies the exact descriptor digest after copy.
   if(stamp(await fs.promises.lstat(bundled))!==original)throw new Error('Bundled Windows archive changed during transfer');
  }
  if(await this.run(customerWindowsInstallNativeBaseline,{owner:v.enrollment,baseline,...(archivePath?{archivePath}:{})},signal,25*60*1000)!=='installed')throw new Error('Actual immutable Windows guest baseline unavailable');
  if(JSON.stringify(installedCustomerWindowsGuestBaseline())!==JSON.stringify(baseline))throw new Error('Installed Windows baseline pins changed');
  const receipt=parseCustomerWindowsApplicationBootstrap(JSON.parse(await this.run(customerWindowsSharedAppBootstrap,{owner:v.enrollment,sourceCommit,version,files,baseline},signal,8*60*1000)),sourceCommit,version);
  await this.assertEnrolledVm(v.vmId);return receipt;
 }
 async copyProviderAccounts(references:readonly CustomerWindowsAccountReference[],credential:(reference:CustomerWindowsAccountReference)=>Promise<Buffer>,signal:AbortSignal):Promise<{provider:string;accountId:string;state:'copied'}[]>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled'||references.length>4)throw new Error('Native guest account transfer unavailable');
  const result:{provider:string;accountId:string;state:'copied'}[]=[];
  for(const reference of references){
   if(signal.aborted||reference.vmId!==v.vmId||!uuid.test(reference.accountId)||!['codex','claude','grok','gemini'].includes(reference.provider))throw new Error('Selected enrolled guest account required');
   await this.assertEnrolledVm(v.vmId);const bytes=await credential(reference);
   try{if(bytes.length>65536)throw new Error('Provider account unavailable');const copied=JSON.parse(await this.run(customerWindowsProviderCopy,{owner:v.enrollment,provider:reference.provider,accountId:reference.accountId,credential:bytes.toString('base64')},signal));
    if(!copied||copied.provider!==reference.provider||copied.accountId!==reference.accountId||copied.state!=='copied')throw new Error('Actual provider copy unavailable');result.push(copied);
   }finally{bytes.fill(0);}
  }await this.assertEnrolledVm(v.vmId);return result;
 }
 async configureModelWorker(selection:{provider:'codex'|'grok'|'gemini'|'claude';accountId:string;model:string;browserAccountId?:string},signal:AbortSignal):Promise<void>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled'||!selection||Object.keys(selection).sort().join(',')!==(selection.browserAccountId?'accountId,browserAccountId,model,provider':'accountId,model,provider')||!['codex','grok','gemini','claude'].includes(selection.provider)||!uuid.test(selection.accountId)||(selection.browserAccountId&&!uuid.test(selection.browserAccountId))||! /^[A-Za-z0-9._:/-]{1,128}$/.test(selection.model))throw new Error('Closed native guest model selection required');
  await this.assertEnrolledVm(v.vmId);
  const script=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId -or $sid.Value -ne $r.owner.guestSid){throw 'Original guest required'};$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile';$receipt=Get-Content -LiteralPath (Join-Path $profile ('provider-account-copies\'+$r.selection.provider+'.json')) -Raw|ConvertFrom-Json;if($receipt.installationId -ne $r.owner.installationId -or $receipt.vmId -ne $r.owner.vmId -or $receipt.guestSid -ne $sid.Value -or $receipt.provider -ne $r.selection.provider -or $receipt.accountId -ne $r.selection.accountId){throw 'Actual selected guest account required'};$value=[pscustomobject]@{kind='customer-windows-model-selection-v1';installationId=$r.owner.installationId;vmId=$r.owner.vmId;guestSid=$sid.Value;enrollmentRevision=$r.owner.enrollmentRevision;provider=$r.selection.provider;accountId=$r.selection.accountId;model=$r.selection.model};$rBrowser=$r.selection.browserAccountId;if($rBrowser){$browserReceipt=Get-Content -LiteralPath (Join-Path $profile 'provider-account-copies\\codex.json') -Raw|ConvertFrom-Json;if($browserReceipt.installationId -ne $r.owner.installationId -or $browserReceipt.vmId -ne $r.owner.vmId -or $browserReceipt.guestSid -ne $sid.Value -or $browserReceipt.provider -ne 'codex' -or $browserReceipt.accountId -ne $rBrowser){throw 'Actual selected browser account required'};Add-Member -InputObject $value -NotePropertyName browserAccountId -NotePropertyValue $rBrowser};$file=Join-Path $profile 'windows-model-selection.json';$json=$value|ConvertTo-Json -Compress;if(Test-Path -LiteralPath $file){$st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file;if(($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $st.Length -gt 4096 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected -or (Get-Content -LiteralPath $file -Raw).Trim() -ne $json){throw 'Existing model selection preserved'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing model selection preserved'}}}else{New-Item -ItemType File -Path $file|Out-Null;$acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))};Set-Acl -LiteralPath $file -AclObject $acl;[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))};[Console]::Write('selected')`;
  if(await this.run(script,{owner:v.enrollment,selection},signal)!=='selected')throw new Error('Native model selection unavailable');await this.assertEnrolledVm(v.vmId);
 }
 async getConnection(){
  const v=await this.load();if(!v||!v.enrollment||v.state!=='enrolled')throw new Error('Actual enrolled Windows VM required');await this.assertEnrolledVm(v.vmId);
  const enrollment=Object.freeze({...v.enrollment});
  return Object.freeze({enrollment,
   verifyPublicRelease:async(data:{selector:CustomerPublicReleaseCheck;requestId:string;buildFingerprint?:string;observe?:true;agentId:string})=>{
    await this.assertEnrolledVm(v.vmId);const baseline=installedCustomerWindowsGuestBaseline();
    const node=baseline.files.find(file=>file.path==='resources/app.asar.unpacked/dist-electron/runtime/node.exe');
    if(!node)throw Error('Original admitted guest Node required');
    const program=String.raw`let input='';process.stdin.on('data',chunk=>{input+=chunk;if(Buffer.byteLength(input)>16384)process.exit(1)});process.stdin.on('end',async()=>{try{const data=JSON.parse(input);`+WINDOWS_RELEASE_GUEST_PROGRAM+String.raw`}catch{process.exitCode=1}});`;
    const output=await this.run(WINDOWS_RELEASE_GUEST_NATIVE,{owner:enrollment,nodeSha256:node.sha256,program:Buffer.from(program).toString('base64'),data:{...data,owner:enrollment}},undefined,440000);
    await this.assertEnrolledVm(v.vmId);return parseCustomerWindowsPublicReleaseToolsProof(JSON.parse(output));
   },
   readDownloadObservation:async(data:{provider:string;model:string;employeeName:string;systemPrompt:string;producerSourceCommit:string;since:number;viewer?:object})=>{
    await this.assertEnrolledVm(v.vmId);const baseline=installedCustomerWindowsGuestBaseline();
    const node=baseline.files.find(file=>file.path==='resources/app.asar.unpacked/dist-electron/runtime/node.exe');
    if(!node)throw Error('Original admitted guest Node required');
    const program=String.raw`const fs=require('fs'),path=require('path');const root=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest/profile');let raw='';process.stdin.on('data',b=>{raw+=b;if(Buffer.byteLength(raw)>131072)process.exit(1)});process.stdin.on('end',async()=>{try{const data=JSON.parse(raw);`+CUSTOMER_DOWNLOAD_GUEST_OBSERVATION+String.raw`}catch{process.exitCode=1}});`;
    const script=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if((Get-CimInstance Win32_ComputerSystem).Model -cne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid -cne $r.owner.guestSid){throw 'Original guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile'
function Private($file){$s=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file;if(($s.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private native record required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native record required'}}}
Private $parent;Private $profile
foreach($file in @('native-local-owner.json','windows-model-selection.json','ipc\sdk-ipc.json',('provider-account-copies\'+$r.provider+'.json'))){$p=Join-Path $profile $file;Private (Split-Path $p);Private $p}
$node=Join-Path $parent 'application\resources\app.asar.unpacked\dist-electron\runtime\node.exe';Private $node
if((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.nodeSha256){throw 'Admitted native guest runtime required'}
$start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$node;$start.Arguments='-e "eval(Buffer.from('''+$r.program+''',''base64'').toString())"';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
$child=New-Object Diagnostics.Process;$child.StartInfo=$start
try{if(!$child.Start()){throw 'Original native observation child required'};$child.StandardInput.Write(($r.data|ConvertTo-Json -Depth 16 -Compress));$child.StandardInput.Close();$read=$child.StandardOutput.ReadToEndAsync();$errors=$child.StandardError.ReadToEndAsync();if(!$child.WaitForExit(45000)){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Native observation closure unconfirmed'};throw 'Native observation timed out'};if($child.ExitCode -ne 0 -or !$read.Wait(2000)-or $read.Result.Length -gt 16384 -or !$errors.Wait(2000)-or $errors.Result.Length -gt 0){throw 'Native observation unavailable'};[Console]::Write($read.Result)}finally{if($child.HasExited){$child.Dispose()}else{throw 'Original native observation child closure unconfirmed'}}
`;
    const hostReadStartedAt=Date.now();
    const output=await this.run(script,{owner:enrollment,provider:data.provider,nodeSha256:node.sha256,program:Buffer.from(program).toString('base64'),data:{...data,owner:enrollment,baseline:{sourceCommit:baseline.sourceCommit,fingerprint:baseline.baselineFingerprint}}},undefined,60000);
    await this.assertEnrolledVm(v.vmId);return {...JSON.parse(output),hostReadStartedAt,hostReadCompletedAt:Date.now()};
   },
   openProductUi:async()=>{
    await this.assertEnrolledVm(v.vmId);
    const baseline=installedCustomerWindowsGuestBaseline();
    const node=baseline.files.find(file=>file.path==='resources/app.asar.unpacked/dist-electron/runtime/node.exe');
    if(!node)throw new Error('Admitted guest UI runtime unavailable');
    const lease=await this.password(v,file=>openCustomerWindowsGuestUiLease({custody:this.deps.custody,owner:enrollment,
     nodeSha256:node.sha256,user:v.user,passwordFile:file,
     // The authenticated native process is permanently bound to the original
     // scope and SDK audience. Per-request checks must not spawn guestcontrol
     // processes for assets/streams; teardown and expiry revoke this lease.
     assertLive:async()=>{this.deps.assertRuntime();},
    }));
    return openCustomerWindowsGuestUi(lease);
   },
   configureModelWorker:(selection:{provider:'codex'|'grok'|'gemini'|'claude';accountId:string;model:string;browserAccountId?:string},signal:AbortSignal)=>this.configureModelWorker(selection,signal),
   copyProviderAccounts:(references:readonly CustomerWindowsAccountReference[],credential:(reference:CustomerWindowsAccountReference)=>Promise<Buffer>,signal:AbortSignal)=>this.copyProviderAccounts(references,credential,signal),
   invokeLocalSdk:async(operation:'/customer-guest/configuration'|'/customer-guest/session-authority',body:object,signal?:AbortSignal)=>{
    if(!['/customer-guest/configuration','/customer-guest/session-authority'].includes(operation)||!body||Array.isArray(body))throw new Error('Fixed native SDK operation required');
    await this.assertEnrolledVm(v.vmId);const output=await this.run(localSdkScript,{owner:enrollment,path:operation,body},signal,15000);const result=JSON.parse(output);
    if(!result||typeof result!=='object'||Array.isArray(result)||result.local_installation_id!==enrollment.installationId)throw new Error('Native guest SDK ownership changed');
    await this.assertEnrolledVm(v.vmId);return result as Record<string,unknown>;
   },
  });
 }
 async readNativeReadiness(action:'start'|'status',signal:AbortSignal){
  if(!['start','status'].includes(action)||signal.aborted)throw new Error('Fixed native readiness action required');
  const connection=await this.getConnection();
  const response=await connection.invokeLocalSdk('/customer-guest/session-authority',{action},signal);
  if(signal.aborted)throw new Error('Native readiness cancelled');
  return readCustomerWindowsNativeReadiness(response,connection.enrollment.installationId);
 }
 /** Denial/retry metadata only; never a guest SDK, model or browser grant. */
 async activationCheckpoint():Promise<Readonly<ActivationCheckpoint>|undefined>{const v=await this.load();return v?.activation?Object.freeze({...v.activation}):v?.state==='enrolled'&&v.activationTracking!==1?Object.freeze({state:'error'}):undefined;}
 async recordActivation(state:ActivationCheckpoint['state'],agentId?:string){
  const checkpoint=parseCustomerWindowsActivation({state,...(agentId!==undefined?{agentId}:{})});
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Actual enrolled activation required');
  await this.assertEnrolledVm(v.vmId);
  v.activationTracking=1;v.activation=checkpoint;await this.save(v);
 }
 async markDescriptionPending(){
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Original enrolled guest required');
  const actual=await this.deps.custody.inspect();
  if(actual.vmId!==v.vmId||actual.runtime!=='stopped')throw new Error('Shut down the original mini computer first');
  // A denial-only pending state can be written while the guest is off. No live
  // guest/session grant or configured-agent claim is created by this operation.
  v.activationTracking=1;v.activation={state:'error'};await this.save(v);
 }
 async state():Promise<'unprepared'|'installing-windows'|'enrolled'>{const v=await this.load();return !v?'unprepared':v.state==='enrolled'?'enrolled':'installing-windows';}
}
