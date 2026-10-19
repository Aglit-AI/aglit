$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1' -ErrorAction Stop
function Need([bool]$ok){if(-not$ok){throw 'Final original Windows pair proof unavailable'}}
function Hash([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{([BitConverter]::ToString($h.ComputeHash($b))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function Closed($v,[string[]]$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join','))}
$raw=[Console]::In.ReadToEnd();Need ($raw.Length-ge1-and$raw.Length-le32768);$r=$raw|ConvertFrom-Json
Closed $r @('requesterPid','nodeExecutable','nodeSha256','script','scriptSha256','newScript','additionalForbiddenScript','entries','allowDetachedBuild','attemptedAt','expectedDetached')
Need ($r.allowDetachedBuild-is[bool]-and($r.attemptedAt-is[long]-or$r.attemptedAt-is[int]));Need ($r.attemptedAt-gt0)
Need ($r.requesterPid-is[int]-and$r.requesterPid-gt1-and$r.nodeExecutable-ceq'C:\Program Files\nodejs\node.exe'-and$r.nodeSha256-cmatch'^[a-f0-9]{64}$'-and$r.scriptSha256-cmatch'^[a-f0-9]{64}$')
if($null-ne$r.additionalForbiddenScript){Need ($r.additionalForbiddenScript-is[string]-and$r.additionalForbiddenScript.Length-le4096-and$r.additionalForbiddenScript.StartsWith('C:\Users\shiki\.aglit-ai\pipeline\windows-listener-sources\',[StringComparison]::Ordinal)-and$r.additionalForbiddenScript.EndsWith('\source\scripts\deploy\pipeline-runner.cjs',[StringComparison]::Ordinal)-and[IO.Path]::GetFullPath($r.additionalForbiddenScript)-ceq$r.additionalForbiddenScript)}
foreach($key in @('script','newScript')){Need ($r.$key-is[string]-and$r.$key.Length-le4096-and$r.$key.StartsWith('C:\Users\shiki\.aglit-ai\pipeline\windows-listener-sources\',[StringComparison]::Ordinal)-and$r.$key.EndsWith('\source\scripts\deploy\pipeline-runner.cjs',[StringComparison]::Ordinal)-and$r.$key-notmatch'[\x00-\x1f\x7f"<>|?*]'-and[IO.Path]::GetFullPath($r.$key)-ceq$r.$key)}
Need ($r.script-cne$r.newScript-and@($r.entries).Count-eq2-and$r.entries[0].kind-ceq'build'-and$r.entries[1].kind-ceq'commands')
foreach($e in $r.entries){Closed $e @('kind','oldPid','oldBirthDigest','enginePid','taskXmlSha256','securityDescriptor');Need ($e.oldPid-is[int]-and$e.oldPid-gt1-and$e.enginePid-is[int]-and$e.enginePid-gt1-and$e.oldPid-ne$e.enginePid-and$e.oldPid-ne$r.requesterPid-and$e.oldBirthDigest-cmatch'^[a-f0-9]{64}$'-and$e.taskXmlSha256-cmatch'^[a-f0-9]{64}$'-and$e.securityDescriptor-is[string]-and$e.securityDescriptor.Length-ge1-and$e.securityDescriptor.Length-le8192)}
Need ($r.entries[0].oldPid-ne$r.entries[1].oldPid-and$r.entries[0].enginePid-ne$r.entries[1].enginePid)
$sid='S-1-5-21-1778931381-4266543411-850914771-1001';$hw='89a8789a-a446-7914-ad3d-d843ae4e4089'
Need ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value-ceq$sid)
Need ((Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5).ParentProcessId-eq$r.requesterPid)
Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToLowerInvariant()-ceq$hw)
$childFilter='ParentProcessId='+$r.entries[0].oldPid+' OR ParentProcessId='+$r.entries[1].oldPid
function ChildFree([string]$stage){$children=@(Get-CimInstance Win32_Process -Filter $childFilter -OperationTimeoutSec 5);if($children.Count-gt0){foreach($e in $r.entries){$count=@($children|Where-Object{[int]$_.ParentProcessId-eq$e.oldPid}).Count;if($count-gt0){[Console]::Error.WriteLine('AGLIT_PAIR_BUSY='+$stage+':'+$e.kind+':'+$count)}};exit 75}}
# This fast exit never supplies a proof and never ignores or stops a child.
ChildFree 'early'
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.ComponentModel;using System.Runtime.InteropServices;using System.Security.Principal;using Microsoft.Win32.SafeHandles;
public sealed class AglitPairProcess:IDisposable {
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint a,bool inherit,int pid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p,uint flags,StringBuilder text,ref int length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr p,out long creation,out long exit,out long kernel,out long user);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr p,uint access,out IntPtr token);
 [DllImport("shell32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string value,out int count);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
 IntPtr handle;public readonly string Image,Sid,Birth;public readonly long Exit;
 public AglitPairProcess(int pid):this(pid,false){}
 public AglitPairProcess(int pid,bool exited){handle=OpenProcess(0x1000,false,pid);if(handle==IntPtr.Zero)throw new Win32Exception();try{int n=32768;var b=new StringBuilder(n);long c,e,k,u;IntPtr t;if(!GetProcessTimes(handle,out c,out e,out k,out u)||(exited?e==0:e!=0)||(!exited&&!QueryFullProcessImageName(handle,0,b,ref n))||!OpenProcessToken(handle,8,out t))throw new Win32Exception();Exit=e;Image=b.ToString();Birth=c.ToString(System.Globalization.CultureInfo.InvariantCulture);try{Sid=new WindowsIdentity(t).User.Value;}finally{CloseHandle(t);}}catch{Dispose();throw;}}
 public static bool Closed(int pid){IntPtr p=OpenProcess(0x1000,false,pid);if(p==IntPtr.Zero){if(Marshal.GetLastWin32Error()!=87)throw new Win32Exception();return true;}try{long c,e,k,u;if(!GetProcessTimes(p,out c,out e,out k,out u))throw new Win32Exception();return e!=0;}finally{CloseHandle(p);}}
 public static string[] Args(string value){int n;IntPtr p=CommandLineToArgvW(value,out n);if(p==IntPtr.Zero||n<1||n>16)throw new InvalidOperationException();try{string[] a=new string[n];for(int i=0;i<n;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size));return a;}finally{LocalFree(p);}}
 public void Assert(){long c,e,k,u;if(handle==IntPtr.Zero||!GetProcessTimes(handle,out c,out e,out k,out u)||e!=Exit||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();}
 public void Dispose(){if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}}
}
'@ -ErrorAction Stop
$handles=@();$streams=@();$targets=@{};$engines=@{};$detached=$false
$service=New-Object -ComObject 'Schedule.Service';$service.Connect();$folder=$service.GetFolder('\')
$buildTask=$folder.GetTask('Aglit-Pipeline-Windows-Build');if([int]$buildTask.State-eq3-and$buildTask.GetInstances(0).Count-eq0){Need $r.allowDetachedBuild;$detached=$true}
if($null-ne$r.expectedDetached){Closed $r.expectedDetached @('enginePid','engineBirthDigest','engineExitFileTime');Need ($detached-and$r.expectedDetached.enginePid-eq$r.entries[0].enginePid)}
try{
 # Keep selected executable/source handles closed to writes/deletes through the
 # final paired observation. Their hashes are part of the admitted private plan.
 foreach($item in @(@{file=$r.nodeExecutable;digest=$r.nodeSha256;maximum=134217728},@{file=$r.script;digest=$r.scriptSha256;maximum=1048576})){
  $stream=[IO.File]::Open($item.file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$streams+=$stream;Need ($stream.Length-ge1-and$stream.Length-le$item.maximum);$h=[Security.Cryptography.SHA256]::Create();try{$digest=([BitConverter]::ToString($h.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()};Need ($digest-ceq$item.digest)
 }
 foreach($e in $r.entries){
  $target=New-Object AglitPairProcess -ArgumentList ([int]$e.oldPid);$handles+=$target;$targets[$e.kind]=$target
  $engine=New-Object AglitPairProcess -ArgumentList @([int]$e.enginePid,($detached-and$e.kind-ceq'build'));$handles+=$engine;$engines[$e.kind]=$engine
  Need ($target.Sid-ceq$sid-and$target.Image-ieq$r.nodeExecutable-and$engine.Sid-ceq$sid-and[long]$engine.Birth-le[long]$target.Birth-and(Hash ([Text.Encoding]::UTF8.GetBytes($target.Birth)))-ceq$e.oldBirthDigest)
  $proc=Get-CimInstance Win32_Process -Filter ('ProcessId='+$e.oldPid) -OperationTimeoutSec 5;Need ($null-ne$proc)
  if($detached-and$e.kind-ceq'build'){Need ([int]$proc.ParentProcessId-eq$e.enginePid-and$engine.Exit-ge([DateTimeOffset]::FromUnixTimeMilliseconds([long]$r.attemptedAt).UtcDateTime.ToFileTimeUtc())-and$engine.Exit-le([DateTime]::UtcNow.ToFileTimeUtc()));if($null-ne$r.expectedDetached){Need ((Hash ([Text.Encoding]::UTF8.GetBytes($engine.Birth)))-ceq$r.expectedDetached.engineBirthDigest-and$engine.Exit.ToString([Globalization.CultureInfo]::InvariantCulture)-ceq$r.expectedDetached.engineExitFileTime)}}
  $actualArgs=[AglitPairProcess]::Args($proc.CommandLine);$count=2;if($e.kind-ceq'build'){$count=3}
  Need ($actualArgs.Count-eq$count-and$actualArgs[0]-ieq$r.nodeExecutable-and$actualArgs[1]-ceq$r.script);if($count-eq3){Need ($actualArgs[2]-ceq'listen-builds')}
 }
 $service=New-Object -ComObject 'Schedule.Service';$service.Connect();$folder=$service.GetFolder('\')
 function TaskExact($e){
  $name='Aglit-Pipeline-Windows-Commands';if($e.kind-ceq'build'){$name='Aglit-Pipeline-Windows-Build'};$task=$folder.GetTask($name)
  if($detached-and$e.kind-ceq'build'){Need ([int]$task.State-eq3-and$task.GetInstances(0).Count-eq0)}else{Need ([int]$task.State-eq4-and$task.GetInstances(0).Count-eq1-and[int]$task.GetInstances(0).Item(1).EnginePID-eq$e.enginePid)}
  Need ((Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$e.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$e.securityDescriptor)
  Need ($task.Definition.Principal.LogonType-eq3-and$task.Definition.Principal.RunLevel-eq0-and$task.Definition.Actions.Count-eq1-and$task.Definition.Actions.Item(1).Type-eq0)
  return $task
 }
 foreach($e in $r.entries){
  $task=TaskExact $e;if($detached-and$e.kind-ceq'build'){continue};$action=$task.Definition.Actions.Item(1);Need ($action.Path-ieq'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'-or$action.Path-ieq$r.nodeExecutable)
  $expected=[AglitPairProcess]::Args(('"'+$action.Path+'" '+$action.Arguments));$seen=@{};$cursor=[int]$e.oldPid;$matched=$false;$actionMatched=$false
  for($i=0;$i-lt8-and$cursor-gt0;$i++){
   Need (-not$seen.ContainsKey($cursor));$seen[$cursor]=$true;$ancestor=Get-CimInstance Win32_Process -Filter ('ProcessId='+$cursor) -OperationTimeoutSec 5;Need ($null-ne$ancestor)
   if($cursor-eq$e.oldPid){$held=$targets[$e.kind]}elseif($cursor-eq$e.enginePid){$held=$engines[$e.kind]}else{$held=New-Object AglitPairProcess -ArgumentList $cursor;$handles+=$held}
   Need ($held.Sid-ceq$sid-and[long]$held.Birth-le[long]($targets[$e.kind].Birth));$held.Assert()
   if($held.Image-ieq$action.Path){$actual=[AglitPairProcess]::Args($ancestor.CommandLine);$same=$actual.Count-eq$expected.Count;for($j=0;$same-and$j-lt$actual.Count;$j++){if($j-eq0){$same=$actual[$j]-ieq$expected[$j]}else{$same=$actual[$j]-ceq$expected[$j]}};if($same){$actionMatched=$true}}
   if($cursor-eq$e.enginePid){$matched=$true;break};$cursor=[int]$ancestor.ParentProcessId
  }
  Need ($matched-and$actionMatched)
 }
 # Both original process and engine occurrences remain held during the whole
 # final task/security/source/absence check, not just during each sequential probe.
 foreach($h in $handles){$h.Assert()};foreach($e in $r.entries){$null=TaskExact $e}
 $nodes=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -OperationTimeoutSec 5);Need ($nodes.Count-le64)
 Need (@($nodes|Where-Object{([string]$_.CommandLine).IndexOf([string]$r.newScript,[StringComparison]::OrdinalIgnoreCase)-ge0-or($null-ne$r.additionalForbiddenScript-and([string]$_.CommandLine).IndexOf([string]$r.additionalForbiddenScript,[StringComparison]::OrdinalIgnoreCase)-ge0)}).Count-eq0)
 # This single final native query covers BOTH listener roots. No source, lease,
 # ancestry or authorization await follows this successful paired observation.
 ChildFree 'final'
 foreach($h in $handles){$h.Assert()}
 $checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();$occurrences=@()
 foreach($e in $r.entries){$occurrences+=@{kind=$e.kind;pid=[int]$e.oldPid;birthDigest=(Hash ([Text.Encoding]::UTF8.GetBytes($targets[$e.kind].Birth)));enginePid=[int]$e.enginePid;engineBirthDigest=(Hash ([Text.Encoding]::UTF8.GetBytes($engines[$e.kind].Birth)));taskXmlSha256=$e.taskXmlSha256;taskDaclSha256=(Hash ([Text.Encoding]::UTF8.GetBytes($e.securityDescriptor)));engineExitFileTime=$engines[$e.kind].Exit.ToString([Globalization.CultureInfo]::InvariantCulture)}}
 @{originalPair=$true;detachedBuild=$detached;noSuccessor=$true;ownedWorkIdle=$true;physicalHardwareId=$hw;runtimeSid=$sid;nodeSha256=$r.nodeSha256;scriptSha256=$r.scriptSha256;listeners=$occurrences;checkedAt=$checkedAt}|ConvertTo-Json -Depth 5 -Compress
}finally{foreach($h in $handles){$h.Dispose()};foreach($s in $streams){$s.Dispose()}}
