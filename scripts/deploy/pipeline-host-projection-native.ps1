# Reuse the existing assigned-before-resume Job Object and held kernel disposition.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$stage='request'
trap {[Console]::Error.WriteLine('original-host-projection-native-preserved-'+$stage);exit 1}
$raw=[Console]::In.ReadToEnd();if($raw.Length-lt1-or$raw.Length-gt128000){throw 'bounded-request'};$r=$raw|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join',')-cne'args,capsule,command,cwd,environment,intentSha256,mode,owner,projection,projectionSha256,requesterPid,sourceFiles,types'-or$r.mode-cnotin@('run','retire')){throw 'closed-request'}
Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.types[0])))
Add-Type -TypeDefinition @'
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AglitHostProjectionStamp {
 [StructLayout(LayoutKind.Sequential,Pack=4)] struct Info {public uint Attr;public long Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 public static string Read(SafeFileHandle handle){Info v;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out v))throw new InvalidOperationException("Original held stamp unavailable");return String.Join(":",new[]{v.Attr.ToString(CultureInfo.InvariantCulture),v.Created.ToString(CultureInfo.InvariantCulture),v.Written.ToString(CultureInfo.InvariantCulture),v.Volume.ToString(CultureInfo.InvariantCulture),v.HighSize.ToString(CultureInfo.InvariantCulture),v.LowSize.ToString(CultureInfo.InvariantCulture),v.Links.ToString(CultureInfo.InvariantCulture),v.HighIndex.ToString(CultureInfo.InvariantCulture),v.LowIndex.ToString(CultureInfo.InvariantCulture)});}
}
'@
function Need($v){[AglitPublicationRetirement]::Need([bool]$v)}
function Closed($v,[string]$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq$keys)}
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules';Import-Module (Join-Path $env:PSModulePath 'CimCmdlets\CimCmdlets.psd1') -ErrorAction Stop
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.requesterPid) -OperationTimeoutSec 5
Need ($self.ParentProcessId-eq$r.requesterPid-and$r.owner.pid-eq$r.requesterPid-and$parent.CreationDate.ToUniversalTime().ToString('o')-ceq$r.owner.birth-and(Invoke-CimMethod -InputObject $parent -MethodName GetOwnerSid).Sid-ceq$sid)
$owner=[AglitPublicationRetirement]::Process($r.requesterPid);$stage='source-inputs'
$held=[Collections.Generic.List[IDisposable]]::new()
function Hold([string]$p,[bool]$directory,[bool]$exclusive,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($p,$sid,$directory,$exclusive,$private);$held.Add($h);return $h}
function Read([string]$p){$h=Hold $p $false $false $true;$n=(Get-Item -LiteralPath $p).Length;Need ($n-gt0-and$n-le65536);$bytes=[IO.File]::ReadAllBytes($p);Need ($h.Digest($n)-ceq[AglitPublicationRetirement]::Hash($bytes));return ,$bytes}
function WriteRecord([string]$p,$v){$bytes=[Text.UTF8Encoding]::new($false).GetBytes(($v|ConvertTo-Json -Depth 30 -Compress)+"`n");Need ($bytes.Length-le65536);[AglitWindowsPackageBuildJob]::WriteBytes($p,$bytes)}
function CaptureTree([string]$payload){
 $nodes=[Collections.Generic.List[object]]::new();$paths=[Collections.Generic.List[string]]::new();$script:treeBytes=[long]0
 function Visit([string]$p,[int]$depth){
  Need ($depth-le8-and$nodes.Count-lt64);$item=Get-Item -Force -LiteralPath $p;Need (-not($item.Attributes-band[IO.FileAttributes]::ReparsePoint))
  $h=Hold $p $item.PSIsContainer (-not$item.PSIsContainer) $false;$row=[ordered]@{relative=$p.Substring($payload.Length);directory=[bool]$item.PSIsContainer;identity=$h.Identity;securitySha256=$h.SecuritySha256;nativeStamp=[AglitHostProjectionStamp]::Read($h.Handle);bytes=[long]0;sha256=$null;names=@();handle=$h};$nodes.Add($row)
  if($item.PSIsContainer){$names=[Collections.Generic.List[string]]::new();foreach($entry in [IO.Directory]::EnumerateFileSystemEntries($p)){Need ($names.Count-lt16);$names.Add([IO.Path]::GetFileName($entry))};$row.names=@($names|Sort-Object);foreach($name in $row.names){Visit (Join-Path $p $name) ($depth+1)}}else{$paths.Add($p);$row.bytes=[long]$item.Length;$script:treeBytes+=$row.bytes;Need ($row.bytes-gt0-and$row.bytes-le2147483648-and$script:treeBytes-le4294967296);$row.sha256=$h.Digest($row.bytes)}
 }
 Visit $payload 0
 # Claim directories deepest first, after opening children. An exclusive parent
 # prevents GetLongPathName from admitting its own child handles on Windows.
 for($i=$nodes.Count-1;$i-ge0;$i--){$row=$nodes[$i];if($row.directory){$row.handle.Current();$row.handle.Dispose();$replacement=Hold ($payload+$row.relative) $true $true $false;Need ($replacement.Identity-ceq$row.identity-and$replacement.SecuritySha256-ceq$row.securitySha256-and[AglitHostProjectionStamp]::Read($replacement.Handle)-ceq$row.nativeStamp);$row.handle=$replacement;Need ((@($replacement.Names()|Sort-Object)-join"`0")-ceq(@($row.names)-join"`0"))}}
 $manifest=@($nodes|ForEach-Object{[ordered]@{relative=$_.relative;directory=$_.directory;identity=$_.identity;securitySha256=$_.securitySha256;nativeStamp=$_.nativeStamp;bytes=$_.bytes;sha256=$_.sha256;names=@($_.names)}})
 return [PSCustomObject]@{nodes=$nodes;paths=$paths;manifest=$manifest;bytes=$script:treeBytes}
}
try{
 foreach($s in $r.sourceFiles){$h=Hold $s.path $false $false $true;Need ($h.Digest((Get-Item -LiteralPath $s.path).Length)-ceq$s.sha256)}
 $stage='projection-admission'
 $capsule=Hold $r.capsule $true $false $true;$projection=Hold $r.projection $true $false $true
 $original=Read (Join-Path $r.capsule 'projection.json');Need ([AglitPublicationRetirement]::Hash($original)-ceq$r.projectionSha256);$record=[Text.Encoding]::UTF8.GetString($original)|ConvertFrom-Json
 Need ($record.projectionRoot-ceq$r.projection-and$record.producer.pid-eq$r.requesterPid-and$record.producer.birth-ceq$r.owner.birth-and$projection.Ino-ceq$record.projectionIdentity[1]-and$projection.BirthNs-ceq$record.projectionIdentity[5])
 $stage='writer-type';Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.types[1])))
 $writer=Join-Path $r.capsule 'original-writer';$payload=Join-Path $r.projection 'node_modules'
 if($r.mode-ceq'run'){
  $stage='writer-admission';$writerHeld=Hold $writer $true $false $true;$program=Hold $r.command $false $false $false
  $originalPayload=Hold $payload $true $false $true;$payloadIdentity=$originalPayload.Identity;$payloadSecurity=$originalPayload.SecuritySha256
  Need ($r.command-ieq$owner.image-and$r.cwd-ceq$r.projection-and@($r.args).Count-le64)
  $environment=New-Object 'Collections.Generic.Dictionary[string,string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach($p in $r.environment.PSObject.Properties){Need ($p.Value-is[string]);$environment.Add($p.Name,$p.Value)}
  $stage='writer-job';$result=[AglitWindowsPackageBuildJob]::Run($r.command,[string[]]$r.args,$r.cwd,$writer,$environment,$r.requesterPid,[long]$owner.birth,$record.jobId,$r.projectionSha256)
  Need ($result.JobEmptyVerified-and$result.AssignedBeforeResume)
  $child=Read (Join-Path $writer 'windows-build-job-child.json')
  $originalPayload.Current();$originalPayload.Dispose();$payloadSealSha256=$null
  if($result.CompletionReason-ceq'command-failure'){
   try{$tree=CaptureTree $payload;Need ($tree.nodes[0].handle.Identity-ceq$payloadIdentity-and$tree.nodes[0].handle.SecuritySha256-ceq$payloadSecurity)
    $seal=[ordered]@{kind='aglit-host-projection-writer-payload-v1';projectionSha256=$r.projectionSha256;nodes=@($tree.manifest);bytes=$tree.bytes}
    WriteRecord (Join-Path $writer 'payload-seal.json') $seal;$payloadSealSha256=[AglitPublicationRetirement]::Hash((Read (Join-Path $writer 'payload-seal.json')))
   }catch{$payloadSealSha256=$null}
  }
  $completion=[ordered]@{kind='aglit-host-projection-owned-writer-v1';projectionSha256=$r.projectionSha256;projectionIdentity=$projection.Identity;projectionSecuritySha256=$projection.SecuritySha256;payloadSealSha256=$payloadSealSha256;sourceFiles=@($r.sourceFiles);owner=$owner;childSha256=[AglitPublicationRetirement]::Hash($child);exitCode=[long]$result.ExitCode;reason=$result.CompletionReason;jobEmptyVerified=$true;assignedBeforeResume=$true;forcedHelpers=$result.HelpersTerminationRequested}
  WriteRecord (Join-Path $writer 'complete.json') $completion
  @{kind='aglit-host-projection-native-result-v1';mode='run';projectionSha256=$r.projectionSha256;exitCode=[long]$result.ExitCode;reason=$result.CompletionReason;jobEmptyVerified=$true;assignedBeforeResume=$true;forcedHelpers=$result.HelpersTerminationRequested;payloadSealed=($null-ne$payloadSealSha256);stdout=[Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $writer 'windows-build.stdout')));stderr=[Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $writer 'windows-build.stderr')))}|ConvertTo-Json -Depth 10 -Compress
 }else{
  $stage='retirement-admission';$completionBytes=Read (Join-Path $writer 'complete.json');$completion=[Text.Encoding]::UTF8.GetString($completionBytes)|ConvertFrom-Json
  Closed $completion 'assignedBeforeResume,childSha256,exitCode,forcedHelpers,jobEmptyVerified,kind,owner,payloadSealSha256,projectionIdentity,projectionSecuritySha256,projectionSha256,reason,sourceFiles'
  Need ($completion.kind-ceq'aglit-host-projection-owned-writer-v1')
  Need ($completion.projectionSha256-ceq$r.projectionSha256-and$completion.projectionIdentity-ceq$projection.Identity-and$completion.projectionSecuritySha256-ceq$projection.SecuritySha256-and$completion.owner.pid-eq$owner.pid-and$completion.owner.birth-ceq$owner.birth-and$completion.jobEmptyVerified-eq$true-and$completion.assignedBeforeResume-eq$true-and$completion.reason-ceq'command-failure'-and$completion.exitCode-gt0-and$completion.forcedHelpers-eq$false)
  Need (($completion.sourceFiles|ConvertTo-Json -Depth 10 -Compress)-ceq($r.sourceFiles|ConvertTo-Json -Depth 10 -Compress))
  $sealBytes=Read (Join-Path $writer 'payload-seal.json');Need ([AglitPublicationRetirement]::Hash($sealBytes)-ceq$completion.payloadSealSha256);$seal=[Text.Encoding]::UTF8.GetString($sealBytes)|ConvertFrom-Json
  Closed $seal 'bytes,kind,nodes,projectionSha256';Need ($seal.kind-ceq'aglit-host-projection-writer-payload-v1')
  $intent=Read (Join-Path $r.capsule 'retirement-intent.json');Need ([AglitPublicationRetirement]::Hash($intent)-ceq$r.intentSha256)
  $claim=[Text.Encoding]::UTF8.GetString($intent)|ConvertFrom-Json;Need ($claim.projectionSha256-ceq$r.projectionSha256-and$claim.owner.pid-eq$r.requesterPid-and$claim.owner.birth-ceq$r.owner.birth-and$claim.writerSha256-ceq[AglitPublicationRetirement]::Hash($completionBytes))
  Closed $claim 'completion,createdAt,kind,owner,projectionSha256,writerSha256';Need ($claim.kind-ceq'aglit-host-projection-retirement-intent-v1')
  $paths=@($seal.nodes|Where-Object{-not$_.directory}|ForEach-Object{$p=$payload+$_.relative;Need ($_.relative.StartsWith('\')-and-not$_.relative.Contains('..'));$p})
  for($i=0;$i-lt$paths.Count;$i+=5){$last=[Math]::Min($i+4,$paths.Count-1);[AglitPublicationRetirement]::ObserveRestartManagerUse([string[]]@($paths[$i..$last]),$r.requesterPid,[long]$owner.birth)}
  $stage='retirement-claim';$tree=CaptureTree $payload;$nodes=$tree.nodes
  Need ($seal.projectionSha256-ceq$r.projectionSha256-and$seal.bytes-eq$tree.bytes-and($seal.nodes|ConvertTo-Json -Depth 20 -Compress)-ceq($tree.manifest|ConvertTo-Json -Depth 20 -Compress))
  foreach($row in $nodes){$row.handle.Current();if($row.directory){Need ((@($row.handle.Names()|Sort-Object)-join"`0")-ceq(@($row.names)-join"`0"))}}
  WriteRecord (Join-Path $r.capsule 'native-claim.json') ([ordered]@{kind='aglit-host-projection-native-claim-v1';projectionSha256=$r.projectionSha256;intentSha256=$r.intentSha256;writerSha256=[AglitPublicationRetirement]::Hash($completionBytes);nodes=@($tree.manifest);bytes=$tree.bytes})
  $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($payload));$before=$drive.AvailableFreeSpace
  $stage='kernel-disposition';for($i=$nodes.Count-1;$i-ge0;$i--){$h=$nodes[$i].handle;$h.Disposition();$h.Dispose()}
  Need (-not(Test-Path -LiteralPath $payload));$after=$drive.AvailableFreeSpace
  $done=[ordered]@{kind='aglit-host-projection-native-result-v1';mode='retire';projectionSha256=$r.projectionSha256;disposition='retired';payloadBytes=$tree.bytes;freeBytesBefore=$before;freeBytesAfter=$after;netFreeBytes=$after-$before;jobEmptyVerified=$true;assignedBeforeResume=$true;kernelDispositionVerified=$true}
  WriteRecord (Join-Path $r.capsule 'retirement-complete.json') $done;$done|ConvertTo-Json -Depth 10 -Compress
 }
}finally{foreach($h in $held){$h.Dispose()}}
