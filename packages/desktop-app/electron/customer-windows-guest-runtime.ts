import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import type {CustomerWindowsGuestLocalOwner} from '../api/src/services/user/customer-windows-guest-local-owner';
import {CustomerWindowsGuestCustody} from './customer-windows-guest-custody';

export interface CustomerWindowsProtectedStorage {
  isEncryptionAvailable():boolean;encryptString(value:string):Buffer;decryptString(value:Buffer):string;
}
type SecretRecord={kind:'customer-windows-provisioning-v1';sid:string;hostBinding:string;installationId:string;vmId:string;
  user:'aglit';password:string;state:'prepared'|'enrolled';enrollment?:CustomerWindowsGuestLocalOwner};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const guestIdentityScript=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$computer=Get-CimInstance Win32_ComputerSystem
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($computer.Model -ne 'VirtualBox' -or $hardware -ne $r.hardwareId -or $sid -notmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'Original native Windows VM required'}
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
 }else{New-Item -ItemType Directory -Path $p|Out-Null;PrivateAcl $p $true}
}
$file=Join-Path $profile 'native-local-owner.json'
$json=$r|ConvertTo-Json -Compress
if(Test-Path -LiteralPath $file){
 $item=Get-Item -LiteralPath $file -Force
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.Length -gt 4096 -or (Get-Content -LiteralPath $file -Raw).Trim() -ne $json){throw 'Existing enrollment preserved'}
}else{New-Item -ItemType File -Path $file|Out-Null;PrivateAcl $file $false;[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))}
[Console]::Write('enrolled')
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
   if(!v||v.kind!=='customer-windows-provisioning-v1'||v.sid!==owner.sid||v.hostBinding!==owner.hostBinding||v.installationId!==owner.installationId||v.vmId!==owner.vmId||v.user!=='aglit'||typeof v.password!=='string'||!/^[-_A-Za-z0-9]{43}A1!$/.test(v.password)||!['prepared','enrolled'].includes(v.state))throw new Error('Original protected guest provisioning required');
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
  const owner=await this.deps.custody.ownerRecord();const v:SecretRecord={kind:'customer-windows-provisioning-v1',sid:owner.sid,hostBinding:owner.hostBinding,installationId:owner.installationId,vmId:owner.vmId,user:'aglit',password:randomBytes(32).toString('base64url')+'A1!',state:'prepared'};
  await this.save(v);await this.password(v,file=>this.deps.custody.prepareUnattended(file,signal));
 }
 private async run(source:string,data:object,signal?:AbortSignal,timeout=30000):Promise<string>{
  const v=await this.load();if(!v)throw new Error('Private guest provisioning unavailable');
  const input=Buffer.from(JSON.stringify(data));if(input.length>4*1024**2){input.fill(0);throw new Error('Guest input too large');}
  try{return await this.password(v,file=>this.deps.custody.guestControl(['run','--exe','C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe','--username',v.user,'--passwordfile',file,'--profile','--wait-stdout','--wait-stderr','--timeout',String(timeout),'--','-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],input,timeout+5000,signal));}
  finally{input.fill(0);}
 }
 async enroll(signal:AbortSignal):Promise<Readonly<CustomerWindowsGuestLocalOwner>>{
  const v=await this.load();if(!v)throw new Error('Private Windows installation must finish first');
  const result=JSON.parse(await this.run(guestIdentityScript,{hardwareId:v.vmId},signal)) as {guestSid:string;guestHardwareId:string;localAppData:string;home:string};
  if(!result||Object.keys(result).sort().join(',')!=='guestHardwareId,guestSid,home,localAppData'||result.guestHardwareId!==v.vmId||!/^S-1-5-21-(\d+-){3}\d+$/.test(result.guestSid)||!path.win32.isAbsolute(result.localAppData)||!path.win32.isAbsolute(result.home))throw new Error('Actual Windows guest proof unavailable');
  const owner:CustomerWindowsGuestLocalOwner=v.enrollment??{kind:'customer-windows-local-guest-owner-v1',installationId:v.installationId,hostBinding:v.hostBinding,vmId:'aglit-'+v.vmId,guestSid:result.guestSid,guestHardwareId:result.guestHardwareId,enrollmentRevision:randomUUID()};
  if(owner.guestSid!==result.guestSid||owner.guestHardwareId!==result.guestHardwareId)throw new Error('Native guest enrollment changed');
  if(await this.run(guestOwnerWriter,owner,signal)!=='enrolled')throw new Error('Native Windows guest enrollment unavailable');
  v.state='enrolled';v.enrollment=owner;await this.save(v);return Object.freeze({...owner});
 }
 async assertEnrolledVm(vmId:string):Promise<void>{
  const v=await this.load();if(!v||v.state!=='enrolled'||!v.enrollment||vmId!==v.vmId)throw new Error('Actual enrolled Windows VM required');
  const result=JSON.parse(await this.run(guestIdentityScript,{hardwareId:v.vmId}));
  if(result.guestSid!==v.enrollment.guestSid||result.guestHardwareId!==v.enrollment.guestHardwareId)throw new Error('Native enrolled Windows guest changed');
 }
 async getConnection(){
  const v=await this.load();if(!v||!v.enrollment||v.state!=='enrolled')throw new Error('Actual enrolled Windows VM required');await this.assertEnrolledVm(v.vmId);
  const enrollment=Object.freeze({...v.enrollment});
  return Object.freeze({enrollment,
   invokeLocalSdk:async(operation:'/customer-guest/configuration'|'/customer-guest/session-authority',body:object,signal?:AbortSignal)=>{
    if(!['/customer-guest/configuration','/customer-guest/session-authority'].includes(operation)||!body||Array.isArray(body))throw new Error('Fixed native SDK operation required');
    await this.assertEnrolledVm(v.vmId);const output=await this.run(localSdkScript,{owner:enrollment,path:operation,body},signal,15000);const result=JSON.parse(output);
    if(!result||typeof result!=='object'||Array.isArray(result)||result.local_installation_id!==enrollment.installationId)throw new Error('Native guest SDK ownership changed');
    await this.assertEnrolledVm(v.vmId);return result as Record<string,unknown>;
   },
  });
 }
 async state():Promise<'unprepared'|'installing-windows'|'enrolled'>{const v=await this.load();return !v?'unprepared':v.state==='enrolled'?'enrolled':'installing-windows';}
}
