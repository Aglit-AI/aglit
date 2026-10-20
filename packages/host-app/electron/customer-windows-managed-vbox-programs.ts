/** Fixed private guest programs. No executable, profile or command is accepted
 * from a renderer or a public restore selector. */
const admission=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$e=$r.binding
if((@($e.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'currentSha256,deviceId,devicePublicKey,enrollmentRevision,guestHardwareId,guestSid,hostBinding,imageSha256,installationId,kind,originalHostDns,originalVmId,originalVmName,provisioningSha256,publicKeyFingerprint,registrySha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,vmId,vmName' -or $e.kind -cne 'aglit-managed-windows-vbox-enrollment-v1'){throw 'Closed native managed binding required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if((Get-CimInstance Win32_ComputerSystem).Model -cne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $e.guestHardwareId -or $sid.Value -cne $e.guestSid){throw 'Current native managed VBox required'}
function PrivateItem([string]$p,[bool]$directory){
 $s=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p
 if($s.PSIsContainer -ne $directory -or ($s.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or !$a.AreAccessRulesProtected){throw 'Private current guest resource required'}
 foreach($ace in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -ne 'Allow' -or $ace.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private current guest resource required'}}
 for($at=Split-Path -Parent $p;$at;$at=Split-Path -Parent $at){$parent=Get-Item -LiteralPath $at -Force;if(!$parent.PSIsContainer -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical guest ancestry required'}}
 return $s
}
function Directory([string]$p){
 if(!(Test-Path -LiteralPath $p)){
  $a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
  [void]([IO.DirectoryInfo]::new($p).Create($a))
 }
 [void](PrivateItem $p $true)
}
$nativeParent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$nativeProfile=Join-Path $nativeParent 'profile'
[void](PrivateItem $nativeParent $true);[void](PrivateItem $nativeProfile $true)
$ownerPath=Join-Path $nativeProfile 'native-local-owner.json';$ownerItem=PrivateItem $ownerPath $false
if($ownerItem.Length -lt 1 -or $ownerItem.Length -gt 4096){throw 'Bounded native owner required'}
$owner=Get-Content -LiteralPath $ownerPath -Raw|ConvertFrom-Json
if((@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId' -or $owner.kind -cne 'customer-windows-local-guest-owner-v1' -or $owner.vmId -cne $e.vmName){throw 'Current native owner required'}
foreach($name in @('installationId','hostBinding','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$name -cne $e.$name){throw 'Current native owner changed'}}
if($e.restoreOperationId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Original restore operation required'}
$stageParent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Managed Restore';Directory $stageParent
$stage=Join-Path $stageParent $e.restoreOperationId;Directory $stage
`;

export const prepareManagedWindowsVBoxPayload=admission+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'archive,binding,signer' -or $r.archive.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.archive.bytes -lt 1 -or $r.archive.bytes -gt 1TB -or $r.signer.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.signer.bytes -lt 1 -or $r.signer.bytes -gt 4MB){throw 'Closed managed payload staging required'}
$result=@{}
foreach($row in @(@{name='payload.zip';pin=$r.archive},@{name='aglit-codex-signed-proxy.js';pin=$r.signer})){
 $file=Join-Path $stage $row.name
 if(Test-Path -LiteralPath $file){$s=PrivateItem $file $false;if($s.Length -ne $row.pin.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $row.pin.sha256){throw 'Existing guest payload preserved'};$result[$row.name]='present'}else{$result[$row.name]='missing'}
}
[pscustomobject]@{directory=$stage;payload=$result['payload.zip'];signer=$result['aglit-codex-signed-proxy.js']}|ConvertTo-Json -Compress
`;

const restored=admission+String.raw`
$profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI';[void](PrivateItem $profile $true)
if(Test-Path -LiteralPath (Join-Path $profile '.aglit-employee-restore-pending.json')){throw 'Original employee restore remains pending'}
$completed=Join-Path $stage 'completed.json';$completedItem=PrivateItem $completed $false
if($completedItem.Length -lt 1 -or $completedItem.Length -gt 16384){throw 'Actual restore completion required'}
$proof=Get-Content -LiteralPath $completed -Raw|ConvertFrom-Json
if((@($proof.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'archiveSha256,bytes,completed,deviceId,files,identityFingerprint,inventorySha256,kind,operationId,rootAgentObserved,version,vmId' -or $proof.kind -cne 'aglit-managed-windows-employee-restore-result-v1' -or $proof.version -ne 1 -or $proof.completed -cne $true -or $proof.rootAgentObserved -cne $true -or $proof.operationId -cne $e.restoreOperationId -or $proof.deviceId -cne $e.deviceId -or $proof.vmId -cne $e.vmId -or $proof.identityFingerprint -cne $e.publicKeyFingerprint){throw 'Actual original employee restore completion required'}
`;
export const assertManagedWindowsVBoxRestored=restored+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'binding'){throw 'Closed original restore assertion required'}
[Console]::Write('restored')
`;

export const bootstrapManagedWindowsVBoxApplication=restored+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'baseline,binding,signer' -or $r.signer.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.signer.bytes -lt 1 -or $r.signer.bytes -gt 4MB){throw 'Closed managed bootstrap required'}
$key=Join-Path $profile 'app-rsa-key.pem';[void](PrivateItem $key $false)
$application=Join-Path $nativeParent 'application';[void](PrivateItem $application $true)
$baseline=$r.baseline
if($baseline.launcher -cne 'Aglit AI.exe' -or $baseline.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $baseline.baselineFingerprint -cnotmatch '^[a-f0-9]{64}$'){throw 'Actual admitted native baseline required'}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Security.AccessControl;using System.Security.Cryptography;using Microsoft.Win32.SafeHandles;
public sealed class AglitManagedBootstrapBaseline:IDisposable {
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,EntryPoint="CreateFileW",SetLastError=true)]static extern SafeFileHandle Open(string p,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,EntryPoint="GetFinalPathNameByHandleW",SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder b,uint n,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityInfo(SafeFileHandle h,uint type,uint flags,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityDescriptorLength(IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
 sealed class Held{public string Path,Security;public SafeFileHandle Handle;public FileStream Stream;public Info Before;public bool Directory,Private;}
 readonly string root,sid;readonly List<Held> held=new List<Held>();readonly Dictionary<string,Held> names=new Dictionary<string,Held>(StringComparer.OrdinalIgnoreCase);bool closed;
 static void Need(bool v){if(!v)throw new IOException("Held private managed baseline required");}
 static long Length(Info i){return ((long)i.HighSize<<32)|i.LowSize;}
 static bool Time(System.Runtime.InteropServices.ComTypes.FILETIME a,System.Runtime.InteropServices.ComTypes.FILETIME b){return a.dwHighDateTime==b.dwHighDateTime&&a.dwLowDateTime==b.dwLowDateTime;}
 static Info Inspect(SafeFileHandle h,string p,bool directory){Info i=default(Info);Need(!h.IsInvalid&&GetFileInformationByHandle(h,out i)&&(i.Attributes&0x400)==0&&((i.Attributes&0x10)!=0)==directory&&(directory||i.Links==1));var name=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,name,(uint)name.Capacity,0);Need(n>4&&n<name.Capacity&&name.ToString().StartsWith(@"\\?\")&&String.Equals(name.ToString().Substring(4),p,StringComparison.OrdinalIgnoreCase));return i;}
 static byte[] Security(SafeFileHandle h){IntPtr o,g,d,s,p;Need(GetSecurityInfo(h,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);Need(n>=20&&n<=65536);var raw=new byte[n];Marshal.Copy(p,raw,0,(int)n);return raw;}finally{LocalFree(p);}}
 static string Hash(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
 void Access(byte[] raw,bool protectedRoot){var a=new RawSecurityDescriptor(raw,0);Need(a.Owner!=null&&a.Owner.Value==sid&&a.DiscretionaryAcl!=null&&(!protectedRoot||(a.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0));foreach(GenericAce value in a.DiscretionaryAcl){var rule=value as CommonAce;Need(rule!=null&&rule.AceQualifier==AceQualifier.AccessAllowed&&!rule.IsCallback&&rule.OpaqueLength==0&&(rule.SecurityIdentifier.Value==sid||rule.SecurityIdentifier.Value=="S-1-5-18"));}}
 Held Keep(string p,bool directory,bool privatePath){Need(!closed&&Path.GetFullPath(p)==p&&p.IndexOf(':',2)<0);var h=Open(p,directory?0x20080u:0x80020080u,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);try{Info i=Inspect(h,p,directory);byte[] security=Security(h);if(privatePath)Access(security,String.Equals(p,root,StringComparison.OrdinalIgnoreCase));var v=new Held{Path=p,Handle=h,Before=i,Security=Hash(security),Directory=directory,Private=privatePath};if(!directory)v.Stream=new FileStream(h,FileAccess.Read,65536,false);held.Add(v);names.Add(p,v);return v;}catch{h.Dispose();throw;}}
 void Check(Held v){Info i=Inspect(v.Handle,v.Path,v.Directory);Need(i.Volume==v.Before.Volume&&i.HighIndex==v.Before.HighIndex&&i.LowIndex==v.Before.LowIndex&&Time(i.Created,v.Before.Created));if(!v.Directory)Need(i.Attributes==v.Before.Attributes&&i.Links==v.Before.Links&&Length(i)==Length(v.Before)&&Time(i.Written,v.Before.Written));byte[] security=Security(v.Handle);Need(Hash(security)==v.Security);if(v.Private)Access(security,String.Equals(v.Path,root,StringComparison.OrdinalIgnoreCase));}
 void Directory(string p){if(names.ContainsKey(p)){Check(names[p]);return;}Need(p.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase));Directory(Path.GetDirectoryName(p));Keep(p,true,true);}
 public AglitManagedBootstrapBaseline(string application,string runtimeSid){root=application;sid=runtimeSid;try{Need(Path.GetFullPath(root)==root);var parents=new List<string>();for(string at=root;!String.IsNullOrEmpty(at);at=Path.GetDirectoryName(at))parents.Add(at);parents.Reverse();foreach(string at in parents)Keep(at,true,String.Equals(at,root,StringComparison.OrdinalIgnoreCase));Current();}catch{Dispose();throw;}}
 public void Pin(string p,long bytes,string sha256){Need(!closed&&bytes>=0&&System.Text.RegularExpressions.Regex.IsMatch(sha256,@"^[a-f0-9]{64}$")&&p.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)&&!names.ContainsKey(p));Check(names[root]);Directory(Path.GetDirectoryName(p));var v=Keep(p,false,true);Need(v.Stream.Length==bytes);using(var hash=SHA256.Create())Need(BitConverter.ToString(hash.ComputeHash(v.Stream)).Replace("-","").ToLowerInvariant()==sha256);Check(v);Check(names[root]);}
 public void Current(){Need(!closed);foreach(var v in held)Check(v);}
 public void Dispose(){if(closed)return;closed=true;for(int i=held.Count-1;i>=0;i--){if(held[i].Stream!=null)held[i].Stream.Dispose();else held[i].Handle.Dispose();}held.Clear();names.Clear();}
}
'@
$baselineLease=$null
try{
 # The canonical extractor protects application root; its descendants inherit
 # the private SID/SYSTEM ACL. Keep that root, paths and verified files held.
 $baselineLease=[AglitManagedBootstrapBaseline]::new($application,$sid.Value)
foreach($row in $baseline.files){
 $file=Join-Path $application ($row.path.Replace('/','\'));$baselineLease.Pin($file,[long]$row.bytes,[string]$row.sha256)
}
$baselineLease.Current()
$exe=Join-Path $application 'Aglit AI.exe';$node=Join-Path $application 'resources\app.asar.unpacked\dist-electron\runtime\node.exe'
$signer=Join-Path $stage 'aglit-codex-signed-proxy.js';$s=PrivateItem $signer $false
if($s.Length -ne $r.signer.bytes -or (Get-FileHash -LiteralPath $signer -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.signer.sha256){throw 'Reviewed managed signer required'}
function WriteExact([string]$file,[string]$text){
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes($text)
 if(Test-Path -LiteralPath $file){$s=PrivateItem $file $false;if($s.Length -ne $bytes.Length -or [IO.File]::ReadAllText($file) -cne $text){throw 'Existing managed launcher preserved'};return}
 $a=[Security.AccessControl.FileSecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
 $stream=[IO.FileStream]::new($file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$a)
 try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
$signerLauncher=Join-Path $stage 'start-managed-signer.cmd'
$common=@('@echo off','set "AGLIT_LOCAL_GUEST="','set "AGLIT_USER_DATA_PATH='+$profile+'"','set "AGLIT_ELECTRON_USER_DATA_PATH='+$profile+'"','set "AGLIT_MANAGED_DEVICE=1"','set "AGLIT_REMOTE_ACCESS_DEVICE_ID='+$e.deviceId+'"','set "AGLIT_MANAGED_DEVICE_ID='+$e.deviceId+'"','set "AGLIT_MANAGED_DEVICE_PRIVATE_KEY_PATH='+$key+'"','set "AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE=managed-device"','set "AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID='+$e.deviceId+'"','set "AGLIT_CODEX_SIGNED_PROXY_ENV_FILE="','set "AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY="','set "MODEL_WORKER_BASE_URL=https://console.aglit.ai"','set "AGLIT_LOCAL_MODEL_PROXY_BASE_URL=http://127.0.0.1:49281"','set "AGLIT_CODEX_SIGNED_PROXY_BIN='+$signer+'"','set "AGLIT_PROXY_DUMMY_TOKEN=local-signed-proxy"')
WriteExact $signerLauncher (($common+@('"'+$node+'" "'+$signer+'"')) -join [Environment]::NewLine)
$launcher=Join-Path $stage 'start-managed-employee.cmd'
WriteExact $launcher (($common+@('set "NODE_ENV=production"','set "AGLIT_RUNTIME_MODE=production"','set "AGLIT_IS_PACKAGED=1"','set "AGLIT_SDK_IPC_DIR='+$profile+'\ipc"','set "AGLIT_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','set "AGLIT_API_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','"'+$exe+'" --aglit-runtime-supervisor')) -join [Environment]::NewLine)
function Task([string]$name,[string]$script){
 $cmd=Join-Path $env:SystemRoot 'System32\cmd.exe';$argument='/d /c "'+$script+'"';$task=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
 if($task){if($task.Principal.UserId -cne $sid.Value -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or @($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -cne $cmd -or $task.Actions[0].Arguments -cne $argument){throw 'Existing managed startup task preserved'}}else{
  $action=New-ScheduledTaskAction -Execute $cmd -Argument $argument -WorkingDirectory $stage;$principal=New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType Interactive -RunLevel Limited
  $trigger=New-ScheduledTaskTrigger -AtLogOn -User $sid.Value;$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Trigger $trigger -Settings $settings|Out-Null
 }
 return $name
}
$baselineLease.Current()
$signerTask=Task ('Aglit Managed Signer '+$e.installationId) $signerLauncher
$listener=@(Get-NetTCPConnection -LocalPort 49281 -State Listen -ErrorAction SilentlyContinue)
if($listener.Count -eq 0){Start-ScheduledTask -TaskName $signerTask}else{if($listener.Count -ne 1){throw 'Conflicting model signer preserved'}}
$deadline=[DateTime]::UtcNow.AddSeconds(45);$healthy=$false
do{try{$health=Invoke-RestMethod -Uri 'http://127.0.0.1:49281/health' -TimeoutSec 3;if($health.authenticatedPreflightVersion -eq 1 -and $health.authMode -ceq 'managed-device' -and $health.deviceId -ceq $e.deviceId -and $health.loadedSourceSha256 -ceq $r.signer.sha256){$probe=Invoke-WebRequest -UseBasicParsing -Method POST -Uri 'http://127.0.0.1:49281/backend-api/codex/preflight' -ContentType 'application/json' -Body '{}' -TimeoutSec 15;$healthy=$probe.StatusCode -eq 204 -and $probe.Headers['x-aglit-model-gateway-preflight'] -ceq 'ready'}}catch{};if(!$healthy){Start-Sleep -Milliseconds 500}}while(!$healthy -and [DateTime]::UtcNow -lt $deadline)
if(!$healthy){throw 'Original managed identity gateway authorization unavailable'}
$listener=@(Get-NetTCPConnection -LocalPort 49281 -State Listen -ErrorAction Stop)
if($listener.Count -ne 1){throw 'Conflicting model signer preserved'}
$process=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$listener[0].OwningProcess);$processOwner=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
if($process.ExecutablePath -ine $node -or $process.CommandLine -cne ('"'+$node+'" "'+$signer+'"') -or $processOwner.ReturnValue -ne 0 -or $processOwner.Sid -cne $sid.Value){throw 'Original native managed signer process required'}
$baselineLease.Current()
$appTask=Task ('Aglit Managed Employee '+$e.installationId) $launcher
$existing=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {$_.ExecutablePath -ieq $exe})
$started=$false
if($existing.Count -eq 0){Start-ScheduledTask -TaskName $appTask;$started=$true}else{
 $supervisors=@($existing|Where-Object {$_.CommandLine -match '(?:^|\s)--aglit-runtime-supervisor(?:\s|$)'})
 if($supervisors.Count -ne 1){throw 'Existing guest application preserved'}
 $principal=Invoke-CimMethod -InputObject $supervisors[0] -MethodName GetOwnerSid;if($principal.ReturnValue -ne 0 -or $principal.Sid -cne $sid.Value){throw 'Existing guest application owner changed'}
}
$baselineLease.Current()
[pscustomobject]@{kind='aglit-managed-windows-vbox-bootstrap-v1';deviceId=$e.deviceId;vmId=$e.vmId;sourceCommit=$baseline.sourceCommit;baselineFingerprint=$baseline.baselineFingerprint;started=$started;gatewayPreflight=$true}|ConvertTo-Json -Compress
}finally{if($baselineLease){$baselineLease.Dispose()}}
`;
