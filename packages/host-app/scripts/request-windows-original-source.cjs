'use strict';
// Native selector for an already-running original LOCAL-TEST Store Host. This
// never runs Host source/an EXE, registers a package, changes Developer Mode,
// opens a profile in another process. Runtime reload delegates only signed JS
// archives to the existing original Host and guest supervisor.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const identity=require('../../desktop-app/windows-store-identity.json');
const localTestIdentity=require('../../desktop-app/scripts/windows-store-options.cjs').options(identity,'local-test');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const local=v=>typeof v==='string'&&v.length>=4&&v.length<=1024&&/^[A-Za-z]:\\/.test(v)&&
 !/[\x00-\x1f\x7f<>"|?*/]/.test(v)&&!v.slice(2).includes(':')&&v.slice(3).split('\\').every(p=>p&&p!=='.'&&p!=='..'&&!/[. ]$/.test(p)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p));
const native=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;using System.Security.Principal;
public static class OriginalSourceSender {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern uint GetDriveType(string root);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern int GetPackageFullName(IntPtr h,ref uint length,StringBuilder name);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr p,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetTokenInformation(IntPtr token,int kind,IntPtr value,int length,out int returned);
 public static bool Original(uint pid,string package,string sid){
  IntPtr p=OpenProcess(0x1000,false,pid);if(p==IntPtr.Zero)return false;
  try{uint n=0;if(GetPackageFullName(p,ref n,null)!=122||n>512)return false;var text=new StringBuilder((int)n);if(GetPackageFullName(p,ref n,text)!=0||text.ToString()!=package)return false;
   IntPtr token;if(!OpenProcessToken(p,8,out token))return false;
   try{IntPtr value=Marshal.AllocHGlobal(4096);try{int size;if(!GetTokenInformation(token,20,value,4,out size)||size!=4||Marshal.ReadInt32(value)!=0)return false;
    if(!GetTokenInformation(token,1,value,4096,out size))return false;return new SecurityIdentifier(Marshal.ReadIntPtr(value)).Value==sid;
   }finally{Marshal.FreeHGlobal(value);}}finally{CloseHandle(token);}
  }finally{CloseHandle(p);}
 }
 [ComImport,Guid("2e941141-7f97-4756-ba1d-9decde894a3d"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IActivation {
  [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)]string id,[MarshalAs(UnmanagedType.LPWStr)]string args,uint options,out uint pid);
  [PreserveSig] int ActivateForFile(IntPtr a,IntPtr b,IntPtr c,out uint pid);
  [PreserveSig] int ActivateForProtocol(IntPtr a,IntPtr b,out uint pid);
 }
 public static void Activate(string id,string selector){var obj=Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c")));try{uint pid;int code=((IActivation)obj).ActivateApplication(id,selector,0,out pid);if(code<0)Marshal.ThrowExceptionForHR(code);}finally{Marshal.FinalReleaseComObject(obj);}}
}
'@
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$name=$r.identityName+'.Development'
$packages=@(Get-AppxPackage -Name $name|Where-Object {$_.Name -ceq $name -and $_.Publisher -ceq $r.publisher -and $_.Architecture -eq 'X64'})
if($r.request.action -ceq 'inspect' -and $packages.Count -eq 0){[Console]::Write('{"kind":"aglit-windows-original-host-discovery-v1","host":null,"vms":[]}');exit}
if($packages.Count -ne 1){throw 'One installed original local-test Store package required'}
$package=$packages[0]
$expected=[IO.Path]::Combine($package.InstallLocation,'app','Aglit AI.exe')
$hosts=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {
 $_.ExecutablePath -and $_.ExecutablePath.Equals($expected,[StringComparison]::OrdinalIgnoreCase) -and
 $_.CommandLine -and $_.CommandLine -notmatch '(?:^|\s)--type(?:=|\s)' -and
 [OriginalSourceSender]::Original([uint32]$_.ProcessId,$package.PackageFullName,$sid.Value)
})
if($r.request.action -ceq 'inspect' -and $hosts.Count -eq 0){[Console]::Write('{"kind":"aglit-windows-original-host-discovery-v1","host":null,"vms":[]}');exit}
if($hosts.Count -ne 1){throw 'One running unelevated original local-test Store Host required'}
$hostProcess=$hosts[0]
if($r.request.action -ceq 'inspect'){
 $engine=[IO.Path]::Combine($package.InstallLocation,'app','resources','windows-openvmm','openvmm.exe')
 $vms=@(Get-CimInstance Win32_Process -Filter "Name='openvmm.exe'"|Where-Object {$_.ParentProcessId -eq $hostProcess.ProcessId -and $_.ExecutablePath -and $_.ExecutablePath.Equals($engine,[StringComparison]::OrdinalIgnoreCase)}|ForEach-Object {[pscustomobject]@{pid=[uint32]$_.ProcessId;createdAt=$_.CreationDate.ToUniversalTime().ToString('o')}})
 [pscustomobject]@{kind='aglit-windows-original-host-discovery-v1';host=[pscustomobject]@{pid=[uint32]$hostProcess.ProcessId;createdAt=$hostProcess.CreationDate.ToUniversalTime().ToString('o')};vms=$vms}|ConvertTo-Json -Depth 4 -Compress;exit
}
$request=$r.request;$request|Add-Member -NotePropertyName host -NotePropertyValue ([pscustomobject]@{pid=[uint32]$hostProcess.ProcessId;createdAt=$hostProcess.CreationDate.ToUniversalTime().ToString('o')})
$profile=[IO.Path]::Combine([Environment]::GetFolderPath('UserProfile'),'.aglit-ai','customer-host-store-development')
function Private([string]$p,[bool]$create){
 if($p -cnotmatch '^[A-Za-z]:\\' -or $p.Substring(2).Contains(':') -or [OriginalSourceSender]::GetDriveType($p.Substring(0,3)) -ne 3){throw 'Fixed local profile required'}
 $current=$p.Substring(0,3);foreach($part in $p.Substring(3).Split('\')){
  if(!$part -or $part -in @('.','..') -or $part -match '[. ]$'){throw 'Canonical private path required'}
  $current=[IO.Path]::Combine($current,$part)
  if(Test-Path -LiteralPath $current){$item=Get-Item -LiteralPath $current -Force;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Private non-reparse directory required'}}
  elseif($current -cne $p -or !$create){throw 'Existing original profile required'}
 }
 if(!(Test-Path -LiteralPath $p)){
  $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
  [void][IO.Directory]::CreateDirectory($p,$acl)
 }
 $acl=Get-Acl -LiteralPath $p
 if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original private directory owner required'}
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]));if(!$rules.Count){throw 'Private DACL required'}
 foreach($rule in $rules){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private directory DACL required'}}
}
Private $profile $false
$directory=$profile
foreach($segment in @('source-development-v1','requests')){$directory=[IO.Path]::Combine($directory,$segment);Private $directory $true}
$directory=[IO.Path]::Combine($directory,$request.requestId)
if(Test-Path -LiteralPath $directory){throw 'New private request leaf required'}
Private $directory $true
$file=[IO.Path]::Combine($directory,'request.json')
$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
$bytes=[Text.UTF8Encoding]::new($false).GetBytes(($request|ConvertTo-Json -Compress -Depth 4))
if($bytes.Length -gt 3072){throw 'Bounded source request required'}
$stream=[IO.FileStream]::new($file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
# Recheck the exact occurrence immediately before activation. The receiver also
# binds PID/birth, and main must refuse this selector in a replacement process.
$again=Get-CimInstance Win32_Process -Filter ('ProcessId='+$hostProcess.ProcessId)
if(!$again -or $again.CreationDate -ne $hostProcess.CreationDate -or ![OriginalSourceSender]::Original([uint32]$again.ProcessId,$package.PackageFullName,$sid.Value)){throw 'Original Host exited before source request'}
[OriginalSourceSender]::Activate(($package.PackageFamilyName+'!Aglit'),('--aglit-original-source-request='+$request.requestId))
[pscustomobject]@{requestId=$request.requestId;response=[IO.Path]::Combine($directory,'response.json')}|ConvertTo-Json -Compress
`;
async function main(){
 if(process.platform!=='win32')throw Error('Windows native source request required');
 const args=process.argv.slice(2),requestId=crypto.randomUUID();let request;
 if(args.length===1&&args[0]==='inspect')request={action:'inspect'};
 else if(args.length===3&&args[0]==='start'&&local(args[1])&&/^[a-f0-9]{40}$/.test(args[2]))
  request={kind:'aglit-windows-original-source-request-v1',action:'start',requestId,sourceRoot:args[1],sourceCommit:args[2]};
 else if(args.length===2&&args[0]==='stop'&&uuid(args[1]))request={kind:'aglit-windows-original-source-request-v1',action:'stop',requestId,leaseId:args[1]};
 else if(args.length===4&&args[0]==='reload-runtime'&&local(args[1])&&/^[a-f0-9]{64}$/.test(args[2])&&/^[a-f0-9]{40}$/.test(args[3]))
  request={kind:'aglit-windows-original-source-request-v1',action:'reload-runtime',requestId,archivePath:args[1],archiveSha256:args[2],sourceCommit:args[3]};
 else throw Error('Usage: inspect | start <source-root> <HEAD> | stop <lease-UUID> | reload-runtime <archive> <sha256> <source-commit>');
 const systemRoot=process.env.SystemRoot;if(!local(systemRoot))throw Error('Native Windows system directory required');
 const env={SystemRoot:systemRoot,windir:systemRoot,PATH:path.win32.join(systemRoot,'System32'),ComSpec:path.win32.join(systemRoot,'System32','cmd.exe')};
 const selected=await new Promise((resolve,reject)=>{
  const child=spawn(path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
   ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',native],{windowsHide:true,env,stdio:['pipe','pipe','pipe']});
  let output='',bytes=0,failed=false;const timer=setTimeout(()=>{failed=true;child.kill();},25000);
  child.stdout.on('data',b=>{bytes+=b.length;if(bytes>4096){failed=true;child.kill();}else output+=b.toString();});child.stderr.resume();
  child.once('error',()=>{clearTimeout(timer);reject(Error('Native original source request unavailable'));});
  child.once('close',code=>{clearTimeout(timer);if(code||failed)reject(Error('Native original source request rejected'));else try{resolve(JSON.parse(output));}catch{reject(Error('Closed native source request response required'));}});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({identityName:identity.identityName,publisher:localTestIdentity.publisher,request}));
 });
 if(request.action==='inspect'){
  const occurrence=value=>value&&Object.keys(value).sort().join(',')==='createdAt,pid'&&Number.isSafeInteger(value.pid)&&value.pid>0&&typeof value.createdAt==='string'&&Number.isFinite(Date.parse(value.createdAt));
  if(!selected||Object.keys(selected).sort().join(',')!=='host,kind,vms'||selected.kind!=='aglit-windows-original-host-discovery-v1'||selected.host!==null&&!occurrence(selected.host)||!Array.isArray(selected.vms)||selected.vms.length>16||selected.vms.some(value=>!occurrence(value))||selected.host===null&&selected.vms.length)throw Error('Closed native Host discovery required');
  process.stdout.write(JSON.stringify(selected)+'\n');return;
 }
 if(!selected||Object.keys(selected).sort().join(',')!=='requestId,response'||selected.requestId!==requestId||!local(selected.response)||path.win32.basename(selected.response)!=='response.json'||path.win32.basename(path.win32.dirname(selected.response))!==requestId)
  throw Error('Fixed private source response path required');
 process.stderr.write('Original Windows development request '+requestId+' ('+request.action+')\n');
 const deadline=Date.now()+(request.action==='reload-runtime'?14*60000:90000);
 while(Date.now()<deadline){
  try{
   const stat=fs.lstatSync(selected.response);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>2048)throw Error('Private closed source response required');
   const response=JSON.parse(fs.readFileSync(selected.response,'utf8'));
   const keys=Object.keys(response).sort().join(',');
   if(response.kind!=='aglit-windows-original-source-response-v1'||response.requestId!==requestId||response.backendReload!==(response.status==='runtime-ready'?'signed-runtime':'unavailable')||
    !(response.status==='runtime-ready'&&response.backendReload==='signed-runtime'&&keys==='backendReload,generationId,incomingArchiveRetained,kind,requestId,sourceCommit,status,supervisorPid'&&/^[A-Za-z0-9._-]{1,128}$/.test(response.generationId)&&response.sourceCommit===request.sourceCommit&&Number.isSafeInteger(response.supervisorPid)&&response.supervisorPid>0&&typeof response.incomingArchiveRetained==='boolean'||
     response.status==='runtime-reload-unavailable'&&response.backendReload==='unavailable'&&keys==='backendReload,kind,requestId,status'||
     response.status==='rejected'&&keys==='backendReload,kind,requestId,status'||response.status==='stopped'&&keys==='backendReload,kind,leaseId,requestId,status'&&uuid(response.leaseId)||
     response.status==='renderer-source-ready'&&keys==='backendReload,expiresAt,kind,leaseId,requestId,sourceSha256,status'&&uuid(response.leaseId)&&/^[a-f0-9]{64}$/.test(response.sourceSha256)&&Number.isSafeInteger(response.expiresAt)))
    throw Error('Closed original source response required');
   process.stdout.write(JSON.stringify(response)+'\n');if(response.status==='rejected'||response.status==='runtime-reload-unavailable')process.exitCode=1;return;
  }catch(error){if(error.code!=='ENOENT')throw error;}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 // Queued is not acceptance. Preserve the private request/receipt for diagnosis.
 process.stdout.write(JSON.stringify({kind:'aglit-windows-original-source-pending-v1',requestId,status:'response-pending',backendReload:'unavailable'})+'\n');process.exitCode=2;
}
main().catch(error=>{
 process.stderr.write('Original source request unavailable. Usage: inspect | start <canonical-drive-source-root> <40-hex-HEAD> | stop <lease-UUID> | reload-runtime <archive> <sha256> <source-commit>\n');process.exitCode=1;
});
