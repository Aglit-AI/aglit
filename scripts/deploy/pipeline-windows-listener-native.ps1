# Read-only original-host facts. No task start/register, source/config writes or VM queries.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1' -ErrorAction Stop
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1' -ErrorAction Stop
function Need([bool]$Ok){if(-not $Ok){$line=[Math]::Min(65535,[Math]::Max(0,[int]$MyInvocation.ScriptLineNumber));[Console]::Error.WriteLine('AGLIT_NATIVE_NEED_LINE='+$line);throw 'Original Windows listener native custody unavailable'}}
function Hash([byte[]]$Bytes){$a=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($a.ComputeHash($Bytes))).Replace('-','').ToLowerInvariant()}finally{$a.Dispose()}}
$raw=[Console]::In.ReadToEnd();Need ($raw.Length -ge 1 -and $raw.Length -le 32768)
$r=$raw|ConvertFrom-Json
$fields=@('requesterPid','targetPid','listenerKind','taskXmlSha256','nodeExecutable','nodeSha256','script','scriptSha256','requireIdle')
$inspection=$null-ne$r.PSObject.Properties['inspectionEnginePid'];$stopped=$false;if($inspection){$fields+='inspectionEnginePid';Need ($r.listenerKind-ceq'build'-and$r.requireIdle-eq$true-and$r.inspectionEnginePid-is[int]-and$r.inspectionEnginePid-gt1-and$r.inspectionEnginePid-ne$r.targetPid)}
Need ((@($r.PSObject.Properties.Name|Sort-Object) -join ',') -ceq (@($fields|Sort-Object) -join ','))
Need ($r.requesterPid -is [int] -and $r.requesterPid -gt 0 -and (($null -eq $r.targetPid -and $r.listenerKind -ceq 'commands' -and $null -eq $r.taskXmlSha256 -and $r.requireIdle -eq $true) -or ($r.targetPid -is [int] -and $r.targetPid -gt 0)) -and $r.requireIdle -is [bool])
Need ($r.listenerKind -ceq 'build' -or $r.listenerKind -ceq 'commands')
foreach($key in @('nodeSha256','scriptSha256')){Need ($r.$key -is [string] -and $r.$key -cmatch '^[a-f0-9]{64}$')}
if($null -ne $r.targetPid){Need ($r.taskXmlSha256 -is [string] -and $r.taskXmlSha256 -cmatch '^[a-f0-9]{64}$')}
foreach($key in @('nodeExecutable','script')){Need ($r.$key -is [string] -and $r.$key.Length -le 4096 -and $r.$key -cmatch '^[A-Za-z]:\\' -and $r.$key -notmatch '[\x00-\x1f\x7f"<>|?*]' -and [IO.Path]::GetFullPath($r.$key) -ceq $r.$key)}
$expectedSid='S-1-5-21-1778931381-4266543411-850914771-1001'
Need ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ceq $expectedSid)
$actualSelf=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
Need ($actualSelf.ParentProcessId -eq $r.requesterPid)
# A busy result is never an idle proof. Let the owner wait asynchronously for
# existing children to close, without compiling probes or stopping any child.
if($r.requireIdle -and $null -ne $r.targetPid){$busyChildren=@(Get-CimInstance -ClassName Win32_Process -Filter ('ParentProcessId='+$r.targetPid) -OperationTimeoutSec 5);if($busyChildren.Count -gt 0){exit 75}}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.ComponentModel;using System.Runtime.InteropServices;using System.Security.Principal;using Microsoft.Win32.SafeHandles;
public sealed class AglitListenerProcess:IDisposable {
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint a,bool inherit,int pid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p,uint flags,StringBuilder text,ref int length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr p,out long creation,out long exit,out long kernel,out long user);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr p,uint access,out IntPtr token);
 [DllImport("shell32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string value,out int count);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
 IntPtr handle;public readonly string Image,Sid,Birth;
 public AglitListenerProcess(int pid){handle=OpenProcess(0x1000,false,pid);if(handle==IntPtr.Zero)throw new Win32Exception();try{int n=32768;var b=new StringBuilder(n);long c,e,k,u;IntPtr t;if(!QueryFullProcessImageName(handle,0,b,ref n)||!GetProcessTimes(handle,out c,out e,out k,out u)||e!=0||!OpenProcessToken(handle,8,out t))throw new Win32Exception();Image=b.ToString();Birth=c.ToString(System.Globalization.CultureInfo.InvariantCulture);try{Sid=new WindowsIdentity(t).User.Value;}finally{CloseHandle(t);}}catch{Dispose();throw;}}
 public static bool Closed(int pid){IntPtr p=OpenProcess(0x1000,false,pid);if(p==IntPtr.Zero){if(Marshal.GetLastWin32Error()!=87)throw new Win32Exception();return true;}try{long c,e,k,u;if(!GetProcessTimes(p,out c,out e,out k,out u))throw new Win32Exception();return e!=0;}finally{CloseHandle(p);}}
 public static string[] Args(string value){int n;IntPtr p=CommandLineToArgvW(value,out n);if(p==IntPtr.Zero||n<1||n>16)throw new InvalidOperationException();try{string[] a=new string[n];for(int i=0;i<n;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size));return a;}finally{LocalFree(p);}}
 public void Assert(){long c,e,k,u;if(handle==IntPtr.Zero||!GetProcessTimes(handle,out c,out e,out k,out u)||e!=0||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();}
 public void Dispose(){if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}}
}
'@ -ErrorAction Stop
$target=$null
try{
 $hw=Get-CimInstance -ClassName Win32_ComputerSystemProduct -OperationTimeoutSec 5
 Need ($hw.UUID.ToLowerInvariant() -ceq '89a8789a-a446-7914-ad3d-d843ae4e4089')
 if($null -eq $r.targetPid){
  $scheduler=New-Object -ComObject 'Schedule.Service';$scheduler.Connect();$absent=$false
  $taskFolder=$scheduler.GetFolder('\')
  try{$null=$taskFolder.GetTask('Aglit-Pipeline-Windows-Commands')}catch{
   $exception=$_.Exception
   for($depth=0;$depth -lt 4 -and $null -ne $exception;$depth++){if(($exception -is [Runtime.InteropServices.COMException] -or $exception -is [IO.FileNotFoundException]) -and $exception.HResult -eq -2147024894){$absent=$true;break};$exception=$exception.InnerException}
   if(-not $absent){throw}
  }
  Need $absent
  $nodes=@(Get-CimInstance -ClassName Win32_Process -Filter "Name='node.exe'" -OperationTimeoutSec 5);Need ($nodes.Count -le 64)
  foreach($node in $nodes){
   $candidate=New-Object AglitListenerProcess -ArgumentList ([int]$node.ProcessId)
   try{
    if($candidate.Sid -ceq $expectedSid){
     $a=[AglitListenerProcess]::Args($node.CommandLine)
     # Node switches may precede the script. Every matching runner occurrence
     # must be positively classified; an unknown/default mode is not absence.
     for($i=1;$i -lt $a.Count;$i++){if($a[$i] -match '\\scripts\\deploy\\pipeline-runner\.cjs$'){Need ($i+1 -lt $a.Count -and @('listen-builds','execute-build','watch','inspect','inspect-listeners','build','update-listeners') -ccontains $a[$i+1])}}
    };$candidate.Assert()
   }finally{$candidate.Dispose()}
  }
  @{absent=$true;physicalHardwareId=$hw.UUID.ToLowerInvariant();runtimeSid=$expectedSid;checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}|ConvertTo-Json -Compress
  return
 }
 if($inspection){
  $classification=New-Object -ComObject 'Schedule.Service';$classification.Connect();$selected=$classification.GetFolder('\').GetTask('Aglit-Pipeline-Windows-Build')
  Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$selected.Xml)))-ceq$r.taskXmlSha256)
  $selectedInstances=$selected.GetInstances(0);$stopped=([int]$selected.State-eq3-and$selectedInstances.Count-eq0)
  if(-not$stopped){Need ([int]$selected.State-eq4-and$selectedInstances.Count-eq1-and[int]$selectedInstances.Item(1).EnginePID-eq$r.inspectionEnginePid)}
 }
 if($stopped){Need ([AglitListenerProcess]::Closed([int]$r.targetPid));Need ([AglitListenerProcess]::Closed([int]$r.inspectionEnginePid))}else{
 $target=New-Object AglitListenerProcess -ArgumentList ([int]$r.targetPid)
 Need ($target.Sid -ceq $expectedSid -and $target.Image -ieq $r.nodeExecutable)
 $proc=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId='+$r.targetPid) -OperationTimeoutSec 5
 $argv=[AglitListenerProcess]::Args($proc.CommandLine)
 $count=2;if($r.listenerKind -ceq 'build'){$count=3}
 Need ($argv.Count -eq $count -and $argv[0] -ieq $r.nodeExecutable -and $argv[1] -ceq $r.script)
 if($count -eq 3){Need ($argv[2] -ceq 'listen-builds')}
 }
 $scriptStream=[IO.File]::Open($r.script,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{Need ($scriptStream.Length -gt 0 -and $scriptStream.Length -le 1048576);$scriptBytes=New-Object byte[] ([int]$scriptStream.Length);Need ($scriptStream.Read($scriptBytes,0,$scriptBytes.Length) -eq $scriptBytes.Length);Need ((Hash $scriptBytes) -ceq $r.scriptSha256)}finally{$scriptStream.Dispose()}
 # Executable hash is checked from a read handle excluding writes/deletes; the
 # canonical Node caller separately admits source files through native custody.
 $stream=[IO.File]::Open($r.nodeExecutable,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{Need ($stream.Length -gt 0 -and $stream.Length -le 134217728);$digest=[Security.Cryptography.SHA256]::Create();try{$nodeHash=([BitConverter]::ToString($digest.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()}}finally{$stream.Dispose()}
 Need ($nodeHash -ceq $r.nodeSha256)
 $service=New-Object -ComObject 'Schedule.Service';$service.Connect()
 $taskName='Aglit-Pipeline-Windows-Commands';if($r.listenerKind -ceq 'build'){$taskName='Aglit-Pipeline-Windows-Build'}
 $task=$service.GetFolder('\').GetTask($taskName)
 $xml=[string]$task.Xml
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes($xml))) -ceq $r.taskXmlSha256)
 $principal=$task.Definition.Principal
 $principalSid=[string]$principal.UserId
 if($principalSid -notmatch '^S-1-'){ $principalSid=(New-Object Security.Principal.NTAccount($principalSid)).Translate([Security.Principal.SecurityIdentifier]).Value }
 Need ($principalSid -ceq $expectedSid -and [int]$principal.LogonType -eq 3 -and [int]$principal.RunLevel -eq 0)
 $sd=New-Object Security.AccessControl.RawSecurityDescriptor($task.GetSecurityDescriptor(7))
 Need ($null -ne $sd.Owner -and $null -ne $sd.DiscretionaryAcl -and @($expectedSid,'S-1-5-18','S-1-5-32-544') -contains $sd.Owner.Value)
 foreach($ace in $sd.DiscretionaryAcl){Need ($ace -is [Security.AccessControl.CommonAce]);if($ace.AceQualifier -eq [Security.AccessControl.AceQualifier]::AccessAllowed -and (([long]$ace.AccessMask -band 0x500d0156) -ne 0)){Need (@($expectedSid,'S-1-5-18','S-1-5-32-544') -contains $ace.SecurityIdentifier.Value)}}
 Need ($task.Definition.Actions.Count -eq 1 -and $task.Definition.Actions.Item(1).Type -eq 0)
 $action=$task.Definition.Actions.Item(1)
 Need ($action.Path -ieq 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -or $action.Path -ieq $r.nodeExecutable)
 if($stopped){
  Need ([int]$task.State-eq3-and$task.Enabled-eq$true-and$task.GetInstances(0).Count-eq0)
  Need ([AglitListenerProcess]::Closed([int]$r.targetPid));Need ([AglitListenerProcess]::Closed([int]$r.inspectionEnginePid))
  Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$r.taskXmlSha256)
  $hwAfter=Get-CimInstance -ClassName Win32_ComputerSystemProduct -OperationTimeoutSec 5
  Need ($hwAfter.UUID.ToLowerInvariant()-ceq$hw.UUID.ToLowerInvariant())
  @{stoppedOriginal=$true;oldPid=[int]$r.targetPid;oldEnginePid=[int]$r.inspectionEnginePid;taskXmlSha256=$r.taskXmlSha256;taskDaclSha256=(Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.GetSecurityDescriptor(4))));taskOwnerSid=$sd.Owner.Value;nodeSha256=$nodeHash;runtimeSid=$expectedSid;physicalHardwareId=$hw.UUID.ToLowerInvariant();checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}|ConvertTo-Json -Compress
  return
 }
 # Require this exact running native task instance, not just a registered name.
 $instances=$task.GetInstances(0);$engineIds=@();foreach($instance in $instances){$engineIds+=([int]$instance.EnginePID)}
 Need ($engineIds.Count -eq 1 -and $engineIds[0] -gt 0)
 $expectedAction=[AglitListenerProcess]::Args(('"'+$action.Path+'" '+$action.Arguments))
 $seen=@{};$cursor=[int]$r.targetPid;$matched=$false;$actionMatched=$false
 for($i=0;$i -lt 8 -and $cursor -gt 0;$i++){
  Need (-not $seen.ContainsKey($cursor));$seen[$cursor]=$true
  $ancestor=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId='+$cursor) -OperationTimeoutSec 5;Need ($null -ne $ancestor)
  if($ancestor.ExecutablePath -ieq $action.Path){$actualAction=[AglitListenerProcess]::Args($ancestor.CommandLine);$same=($actualAction.Count -eq $expectedAction.Count);for($j=0;$same -and $j -lt $actualAction.Count;$j++){if($j -eq 0){$same=$actualAction[$j] -ieq $expectedAction[$j]}else{$same=$actualAction[$j] -ceq $expectedAction[$j]}};if($same){$actionProcess=New-Object AglitListenerProcess -ArgumentList $cursor;try{Need ($actionProcess.Sid -ceq $expectedSid);$actionProcess.Assert();$actionMatched=$true}finally{$actionProcess.Dispose()}}}
  if($engineIds -contains $cursor){$matched=$true;break};$cursor=[int]$ancestor.ParentProcessId
 }
 Need ($matched -and $actionMatched)
 if($r.requireIdle){$children=@(Get-CimInstance -ClassName Win32_Process -Filter ('ParentProcessId='+$r.targetPid) -OperationTimeoutSec 5);if($children.Count -gt 0){exit 75}}
 $target.Assert()
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml))) -ceq $r.taskXmlSha256)
 $hwAfter=Get-CimInstance -ClassName Win32_ComputerSystemProduct -OperationTimeoutSec 5
 Need ($hwAfter.UUID.ToLowerInvariant() -ceq $hw.UUID.ToLowerInvariant())
 @{pid=[int]$r.targetPid;birthDigest=(Hash ([Text.Encoding]::UTF8.GetBytes($target.Birth)));taskXmlSha256=$r.taskXmlSha256;nodeSha256=$nodeHash;runtimeSid=$expectedSid;physicalHardwareId=$hw.UUID.ToLowerInvariant();checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}|ConvertTo-Json -Compress
}finally{if($null -ne $target){$target.Dispose()}}
