# Fixed original-VM READ-ONLY broker. Installation is a separate reviewed administrator action.
param(
 [Parameter(Mandatory=$true)][ValidateSet('Preview','Install','Serve','Inspect')][string]$Mode,
 [Parameter(Mandatory=$true)][string]$PlanFile,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$PlanSha256,
 [string]$LauncherFile,[string]$LauncherSourceFile,[string]$FrozenSourcePath
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
# An elevated same-user task must never auto-load modules from the user's profile.
$system='C:\Windows';$env:PSModulePath=$system+'\System32\WindowsPowerShell\v1.0\Modules';$env:PATH=$system+'\System32'
$holds=@{};$pipe=$null;$peer=$null;$absence=$false
function Hash-Bytes([byte[]]$bytes){$h=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($h.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function Closed($value,[string]$keys){if(!$value -or $value -is [array] -or (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -cne $keys){throw 'Closed broker contract required'}}
function Read-OnlyRights([long]$mask,[ValidateSet('file','directory','task')][string]$kind){$allowed=if($kind -ceq 'task'){0xa01200a9L}elseif($kind -ceq 'directory'){0x1200a9L}else{0x120089L};return ($mask -band (0xffffffffL -bxor $allowed)) -eq 0}
function Assert-InspectionRequest($request,[long]$now){
 Closed $request 'action,issuedAt,nonce'
 if($request.action -isnot [string] -or $request.action -cne 'inspect' -or $request.nonce -isnot [string] -or $request.nonce -cnotmatch '^[a-f0-9]{64}$' -or $request.issuedAt -isnot [long] -and $request.issuedAt -isnot [int] -or [Math]::Abs($now-[long]$request.issuedAt) -gt 10000){throw 'Fresh bounded inspection request required'}
}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.IO.Pipes;using System.Text;using System.Diagnostics;using System.Runtime.InteropServices;using System.Security.Principal;using Microsoft.Win32.SafeHandles;
public static class AglitOriginalVmPipe {
 [StructLayout(LayoutKind.Sequential)]struct Attr {public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [StructLayout(LayoutKind.Sequential)]struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateNamedPipe(string name,uint open,uint mode,uint instances,uint output,uint input,uint timeout,ref Attr security);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateDirectory(string path,ref Attr security);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateFile(string name,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle file,out Info info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle file,StringBuilder value,uint size,uint flags);
 [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr p,out long created,out long exited,out long kernel,out long user);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageName(IntPtr p,uint flags,StringBuilder name,ref uint size);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetExitCodeProcess(IntPtr p,out uint code);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr p,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int kind,out int value,int size,out int written);
 public static void File(FileStream stream,string path){Info i;var value=new StringBuilder(32768);if(!GetFileInformationByHandle(stream.SafeFileHandle,out i)||i.Links!=1||(i.Attributes&0x410)!=0||GetFinalPathNameByHandle(stream.SafeFileHandle,value,32768,0)==0||!String.Equals(value.ToString(),@"\\?\"+path,StringComparison.OrdinalIgnoreCase))throw new IOException();}
 public static bool OccurrenceAlive(uint pid,long birth){IntPtr p=OpenProcess(0x1000,false,pid);if(p==IntPtr.Zero){if(Marshal.GetLastWin32Error()==87)return false;throw new IOException();}try{long b,e,k,u;if(!GetProcessTimes(p,out b,out e,out k,out u))throw new IOException();uint code;if(!GetExitCodeProcess(p,out code))throw new IOException();return b==birth&&code==259;}finally{CloseHandle(p);}}
 public static NamedPipeServerStream Server(string name,byte[] descriptor){var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try{var a=new Attr{Length=Marshal.SizeOf(typeof(Attr)),Descriptor=pin.AddrOfPinnedObject()};var h=CreateNamedPipe(name,0x40080003,8,1,4096,4096,0,ref a);if(h.IsInvalid){h.Dispose();throw new IOException();}return new NamedPipeServerStream(PipeDirection.InOut,true,false,h);}finally{pin.Free();}}
 public static void NewDirectory(string path,byte[] descriptor){var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try{var a=new Attr{Length=Marshal.SizeOf(typeof(Attr)),Descriptor=pin.AddrOfPinnedObject()};if(!CreateDirectory(path,ref a))throw new IOException();}finally{pin.Free();}}
 // Individual data/read/attribute rights exclude FILE_CREATE_PIPE_INSTANCE (4).
 public static NamedPipeClientStream Client(string name){var h=CreateFile(name,0x12008b,0,IntPtr.Zero,3,0x40110000,IntPtr.Zero);if(h.IsInvalid){h.Dispose();throw new IOException();}return new NamedPipeClientStream(PipeDirection.InOut,true,true,h);}
 public static string ClientSid(NamedPipeServerStream p){string sid=null;p.RunAsClient(()=>{sid=WindowsIdentity.GetCurrent().User.Value;});if(sid==null)throw new IOException();return sid;}
 public static async System.Threading.Tasks.Task ClientClosed(PipeStream p){using(var cancel=new System.Threading.CancellationTokenSource(5000)){var one=new byte[1];try{if(await p.ReadAsync(one,0,1,cancel.Token)!=0)throw new IOException();}catch(IOException ex){int error=ex.HResult&65535;if(error!=109&&error!=232&&error!=233)throw;}}}
 public static async System.Threading.Tasks.Task<string> Read(PipeStream p){var bytes=new System.Collections.Generic.List<byte>();var one=new byte[1];while(await p.ReadAsync(one,0,1)>0){if(one[0]==10)return new UTF8Encoding(false,true).GetString(bytes.ToArray());if(bytes.Count>=4096)throw new IOException();bytes.Add(one[0]);}throw new IOException();}
 public sealed class Peer:IDisposable {
  IntPtr handle;public uint pid;public long birth;public string image,sid;public bool elevated;
  public Peer(NamedPipeClientStream p){if(!GetNamedPipeServerProcessId(p.SafePipeHandle,out pid))throw new IOException();handle=OpenProcess(0x1000,false,pid);try{long e,k,u;if(handle==IntPtr.Zero||!GetProcessTimes(handle,out birth,out e,out k,out u))throw new IOException();var b=new StringBuilder(32768);uint n=32768;if(!QueryFullProcessImageName(handle,0,b,ref n))throw new IOException();image=b.ToString();IntPtr token;if(!OpenProcessToken(handle,8,out token))throw new IOException();try{sid=new WindowsIdentity(token).User.Value;int v,w;if(!GetTokenInformation(token,20,out v,4,out w)||w!=4)throw new IOException();elevated=v!=0;}finally{CloseHandle(token);}Alive();}catch{Dispose();throw;}}
  public void Alive(){uint code;if(handle==IntPtr.Zero||!GetExitCodeProcess(handle,out code)||code!=259)throw new IOException();}
  public void Dispose(){if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}}
 }
}
'@
function Canonical([string]$file){if($file -cnotmatch '^C:\\' -or $file.Length -gt 4096 -or $file -match '[\x00-\x1f"<>|?*]' -or [IO.Path]::GetFullPath($file) -ine $file -or @($file.Substring(3).Split('\')|Where-Object {!$_ -or $_ -in @('.','..') -or $_ -match ':' -or $_ -match '[. ]$'}).Count){throw 'Canonical broker path required'};for($at=Split-Path -Parent $file;$at;$at=Split-Path -Parent $at){$d=Get-Item -LiteralPath $at -Force;if(!$d.PSIsContainer -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Broker path custody required'}}}
function Protected($file,[bool]$directory){
 Canonical $file;$s=Get-Item -LiteralPath $file -Force;$a=Get-Acl -LiteralPath $file
 if($s.PSIsContainer -ne $directory -or ($s.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$a.AreAccessRulesProtected -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Administrator-owned broker custody required'}
 $rightsKind=if($directory){'directory'}else{'file'}
 foreach($ace in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -ne 'Allow' -or $ace.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$p.runtimeSid) -or ($ace.IdentityReference.Value -eq $p.runtimeSid -and !(Read-OnlyRights ([long]$ace.FileSystemRights) $rightsKind))){throw 'Runtime read-only broker custody required'}}
}
function Bytes($file,[int]$maximum,[bool]$protect){Canonical $file;if($protect){Protected $file $false};$key=$file.ToLowerInvariant();$f=$holds[$key];$fresh=$null -eq $f;if($fresh){$f=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)};try{[AglitOriginalVmPipe]::File($f,$file);if($f.Length -lt 1 -or $f.Length -gt $maximum){throw 'Bounded broker bytes required'};$f.Position=0;$b=New-Object byte[] ([int]$f.Length);$n=0;while($n -lt $b.Length){$k=$f.Read($b,$n,$b.Length-$n);if($k -le 0){throw 'Complete broker bytes required'};$n+=$k};if($fresh){$holds[$key]=$f};return ,$b}catch{if($fresh){$f.Dispose()};throw}}
function Make-File($file,[byte[]]$bytes){$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetSecurityDescriptorSddlForm('O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;'+$p.runtimeSid+')');$f=[IO.FileStream]::new($file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl);try{$f.Write($bytes,0,$bytes.Length);$f.Flush($true)}finally{$f.Dispose()};Protected $file $false}
function Task-Acl($task){$a=[Security.AccessControl.RawSecurityDescriptor]::new($task.GetSecurityDescriptor(7));if($a.Owner.Value -notin @('S-1-5-32-544','S-1-5-18') -or !($a.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected)){throw 'Administrator-owned broker task required'};foreach($ace in $a.DiscretionaryAcl){if($ace -isnot [Security.AccessControl.CommonAce] -or $ace.AceQualifier -ne 'AccessAllowed' -or $ace.SecurityIdentifier.Value -notin @('S-1-5-32-544','S-1-5-18',$p.runtimeSid) -or ($ace.SecurityIdentifier.Value -eq $p.runtimeSid -and !(Read-OnlyRights ([long]$ace.AccessMask) 'task'))){throw 'Runtime read/run-only task required'}}}
function Task-Binding {
 $task=$scheduler.GetFolder('\').GetTask($taskName);Task-Acl $task;$d=$task.Definition
 try{$taskSid=if($d.Principal.UserId -cmatch '^S-1-') {([Security.Principal.SecurityIdentifier]::new($d.Principal.UserId)).Value}else{([Security.Principal.NTAccount]::new($d.Principal.UserId)).Translate([Security.Principal.SecurityIdentifier]).Value}}catch{throw 'Resolved original broker task SID required'}
 if($taskSid -cne $p.runtimeSid -or $d.Principal.LogonType -ne 3 -or $d.Principal.RunLevel -ne 1 -or $d.Actions.Count -ne 1 -or $d.Actions.Item(1).Type -ne 0 -or $d.Actions.Item(1).Path -ine $launcher -or $d.Actions.Item(1).Arguments -cne $arguments -or $d.Actions.Item(1).WorkingDirectory -ine $root){throw 'Fixed original-user broker task required'}
 return $task
}
function Scope {
 foreach($at in @((Split-Path -Parent $enrollment), (Split-Path -Parent (Split-Path -Parent $enrollment)))){Protected $at $true}
 $bytes=Bytes $enrollment 32768 $true;if((Hash-Bytes $bytes) -cne $p.enrollmentSha256){throw 'Original enrollment changed'};$e=[Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json
 if($absence){
  Closed $e 'currentSha256,deviceId,devicePublicKey,enrollmentRevision,guestHardwareId,guestSid,hostBinding,imageSha256,installationId,kind,originalHostDns,originalVmId,originalVmName,provisioningSha256,publicKeyFingerprint,registrySha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,vmId,vmName'
  foreach($property in $e.PSObject.Properties){if($property.Value -isnot [string] -or !$property.Value -or $property.Value.Length -gt 8192){throw 'Closed native adoption pins required'}}
  if($e.kind -cne 'aglit-managed-windows-vbox-enrollment-v1' -or $e.vmName -cne ('aglit-'+$e.vmId) -or $e.guestHardwareId -cne $e.vmId -or $e.vmId -ceq $e.originalVmId){throw 'Separate native VBox adoption required'}
  foreach($key in @('originalVmId','originalVmName','retiredEnrollmentSha256','restoreOperationId','installationId')){if($e.$key -cne $p.$key){throw 'Exact historical original VM custody required'}}
  $retiredPath=Join-Path (Split-Path -Parent $enrollment) ('host-vm-enrollment.retired-'+$p.retiredEnrollmentSha256+'.json');$retired=Bytes $retiredPath 32768 $true
  if((Hash-Bytes $retired) -cne $p.retiredEnrollmentSha256){throw 'Original retired enrollment changed'};$old=[Text.Encoding]::UTF8.GetString($retired)|ConvertFrom-Json
  $oldKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName';if($null -ne $old.PSObject.Properties['transport']){$oldKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,transport,vmId,vmName'};Closed $old $oldKeys
  foreach($key in @('deviceId','hostBinding','kind','originalHostDns','publicKeyFingerprint','registrySha256','runtimeSid','vmId','vmName')){if($old.$key -isnot [string]){throw 'Typed historical enrollment required'}}
  if($old.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $old.vmId -cne $p.originalVmId -or $old.vmName -cne $p.originalVmName -or $old.registrySha256 -isnot [string] -or $old.registrySha256 -cnotmatch '^[a-f0-9]{64}$' -or $old.originalHostDns -cne $e.originalHostDns){throw 'Protected historical original Hyper-V enrollment required'}
  foreach($key in @('deviceId','publicKeyFingerprint','hostBinding','runtimeSid')){if($old.$key -cne $p.$key){throw 'Original retired device binding changed'}}
 }elseif($e.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1'){throw 'Original managed enrollment required'}
 foreach($key in @('deviceId','publicKeyFingerprint','registrySha256','hostBinding','runtimeSid','vmId','vmName')){if($e.$key -cne $p.$key){throw 'Exact original host/VM/device required'}}
 return $e
}
function Native-Inspect {
 $null=Scope
 # The only privileged query is fixed source and protected-plan data. Its owned
 # process is bounded, so a stuck WMI provider cannot strand the broker request.
 $query=@'
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
try{
 $p=[Console]::In.ReadToEnd()|ConvertFrom-Json
 function Physical {
  $h=([string](CimCmdlets\Get-CimInstance Win32_ComputerSystemProduct).UUID).ToLowerInvariant();$s=[Security.Cryptography.SHA256]::Create()
  try{$b='customer-windows:'+([BitConverter]::ToString($s.ComputeHash([Text.Encoding]::UTF8.GetBytes($h)))).Replace('-','').ToLowerInvariant()}finally{$s.Dispose()}
  if($h -cne $p.physicalHardwareId -or $b -cne $p.hostBinding){throw 'Original physical host required'}
 }
 Physical
 if($p.kind -ceq 'aglit-retired-windows-hyperv-absence-plan-v1'){
  # Only a successful exact native query returning zero rows is absence.
  # Access denied, missing namespace/provider and transport errors all fail.
  $old=@(CimCmdlets\Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter ("Name='"+$p.originalVmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop)
  if($old.Count -ne 0){throw 'Original Hyper-V object still present'}
  Physical
  [Console]::Write('{"originalObjectState":"absent"}');return
 }
 $module=@(Get-Module -ListAvailable -Name Hyper-V|Sort-Object Version -Descending)[0]
 $moduleRoot='C:\Windows\System32\WindowsPowerShell\v1.0\Modules\Hyper-V\'
 if(!$module -or !$module.Path.StartsWith($moduleRoot,[StringComparison]::OrdinalIgnoreCase)){throw 'Native Hyper-V module required'}
 for($at=$module.Path;$at;$at=Split-Path -Parent $at){$item=Get-Item -LiteralPath $at -Force;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native module required'}}
 Import-Module -Name $module.Path -ErrorAction Stop
 $vm=@(Hyper-V\Get-VM -ComputerName ([Environment]::MachineName) -Id ([guid]$p.vmId));if($vm.Count -ne 1 -or $vm[0].Name -cne $p.vmName){throw 'Exact original VM required'}
 $addresses=@(Hyper-V\Get-VMNetworkAdapter -VM $vm[0]|ForEach-Object {$_.IPAddresses}|ForEach-Object {$ip=$null;if([Net.IPAddress]::TryParse([string]$_,[ref]$ip)){[string]$_}}|Sort-Object -Unique)
 if($addresses.Count -gt 32){throw 'Bounded native addresses required'}
 $power=if($vm[0].State -eq 'Running'){'running'}elseif($vm[0].State -in @('Off','Saved')){'stopped'}else{'other'}
 Physical
 $result=@{power=$power;guestAddresses=$addresses}|ConvertTo-Json -Compress
 if([Text.Encoding]::UTF8.GetByteCount($result) -gt 4096){throw 'Bounded native proof required'};[Console]::Write($result)
}catch{exit 1}
'@
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$exe;$info.Arguments='-NoLogo -NoProfile -NonInteractive -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($query));$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true;$info.WorkingDirectory=Split-Path -Parent $enrollment
 $queryTemp=if($Mode -ceq 'Serve'){Join-Path $root 'compiler-temp'}else{$system+'\Temp'}
 $info.EnvironmentVariables.Clear();foreach($pair in @(@('SystemRoot',$system),@('WINDIR',$system),@('PATH',($system+'\System32')),@('PSModulePath',($system+'\System32\WindowsPowerShell\v1.0\Modules')),@('TEMP',$queryTemp),@('TMP',$queryTemp))){$info.EnvironmentVariables[$pair[0]]=$pair[1]}
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info;$started=$false
 try{
  if(!$child.Start()){throw 'Native read-only query unavailable'};$started=$true;$stdout=$child.StandardOutput.ReadToEndAsync();$stderr=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
  $child.StandardInput.Write(($p|ConvertTo-Json -Compress));$child.StandardInput.Close()
  if(!$child.WaitForExit(8000)){throw 'Native read-only query deadline'}
  if(!$stdout.Wait(2000) -or !$stderr.Wait(2000) -or $child.ExitCode -ne 0){throw 'Native read-only query failed'}
  $raw=$stdout.GetAwaiter().GetResult();$null=$stderr.GetAwaiter().GetResult();if([Text.Encoding]::UTF8.GetByteCount($raw) -gt 4096){throw 'Bounded query result required'};$result=$raw|ConvertFrom-Json
   if($absence){Closed $result 'originalObjectState';if($result.originalObjectState -isnot [string] -or $result.originalObjectState -cne 'absent'){throw 'Successful native absence observation required'}}
   else{Closed $result 'guestAddresses,power';if($result.power -cnotin @('running','stopped','other') -or $result.guestAddresses -isnot [array] -or $result.guestAddresses.Count -gt 32){throw 'Native query result required'}}
 }finally{if($started -and !$child.HasExited){$child.Kill();if(!$child.WaitForExit(2000)){throw 'Owned native query exit unconfirmed'}};$child.Dispose()}
 $null=Scope
 if($absence){return @{vmId=$p.vmId;vmName=$p.vmName;originalVmId=$p.originalVmId;originalVmName=$p.originalVmName;retiredEnrollmentSha256=$p.retiredEnrollmentSha256;restoreOperationId=$p.restoreOperationId;installationId=$p.installationId;originalObjectState='absent';enrollmentSha256=$p.enrollmentSha256;hostBinding=$p.hostBinding;runtimeSid=$p.runtimeSid;deviceId=$p.deviceId}}
 return @{vmId=$p.vmId;vmName=$p.vmName;power=$result.power;guestAddresses=$result.guestAddresses;enrollmentSha256=$p.enrollmentSha256;hostBinding=$p.hostBinding;runtimeSid=$p.runtimeSid;deviceId=$p.deviceId}
}
try{
 $bytes=Bytes $PlanFile 16384 $false;if((Hash-Bytes $bytes) -cne $PlanSha256){throw 'Frozen public broker plan required'};$p=[Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json
 $absence=$p.kind -ceq 'aglit-retired-windows-hyperv-absence-plan-v1'
 $planKeys=if($absence){'deviceId,enrollmentSha256,helperSha256,hostBinding,installationId,kind,launcherSha256,launcherSourceSha256,originalVmId,originalVmName,physicalHardwareId,publicKeyFingerprint,registrySha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,sourceCommit,transactionId,vmId,vmName'}else{'deviceId,enrollmentSha256,helperSha256,hostBinding,kind,launcherSha256,launcherSourceSha256,physicalHardwareId,publicKeyFingerprint,registrySha256,runtimeSid,sourceCommit,transactionId,vmId,vmName'}
 Closed $p $planKeys
 if($p.kind -cnotin @('aglit-original-windows-vm-inspection-plan-v1','aglit-retired-windows-hyperv-absence-plan-v1') -or $p.vmName -isnot [string] -or $p.vmName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$' -or $p.runtimeSid -isnot [string] -or $p.runtimeSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or $p.hostBinding -isnot [string] -or $p.hostBinding -cnotmatch '^customer-windows:[a-f0-9]{64}$' -or $p.deviceId -isnot [string] -or $p.deviceId -cnotmatch '^[a-f0-9]{16}$' -or $p.sourceCommit -isnot [string] -or $p.sourceCommit -cnotmatch '^[a-f0-9]{40}$'){throw 'Typed broker scope required'}
 if($absence){
  foreach($key in @('originalVmId','restoreOperationId','installationId')){if($p.$key -isnot [string] -or $p.$key -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'){throw 'Closed historical native identity required'}}
  if($p.originalVmName -isnot [string] -or $p.originalVmName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$' -or $p.retiredEnrollmentSha256 -isnot [string] -or $p.retiredEnrollmentSha256 -cnotmatch '^[a-f0-9]{64}$' -or $p.vmName -cne ('aglit-'+$p.vmId) -or $p.vmId -ceq $p.originalVmId){throw 'Closed retired Hyper-V scope required'}
 }
 foreach($key in @('transactionId','physicalHardwareId','vmId')){if($p.$key -isnot [string] -or $p.$key -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'){throw 'Original broker identity required'}}
 foreach($key in @('helperSha256','launcherSha256','launcherSourceSha256','enrollmentSha256','publicKeyFingerprint','registrySha256')){if($p.$key -isnot [string] -or $p.$key -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact broker source binding required'}}
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent();$sid=$identity.User.Value;$principal=[Security.Principal.WindowsPrincipal]::new($identity)
 if($sid -cne $p.runtimeSid){throw 'Original runtime account required'}
 $enrollment='C:\ProgramData\Aglit AI Host Controller\managed\host-vm-enrollment.json'
 $root='C:\ProgramData\Aglit AI Host Controller\managed\vm-inspection-broker';$installedPlan=Join-Path $root 'plan.json';$helper=Join-Path $root 'broker.ps1';$launcher=Join-Path $root 'launcher.exe';$launcherSource=Join-Path $root 'launcher.c';$active=Join-Path $root 'active.json';$receiptFile=Join-Path $root 'installation.json'
 $exe=$system+'\System32\WindowsPowerShell\v1.0\powershell.exe';$taskName='Aglit-Original-VM-Inspect-'+$p.deviceId
 $arguments=$PlanSha256
 $endpoint='\\.\pipe\aglit-original-vm-inspect-'+$PlanSha256
 $sourcePath=$PSCommandPath
 if($FrozenSourcePath){if($FrozenSourcePath -ine $helper -or $Mode -notin @('Serve','Inspect')){throw 'Fixed frozen source path required'};$sourcePath=$FrozenSourcePath}
 if($Mode -ne 'Install' -and ($LauncherFile -or $LauncherSourceFile)){throw 'Native launcher inputs are setup-only'}
 $source=Bytes $sourcePath 65536 $false;if((Hash-Bytes $source) -cne $p.helperSha256){throw 'Frozen broker helper source required'}
 $null=Scope
 if($Mode -in @('Preview','Install','Serve') -and !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Existing administrator token required for native broker setup'}
 if($Mode -eq 'Preview'){$null=Native-Inspect;[pscustomobject]@{kind=$(if($absence){'aglit-retired-hyperv-absence-preview-v1'}else{'aglit-original-vm-inspection-preview-v1'});sourceCommit=$p.sourceCommit;planSha256=$PlanSha256;enrollmentSha256=$p.enrollmentSha256;deviceId=$p.deviceId;vmId=$p.vmId;mutation=$false}|ConvertTo-Json -Compress;return}
 $scheduler=New-Object -ComObject 'Schedule.Service';$scheduler.Connect()
 if($Mode -eq 'Install'){
  if(!$LauncherFile -or !$LauncherSourceFile){throw 'Reviewed native launcher admission required'}
  $launcherBytes=Bytes $LauncherFile 2097152 $false;$launcherSourceBytes=Bytes $LauncherSourceFile 65536 $false
  if((Hash-Bytes $launcherBytes) -cne $p.launcherSha256 -or (Hash-Bytes $launcherSourceBytes) -cne $p.launcherSourceSha256 -or $launcherBytes.Length -lt 512 -or [BitConverter]::ToUInt16($launcherBytes,0) -ne 0x5a4d){throw 'Exact admitted native launcher required'}
  $pe=[BitConverter]::ToInt32($launcherBytes,60)
  if($pe -lt 64 -or $pe -gt $launcherBytes.Length-264 -or [BitConverter]::ToUInt32($launcherBytes,$pe) -ne 0x4550 -or [BitConverter]::ToUInt16($launcherBytes,$pe+4) -ne 0x8664 -or [BitConverter]::ToUInt16($launcherBytes,$pe+20) -lt 240 -or [BitConverter]::ToUInt16($launcherBytes,$pe+24) -ne 0x20b -or [BitConverter]::ToUInt32($launcherBytes,$pe+24+108) -lt 15 -or [BitConverter]::ToUInt32($launcherBytes,$pe+24+224) -ne 0 -or [BitConverter]::ToUInt32($launcherBytes,$pe+24+228) -ne 0){throw 'Native x64 PE without CLR required'}
  if(Test-Path -LiteralPath $root){throw 'Existing broker installation preserved; no automatic retry'}
  try{$existing=$scheduler.GetFolder('\').GetTask($taskName)}catch{if($_.Exception.HResult -ne -2147024894){throw};$existing=$null};if($existing){throw 'Existing broker task preserved'}
  $null=Native-Inspect
  $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;'+$p.runtimeSid+')');[AglitOriginalVmPipe]::NewDirectory($root,$acl.GetSecurityDescriptorBinaryForm());Protected $root $true
  Make-File $installedPlan $bytes;Make-File $helper $source;Make-File $launcher $launcherBytes;Make-File $launcherSource $launcherSourceBytes
  $tempAcl=[Security.AccessControl.DirectorySecurity]::new();$tempAcl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;OW)');[AglitOriginalVmPipe]::NewDirectory((Join-Path $root 'compiler-temp'),$tempAcl.GetSecurityDescriptorBinaryForm())
  Make-File (Join-Path $root 'intent.json') ([Text.Encoding]::UTF8.GetBytes((@{kind='aglit-original-vm-inspection-install-intent-v1';planSha256=$PlanSha256;helperSha256=$p.helperSha256;launcherSha256=$p.launcherSha256;launcherSourceSha256=$p.launcherSourceSha256;taskName=$taskName;arguments=$arguments;runtimeSid=$p.runtimeSid;enrollmentSha256=$p.enrollmentSha256}|ConvertTo-Json -Compress)))
  $d=$scheduler.NewTask(0);$d.RegistrationInfo.Description='Read-only inspection of one original administratively enrolled Aglit VM';$d.Principal.UserId=$p.runtimeSid;$d.Principal.LogonType=3;$d.Principal.RunLevel=1;$d.Settings.Enabled=$false;$d.Settings.ExecutionTimeLimit='PT0S';$d.Settings.MultipleInstances=2
  $trigger=$d.Triggers.Create(9);$trigger.UserId=$p.runtimeSid;$trigger.Enabled=$true
  $action=$d.Actions.Create(0);$action.Path=$launcher;$action.Arguments=$arguments;$action.WorkingDirectory=$root
  # TASK_CREATE | TASK_DONT_ADD_PRINCIPAL_ACE. Do not restore a same-SID owner/full-control ACE.
  $sddl='O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;'+$p.runtimeSid+')'
  $task=$scheduler.GetFolder('\').RegisterTaskDefinition($taskName,$d,18,$p.runtimeSid,$null,3,$sddl);Task-Acl $task;$task.Enabled=$true;$task=Task-Binding
  Make-File $receiptFile ([Text.Encoding]::UTF8.GetBytes((@{kind='aglit-original-vm-inspection-install-v1';planSha256=$PlanSha256;helperSha256=$p.helperSha256;launcherSha256=$p.launcherSha256;launcherSourceSha256=$p.launcherSourceSha256;sourceCommit=$p.sourceCommit;taskXmlSha256=(Hash-Bytes ([Text.Encoding]::UTF8.GetBytes($task.Xml)));taskName=$taskName}|ConvertTo-Json -Compress)))
  $null=Scope;$null=$task.Run($null)
  [pscustomobject]@{kind='aglit-original-vm-inspection-install-v1';planSha256=$PlanSha256;deviceId=$p.deviceId;vmId=$p.vmId;started=$true;groupChanged=$false;vmChanged=$false}|ConvertTo-Json -Compress;return
 }
 if($PlanFile -ine $installedPlan -or $sourcePath -ine $helper){throw 'Installed immutable broker source required'}
 foreach($file in @($installedPlan,$helper,$receiptFile,$launcher,$launcherSource)){Protected $file $false};Protected $root $true
 if((Hash-Bytes (Bytes $launcher 2097152 $true)) -cne $p.launcherSha256 -or (Hash-Bytes (Bytes $launcherSource 65536 $true)) -cne $p.launcherSourceSha256){throw 'Installed native launcher provenance changed'}
 $receipt=[Text.Encoding]::UTF8.GetString((Bytes $receiptFile 4096 $true))|ConvertFrom-Json;Closed $receipt 'helperSha256,kind,launcherSha256,launcherSourceSha256,planSha256,sourceCommit,taskName,taskXmlSha256'
 $task=Task-Binding;if($receipt.kind -cne 'aglit-original-vm-inspection-install-v1' -or $receipt.planSha256 -cne $PlanSha256 -or $receipt.helperSha256 -cne $p.helperSha256 -or $receipt.launcherSha256 -cne $p.launcherSha256 -or $receipt.launcherSourceSha256 -cne $p.launcherSourceSha256 -or $receipt.sourceCommit -cne $p.sourceCommit -or $receipt.taskName -cne $taskName -or $receipt.taskXmlSha256 -cne (Hash-Bytes ([Text.Encoding]::UTF8.GetBytes($task.Xml)))){throw 'Original immutable broker task required'}
 if($Mode -eq 'Serve'){
  $process=[Diagnostics.Process]::GetCurrentProcess();$birth=$process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString();if($process.MainModule.FileName -ine $exe -or $process.SessionId -lt 1){throw 'Original elevated interactive PowerShell required'}
  if(Test-Path -LiteralPath $active){
   $previousBytes=Bytes $active 4096 $true;$previous=[Text.Encoding]::UTF8.GetString($previousBytes)|ConvertFrom-Json;Closed $previous 'creationFileTime,endpoint,helperSha256,kind,pid,planSha256,taskXmlSha256'
   if($previous.kind -cne 'aglit-original-vm-inspection-owner-v1' -or $previous.planSha256 -cne $PlanSha256 -or $previous.helperSha256 -cne $p.helperSha256 -or $previous.taskXmlSha256 -cne $receipt.taskXmlSha256 -or $previous.endpoint -cne $endpoint -or $previous.pid -isnot [int] -and $previous.pid -isnot [long] -or $previous.pid -lt 1 -or $previous.pid -gt 2147483647 -or $previous.creationFileTime -isnot [string] -or $previous.creationFileTime -cnotmatch '^\d{15,20}$' -or [AglitOriginalVmPipe]::OccurrenceAlive([uint32]$previous.pid,[long]$previous.creationFileTime)){throw 'Existing broker occurrence preserved'}
   $backup=Join-Path $root ('previous-owner-'+(Hash-Bytes $previousBytes)+'.json');if(Test-Path -LiteralPath $backup){throw 'Prior broker proof preserved'}
   $holds[$active.ToLowerInvariant()].Dispose();$holds.Remove($active.ToLowerInvariant());Protected $active $false
   if((Get-FileHash -LiteralPath $active -Algorithm SHA256).Hash.ToLowerInvariant() -cne (Hash-Bytes $previousBytes)){throw 'Concurrent broker occurrence preserved'};[IO.File]::Move($active,$backup)
  }
  $pa=[IO.Pipes.PipeSecurity]::new();$pa.SetSecurityDescriptorSddlForm('O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x12008b;;;'+$p.runtimeSid+')')
  $pipe=[AglitOriginalVmPipe]::Server($endpoint,$pa.GetSecurityDescriptorBinaryForm())
  Make-File $active ([Text.Encoding]::UTF8.GetBytes((@{kind='aglit-original-vm-inspection-owner-v1';pid=$PID;creationFileTime=$birth;planSha256=$PlanSha256;helperSha256=$p.helperSha256;taskXmlSha256=$receipt.taskXmlSha256;endpoint=$endpoint}|ConvertTo-Json -Compress)))
  while($true){
   $wait=$pipe.WaitForConnectionAsync();$null=$wait.GetAwaiter().GetResult()
   try{
    $read=[AglitOriginalVmPipe]::Read($pipe);if(!$read.Wait(5000)){throw 'Broker request timeout'};$request=$read.GetAwaiter().GetResult()|ConvertFrom-Json;Assert-InspectionRequest $request ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    if([AglitOriginalVmPipe]::ClientSid($pipe) -cne $p.runtimeSid){throw 'Actual original pipe client required'}
     $result=Native-Inspect;$result.kind=if($absence){'aglit-retired-hyperv-absence-v1'}else{'aglit-original-vm-inspection-v1'};$result.nonce=$request.nonce;$result.checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();$result.planSha256=$PlanSha256
    $null=Task-Binding;$writer=[IO.StreamWriter]::new($pipe,[Text.UTF8Encoding]::new($false),4096,$true);try{$writer.WriteLine(($result|ConvertTo-Json -Depth 3 -Compress));$writer.Flush()}finally{$writer.Dispose()}
    # DisconnectNamedPipe discards unread output. Await the authenticated client
    # closing after validation; the native asynchronous read cancels at five seconds.
    $closed=[AglitOriginalVmPipe]::ClientClosed($pipe);$null=$closed.GetAwaiter().GetResult()
   }catch{# One failed request returns no metadata and performs no retry.
    $failureFile=Join-Path $root 'request-failure.json'
    if(!(Test-Path -LiteralPath $failureFile)){try{$failureLine=[int]$_.InvocationInfo.ScriptLineNumber;if($_.ScriptStackTrace -match ': line ([0-9]{1,5})'){$failureLine=[int]$Matches[1]};Make-File $failureFile ([Text.Encoding]::UTF8.GetBytes((@{kind='aglit-original-vm-inspection-request-failure-v1';line=[Math]::Min(65535,[Math]::Max(0,$failureLine));category=[int]$_.CategoryInfo.Category;hresultLow16=($_.Exception.HResult -band 65535)}|ConvertTo-Json -Compress)))}catch{}}
   }finally{$pipe.Disconnect()}
  }
 }
 $owner=[Text.Encoding]::UTF8.GetString((Bytes $active 4096 $true))|ConvertFrom-Json;Closed $owner 'creationFileTime,endpoint,helperSha256,kind,pid,planSha256,taskXmlSha256'
 if($owner.kind -cne 'aglit-original-vm-inspection-owner-v1' -or $owner.planSha256 -cne $PlanSha256 -or $owner.helperSha256 -cne $p.helperSha256 -or $owner.taskXmlSha256 -cne $receipt.taskXmlSha256 -or $owner.endpoint -cne $endpoint -or $owner.creationFileTime -cnotmatch '^\d{15,20}$' -or $owner.pid -isnot [int] -and $owner.pid -isnot [long] -or $owner.pid -lt 1 -or $owner.pid -gt 2147483647){throw 'Actual protected broker occurrence required'}
 $pipe=[AglitOriginalVmPipe]::Client($endpoint);$peer=[AglitOriginalVmPipe+Peer]::new($pipe)
 if($peer.pid -ne $owner.pid -or $peer.birth.ToString() -cne $owner.creationFileTime -or $peer.image -ine $exe -or $peer.sid -cne $p.runtimeSid -or !$peer.elevated){throw 'Actual elevated original-user broker required'}
 $random=New-Object byte[] 32;$rng=[Security.Cryptography.RandomNumberGenerator]::Create();try{$rng.GetBytes($random)}finally{$rng.Dispose()};$nonce=([BitConverter]::ToString($random)).Replace('-','').ToLowerInvariant();$issued=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
 $writer=[IO.StreamWriter]::new($pipe,[Text.UTF8Encoding]::new($false),4096,$true);try{$writer.WriteLine((@{action='inspect';nonce=$nonce;issuedAt=$issued}|ConvertTo-Json -Compress));$writer.Flush()}finally{$writer.Dispose()}
 $read=[AglitOriginalVmPipe]::Read($pipe);if(!$read.Wait(15000)){throw 'Original broker reply timeout'};$answer=$read.GetAwaiter().GetResult()|ConvertFrom-Json
 $replyKeys=if($absence){'checkedAt,deviceId,enrollmentSha256,hostBinding,installationId,kind,nonce,originalObjectState,originalVmId,originalVmName,planSha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,vmId,vmName'}else{'checkedAt,deviceId,enrollmentSha256,guestAddresses,hostBinding,kind,nonce,planSha256,power,runtimeSid,vmId,vmName'};Closed $answer $replyKeys
 $replyKind=if($absence){'aglit-retired-hyperv-absence-v1'}else{'aglit-original-vm-inspection-v1'}
 if($answer.kind -cne $replyKind -or $answer.nonce -cne $nonce -or $answer.planSha256 -cne $PlanSha256 -or $answer.checkedAt -isnot [long] -and $answer.checkedAt -isnot [int] -or $answer.checkedAt -lt $issued -or [Math]::Abs([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-[long]$answer.checkedAt) -gt 15000){throw 'Exact fresh original VM inspection required'}
 foreach($key in @('deviceId','enrollmentSha256','hostBinding','runtimeSid','vmId','vmName')){if($answer.$key -cne $p.$key){throw 'Original broker reply scope required'}}
 if($absence){foreach($key in @('originalVmId','originalVmName','retiredEnrollmentSha256','restoreOperationId','installationId')){if($answer.$key -isnot [string] -or $answer.$key -cne $p.$key){throw 'Original retired broker reply scope required'}};if($answer.originalObjectState -isnot [string] -or $answer.originalObjectState -cne 'absent'){throw 'Actual historical UUID absence required'}}
 else{if($answer.power -isnot [string] -or $answer.power -cnotin @('running','stopped','other') -or $answer.guestAddresses -isnot [array] -or $answer.guestAddresses.Count -gt 32){throw 'Native query result required'};foreach($ip in $answer.guestAddresses){$parsed=$null;if($ip -isnot [string] -or ![Net.IPAddress]::TryParse($ip,[ref]$parsed)){throw 'Native VM addresses required'}}}
 $peer.Alive();$null=Task-Binding;$null=Scope;$answer|ConvertTo-Json -Depth 3 -Compress
}finally{if($peer){$peer.Dispose()};if($pipe){$pipe.Dispose()};foreach($file in $holds.Values){$file.Dispose()}}
