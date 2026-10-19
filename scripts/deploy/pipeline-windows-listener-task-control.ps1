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
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateProcess(IntPtr h,uint code);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
 IntPtr h;bool terminate;public readonly string Birth;public readonly long OriginalExit;
 public AglitOriginalListenerControl(int pid,bool node,bool exited){terminate=node;h=OpenProcess(node?0x101001u:0x101000u,false,pid);if(h==IntPtr.Zero)throw new Win32Exception();try{long c,e,k,u;if(!GetProcessTimes(h,out c,out e,out k,out u)||(exited?e==0:e!=0))throw new Win32Exception();OriginalExit=e;Birth=c.ToString(System.Globalization.CultureInfo.InvariantCulture);}catch{Dispose();throw;}}
 public void Alive(){long c,e,k,u;if(h==IntPtr.Zero||!GetProcessTimes(h,out c,out e,out k,out u)||e!=0||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();}
 public bool IsAlive(){long c,e,k,u;if(h==IntPtr.Zero||!GetProcessTimes(h,out c,out e,out k,out u)||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();return e==0;}
 public void CloseHeldIdleNode(){if(!terminate)throw new InvalidOperationException();Alive();if(!TerminateProcess(h,0))throw new Win32Exception();}
 public void WaitClosed(){if(h==IntPtr.Zero||WaitForSingleObject(h,20000)!=0)throw new InvalidOperationException();long c,e,k,u;if(!GetProcessTimes(h,out c,out e,out k,out u)||e==0||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();}
 public void Dispose(){if(h!=IntPtr.Zero){CloseHandle(h);h=IntPtr.Zero;}}
}
'@ -ErrorAction Stop
 $detached=$null-ne$a.PSObject.Properties['detachedOriginal']
 $old=New-Object AglitOriginalListenerControl -ArgumentList @([int]$entry.oldPid,$true,$false);$handles+=$old
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes($old.Birth)))-ceq$entry.oldBirthDigest)
 $engine=New-Object AglitOriginalListenerControl -ArgumentList @([int]$entry.enginePid,$false,$detached);$handles+=$engine
 Need ([long]$engine.Birth-le[long]$old.Birth)
 $s=New-Object -ComObject 'Schedule.Service';$s.Connect();$folder=$s.GetFolder('\');$task=$folder.GetTask($entry.name)
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256)
 Need ([string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
 Need ($task.Definition.Principal.LogonType-eq3-and$task.Definition.Principal.RunLevel-eq0)
 if($detached){Need ($r.kind-ceq'build'-and[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$a.nativeCheckedAt-le10000-and[int]$task.State-eq3-and$task.GetInstances(0).Count-eq0-and(Hash ([Text.Encoding]::UTF8.GetBytes($engine.Birth)))-ceq$a.detachedOriginal.engineBirthDigest-and$engine.OriginalExit.ToString([Globalization.CultureInfo]::InvariantCulture)-ceq$a.detachedOriginal.engineExitFileTime)}else{Need ($task.GetInstances(0).Count-eq1-and[int]$task.GetInstances(0).Item(1).EnginePID-eq$entry.enginePid-and[int]$task.State-eq4)}
 Need (@(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$entry.oldPid) -OperationTimeoutSec 5).Count-eq0)
 foreach($item in @(@{file=$a.oldScript;digest=$a.oldScriptSha256},@{file=$a.newScript;digest=$a.newScriptSha256},@{file=$a.nodeExecutable;digest=$a.nodeSha256})){
  $stream=[IO.File]::Open($item.file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$handles+=$stream
  $h=[Security.Cryptography.SHA256]::Create();try{Need (([BitConverter]::ToString($h.ComputeHash($stream))).Replace('-','').ToLowerInvariant()-ceq$item.digest)}finally{$h.Dispose()}
 }
 Need ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$a.nativeCheckedAt-le15000)
 $old.Alive();if($detached){$engine.WaitClosed()}else{$engine.Alive()}
 # The singleton still has its original WRITE-access owner. Observe its bounded
 # identity/PID bytes while these exact process occurrences remain held/live.
 # The archive phase applies the unchanged strict no-writer custody after exit.
 $ErrorActionPreference='Continue'
 $lockRaw=& 'C:\Program Files\nodejs\node.exe' $authorizer '--observe-live-lock' $r.jobId $r.source $r.planSha256 $r.kind
 $lockExit=$LASTEXITCODE;$ErrorActionPreference='Stop';Need ($lockExit-eq0)
 $lockObservation=($lockRaw-join[Environment]::NewLine)|ConvertFrom-Json
 Need ($lockObservation.observationOnly-eq$true-and$lockObservation.jobId-ceq$r.jobId-and$lockObservation.source-ceq$r.source-and$lockObservation.kind-ceq$r.kind-and$lockObservation.oldPid-eq$entry.oldPid)
 $old.Alive();if($detached){$engine.WaitClosed()}else{$engine.Alive()}
 $task=$folder.GetTask($entry.name)
 if($detached){Need ([int]$task.State-eq3-and$task.GetInstances(0).Count-eq0)}else{Need ([int]$task.State-eq4-and$task.GetInstances(0).Count-eq1-and[int]$task.GetInstances(0).Item(1).EnginePID-eq$entry.enginePid)}
 Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
 Need (@(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$entry.oldPid) -OperationTimeoutSec 5).Count-eq0)
 Need ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$a.nativeCheckedAt-le15000)
 # A detached original has already undergone Task.Stop in its retained parent.
 # A normal fresh attempt stops its task exactly once, then verifies engine exit.
 if(-not$detached){$task.Stop(0)}
 $engine.WaitClosed()
 $task=$folder.GetTask($entry.name)
 Need ([int]$task.State-eq3-and$task.GetInstances(0).Count-eq0-and(Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
 if($old.IsAlive()){
  # Task Scheduler can leave the exact original Node child alive. Refresh actual
  # canonical authority after the stop/wait before closing only that held node.
  $ErrorActionPreference='Continue'
  $closureRaw=& 'C:\Program Files\nodejs\node.exe' $authorizer '--authorize-stopped' $r.jobId $r.source $r.planSha256 $r.kind
  $closureExit=$LASTEXITCODE;$ErrorActionPreference='Stop';Need ($closureExit-eq0)
  $closure=($closureRaw-join[Environment]::NewLine)|ConvertFrom-Json
  Need ($closure.closureAuthorizationOnly-eq$true-and$closure.jobId-ceq$r.jobId-and$closure.source-ceq$r.source-and$closure.kind-ceq$r.kind-and$closure.planSha256-ceq$r.planSha256)
  $ErrorActionPreference='Continue'
  $lockAgainRaw=& 'C:\Program Files\nodejs\node.exe' $authorizer '--observe-live-lock' $r.jobId $r.source $r.planSha256 $r.kind
  $lockAgainExit=$LASTEXITCODE;$ErrorActionPreference='Stop';Need ($lockAgainExit-eq0)
  $lockAgain=($lockAgainRaw-join[Environment]::NewLine)|ConvertFrom-Json
  Need ($lockAgain.lock.file-ceq$lockObservation.lock.file-and$lockAgain.lock.stamp-ceq$lockObservation.lock.stamp-and$lockAgain.lock.sha256-ceq$lockObservation.lock.sha256-and$lockAgain.oldPid-eq$entry.oldPid)
  $task=$folder.GetTask($entry.name)
  Need ([int]$task.State-eq3-and$task.GetInstances(0).Count-eq0-and(Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$entry.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$entry.securityDescriptor)
  $engine.WaitClosed();$old.Alive()
  Need (@(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$entry.oldPid) -OperationTimeoutSec 5).Count-eq0)
  Need ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$closure.checkedAt-le15000)
  $old.CloseHeldIdleNode()
 }
 $old.WaitClosed()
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
