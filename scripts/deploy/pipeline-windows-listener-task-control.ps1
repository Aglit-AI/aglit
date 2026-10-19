# Elevated original Windows owner only. Task replacement is never an ACK.
# The standard-user driver owns every private lease/handoff/receipt write.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1' -ErrorAction Stop
function Need([bool]$Ok){if(-not$Ok){throw 'Exact original native task custody unavailable'}}
function Hash([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{([BitConverter]::ToString($h.ComputeHash($b))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
$inputBytes=[Console]::In.ReadToEnd();Need ($inputBytes.Length-ge1-and$inputBytes.Length-le8192)
$r=$inputBytes|ConvertFrom-Json
Need ((@($r.PSObject.Properties.Name|Sort-Object)-join',')-ceq'authorizerSha256,jobId,kind,planSha256,source')
Need ($r.jobId-cmatch'^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$'-and$r.source-cmatch'^[a-f0-9]{40}$'-and$r.planSha256-cmatch'^[a-f0-9]{64}$'-and$r.authorizerSha256-cmatch'^[a-f0-9]{64}$'-and@('build','commands')-ccontains$r.kind)
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
Need ($identity.User.Value-ceq'S-1-5-21-1778931381-4266543411-850914771-1001')
$principal=New-Object Security.Principal.WindowsPrincipal($identity)
Need ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToLowerInvariant()-ceq'89a8789a-a446-7914-ad3d-d843ae4e4089')
$authorizer=Join-Path $PSScriptRoot 'pipeline-windows-listener-task-control.cjs'
$heldSource=[IO.File]::Open($authorizer,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
$handles=@()
try{
 $digest=[Security.Cryptography.SHA256]::Create();try{Need (([BitConverter]::ToString($digest.ComputeHash($heldSource))).Replace('-','').ToLowerInvariant()-ceq$r.authorizerSha256)}finally{$digest.Dispose()}
 $ErrorActionPreference='Continue'
 $raw=& 'C:\Program Files\nodejs\node.exe' $authorizer '--authorize' $r.jobId $r.source $r.planSha256 $r.kind
 $exit=$LASTEXITCODE;$ErrorActionPreference='Stop';Need ($exit-eq0)
 $a=($raw-join[Environment]::NewLine)|ConvertFrom-Json
 Need ($a.jobId-ceq$r.jobId-and$a.source-ceq$r.source-and$a.kind-ceq$r.kind-and$a.planSha256-ceq$r.planSha256-and[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$a.nativeCheckedAt-le10000)
 $entry=$a.entry
 Add-Type -TypeDefinition @'
using System;using System.ComponentModel;using System.Runtime.InteropServices;
public sealed class AglitOriginalListenerControl:IDisposable {
 [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint a,bool b,int p);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long c,out long e,out long k,out long u);
 [DllImport("kernel32.dll",SetLastError=true)]static extern uint WaitForSingleObject(IntPtr h,uint t);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
 IntPtr h;public readonly string Birth;
 public AglitOriginalListenerControl(int pid){h=OpenProcess(0x101000,false,pid);if(h==IntPtr.Zero)throw new Win32Exception();try{long c,e,k,u;if(!GetProcessTimes(h,out c,out e,out k,out u)||e!=0)throw new Win32Exception();Birth=c.ToString(System.Globalization.CultureInfo.InvariantCulture);}catch{Dispose();throw;}}
 public void Alive(){long c,e,k,u;if(h==IntPtr.Zero||!GetProcessTimes(h,out c,out e,out k,out u)||e!=0||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();}
 public void WaitClosed(){if(h==IntPtr.Zero||WaitForSingleObject(h,20000)!=0)throw new InvalidOperationException();long c,e,k,u;if(!GetProcessTimes(h,out c,out e,out k,out u)||e==0||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();}
 public void Dispose(){if(h!=IntPtr.Zero){CloseHandle(h);h=IntPtr.Zero;}}
}
'@ -ErrorAction Stop
 $old=New-Object AglitOriginalListenerControl -ArgumentList ([int]$entry.oldPid);$handles+=$old
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes($old.Birth)))-ceq$entry.oldBirthDigest)
 $engine=New-Object AglitOriginalListenerControl -ArgumentList ([int]$entry.enginePid);$handles+=$engine
 $s=New-Object -ComObject 'Schedule.Service';$s.Connect();$folder=$s.GetFolder('\');$task=$folder.GetTask($entry.name)
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256)
 Need ([string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
 Need ($task.Definition.Principal.LogonType-eq3-and$task.Definition.Principal.RunLevel-eq0-and$task.GetInstances(0).Count-eq1-and[int]$task.GetInstances(0).Item(1).EnginePID-eq$entry.enginePid-and[int]$task.State-eq4)
 Need (@(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$entry.oldPid) -OperationTimeoutSec 5).Count-eq0)
 Need ((Get-FileHash -LiteralPath $a.newScript -Algorithm SHA256).Hash.ToLowerInvariant()-ceq$a.newScriptSha256)
 Need ((Get-FileHash -LiteralPath $a.nodeExecutable -Algorithm SHA256).Hash.ToLowerInvariant()-ceq$a.nodeSha256)
 Need ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$a.nativeCheckedAt-le15000)
 $old.Alive();$engine.Alive()
 # The singleton still has its original WRITE-access owner. Observe its bounded
 # identity/PID bytes while these exact process occurrences remain held/live.
 # The archive phase applies the unchanged strict no-writer custody after exit.
 $ErrorActionPreference='Continue'
 $lockRaw=& 'C:\Program Files\nodejs\node.exe' $authorizer '--observe-live-lock' $r.jobId $r.source $r.planSha256 $r.kind
 $lockExit=$LASTEXITCODE;$ErrorActionPreference='Stop';Need ($lockExit-eq0)
 $lockObservation=($lockRaw-join[Environment]::NewLine)|ConvertFrom-Json
 Need ($lockObservation.observationOnly-eq$true-and$lockObservation.jobId-ceq$r.jobId-and$lockObservation.source-ceq$r.source-and$lockObservation.kind-ceq$r.kind-and$lockObservation.oldPid-eq$entry.oldPid)
 $old.Alive();$engine.Alive()
 $task=$folder.GetTask($entry.name)
 Need ([int]$task.State-eq4-and$task.GetInstances(0).Count-eq1-and[int]$task.GetInstances(0).Item(1).EnginePID-eq$entry.enginePid-and(Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
 Need (@(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$entry.oldPid) -OperationTimeoutSec 5).Count-eq0)
 Need ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$a.nativeCheckedAt-le15000)
 # This is the only stopping operation, admitted by an actual one-shot attempt.
 $task.Stop(0)
 $old.WaitClosed();$engine.WaitClosed()
 $task=$folder.GetTask($entry.name)
 Need ([int]$task.State-eq3-and$task.GetInstances(0).Count-eq0-and(Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
 $archiveExpectation=@{jobId=$r.jobId;source=$r.source;kind=$r.kind;oldPid=$entry.oldPid;lock=$lockObservation.lock}|ConvertTo-Json -Depth 12 -Compress
 $ErrorActionPreference='Continue'
 $archiveRaw=$archiveExpectation|& 'C:\Program Files\nodejs\node.exe' $authorizer '--archive-lock' $r.jobId $r.source $r.planSha256 $r.kind
 $archiveExit=$LASTEXITCODE;$ErrorActionPreference='Stop';Need ($archiveExit-eq0)
 $archive=($archiveRaw-join[Environment]::NewLine)|ConvertFrom-Json
 Need ($archive.kind-ceq$r.kind-and$archive.oldPid-eq$entry.oldPid-and($archive.archived-eq$true-or$archive.absentAfterStop-eq$true))
 $task=$folder.GetTask($entry.name)
 Need ([int]$task.State-eq3-and$task.GetInstances(0).Count-eq0-and(Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
 # Update exact XML and retain the existing DACL; DONT_ADD_PRINCIPAL_ACE prevents
 # Task Scheduler from adding a new grant while preserving Limited Interactive.
 $next=$folder.RegisterTask($entry.name,[string]$entry.nextXml,22,$null,$null,3,[string]$entry.securityDescriptor)
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$next.Xml)))-ceq$entry.nextTaskXmlSha256-and[string]$next.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor-and$next.Definition.Principal.LogonType-eq3-and$next.Definition.Principal.RunLevel-eq0)
 $null=$next.Run($null)
 @{applied=$true;jobId=$r.jobId;source=$r.source;kind=$r.kind;oldPid=$entry.oldPid;oldEnginePid=$entry.enginePid;originalOccurrencesClosed=$true;nextTaskXmlSha256=$entry.nextTaskXmlSha256;daclPreserved=$true;acknowledgement='await actual canonical successor';archive=$archive}|ConvertTo-Json -Depth 8 -Compress
}finally{foreach($h in $handles){$h.Dispose()};$heldSource.Dispose()}
