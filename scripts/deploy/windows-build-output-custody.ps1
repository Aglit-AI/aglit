# Original producer only. Native read handles are retained through witness/seal
# creation. This program never calls Disposition, changes ACLs or closes a child.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
trap {[Console]::Error.WriteLine('windows-build-output-custody-unavailable');exit 1}
if(![Environment]::Is64BitProcess-or[Environment]::OSVersion.Platform-ne[PlatformID]::Win32NT){throw 'platform'}
$raw=[Console]::In.ReadToEnd();if($raw.Length-lt1-or$raw.Length-gt262144){throw 'request'}
$r=$raw|ConvertFrom-Json
Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.typeSource)))
function Need($v){[AglitPublicationRetirement]::Need([bool]$v)}
function Closed($v,[string[]]$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join','))}
Closed $r @('mode','typeSource','sourceFiles','requesterPid','node','capsule','expectedOwner','expectedNode','origin','job','controls','built','operationSha256','builtReceiptSha256')
Need ($r.mode-cin@('preflight','seal')-and$r.requesterPid-is[int]-and$r.requesterPid-gt1)
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
Import-Module (Join-Path $env:PSModulePath 'CimCmdlets\CimCmdlets.psd1') -ErrorAction Stop
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$owner=[AglitPublicationRetirement]::Process($r.requesterPid)
Need ($self.ParentProcessId-eq$r.requesterPid-and$owner.sid-ceq$sid-and$owner.image-ieq$r.node)
if($r.mode-ceq'seal'){
 Closed $r.expectedOwner @('pid','birth','sid','image')
 Need ($owner.pid-eq$r.expectedOwner.pid-and$owner.birth-ceq$r.expectedOwner.birth-and$owner.sid-ceq$r.expectedOwner.sid-and$owner.image-ceq$r.expectedOwner.image)
}
$held=[Collections.Generic.List[IDisposable]]::new()
function Hold([string]$p,[bool]$directory,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($p,$sid,$directory,$false,$private);$held.Add($h);return $h}
function Native($h){return [ordered]@{path=$h.Path;identity=$h.Identity;ino=$h.Ino;birthNs=$h.BirthNs;volume=$h.Volume;securitySha256=$h.SecuritySha256}}
function Bytes($v){return [Text.UTF8Encoding]::new($false).GetBytes(($v|ConvertTo-Json -Depth 30 -Compress)+"`n")}
function Write-Original([string]$name,[byte[]]$bytes){
 $p=Join-Path $r.capsule $name
 $s=[IO.File]::Open($p,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$s.Write($bytes,0,$bytes.Length);$s.Flush($true)}finally{$s.Dispose()}
 $h=Hold $p $false $true;Need ($h.Digest($bytes.Length)-ceq[AglitPublicationRetirement]::Hash($bytes))
 return [AglitPublicationRetirement]::Hash($bytes)
}
try{
 $capsule=Hold $r.capsule $true $true
 $image=Hold $r.node $false $false;$imageLength=(Get-Item -LiteralPath $r.node).Length;Need ($imageLength-gt0-and$imageLength-le268435456)
 $nodeImage=[ordered]@{native=(Native $image);bytes=$imageLength;sha256=$image.Digest($imageLength)}
 if($r.mode-ceq'seal'){Need (($nodeImage|ConvertTo-Json -Depth 10 -Compress)-ceq($r.expectedNode|ConvertTo-Json -Depth 10 -Compress))}
 Need (@($r.sourceFiles).Count-eq13-and@($r.controls).Count-eq$(if($r.mode-ceq'preflight'){1}else{6}))
 foreach($q in @($r.sourceFiles)+@($r.controls)){
  Closed $q @('path','sha256');Need ($q.sha256-cmatch'^[a-f0-9]{64}$')
  $h=Hold $q.path $false ($q.path.StartsWith($r.capsule+'\',[StringComparison]::OrdinalIgnoreCase))
  $length=(Get-Item -LiteralPath $q.path).Length;Need ($length-gt0-and$length-le1048576-and$h.Digest($length)-ceq$q.sha256)
 }
 $witnessSha=$null;$sealSha=$null
 if($r.mode-ceq'seal'){
  Need ($r.operationSha256-cmatch'^[a-f0-9]{64}$'-and$r.builtReceiptSha256-cmatch'^[a-f0-9]{64}$'-and$r.origin.sha256-cmatch'^[a-f0-9]{64}$')
  Closed $r.job @('completionSha256','childRecordSha256');Need ($r.job.completionSha256-cmatch'^[a-f0-9]{64}$'-and$r.job.childRecordSha256-cmatch'^[a-f0-9]{64}$')
  Need ($r.controls[4].path-ceq(Join-Path $r.capsule 'windows-build-job-complete.json')-and$r.controls[4].sha256-ceq$r.job.completionSha256-and$r.controls[5].path-ceq(Join-Path $r.capsule 'windows-build-job-child.json')-and$r.controls[5].sha256-ceq$r.job.childRecordSha256)
  $directory=Hold $r.built.directory $true $false
  Need (@($r.built.assets).Count-ge1-and@($r.built.assets).Count-le16)
  $assets=@();$names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach($asset in $r.built.assets){
   Closed $asset @('name','size','sha256');Need ($asset.name-is[string]-and[IO.Path]::GetFileName($asset.name)-ceq$asset.name-and$asset.name.Length-le256-and$names.Add($asset.name)-and$asset.size-gt0-and$asset.size-le2147483648-and$asset.sha256-cmatch'^[a-f0-9]{64}$')
   $h=Hold (Join-Path $r.built.directory $asset.name) $false $false
   Need ($h.Digest($asset.size)-ceq$asset.sha256)
   $assets+=[ordered]@{name=$asset.name;size=$asset.size;sha256=$asset.sha256;native=(Native $h)}
  }
  foreach($h in $held){$h.Current()};Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)
  $witness=[ordered]@{kind='aglit-original-windows-build-assets-v2';version=2;scope='declared-release-assets-only';originSha256=$r.origin.sha256;operationSha256=$r.operationSha256;builtReceiptSha256=$r.builtReceiptSha256;job=$r.job;owner=$owner;directory=(Native $directory);assets=$assets;sourceRetirementAuthorized=$false;nativeDescendantClosureVerified=$false}
  $witnessSha=Write-Original 'windows-output-witness.json' (Bytes $witness)
  foreach($h in $held){$h.Current()};Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)
  $seal=[ordered]@{kind='aglit-original-windows-build-assets-seal-v2';version=2;witnessSha256=$witnessSha;originSha256=$r.origin.sha256;operationSha256=$r.operationSha256;builtReceiptSha256=$r.builtReceiptSha256;sourceRetirementAuthorized=$false;nativeDescendantClosureVerified=$false}
  $sealSha=Write-Original 'windows-output-seal.json' (Bytes $seal)
 }
 foreach($h in $held){$h.Current()};Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)
 [Console]::Out.WriteLine(([ordered]@{kind='aglit-windows-build-custody-result-v1';nativePid=$PID;owner=$owner;nodeImage=$nodeImage;witnessSha256=$witnessSha;sealSha256=$sealSha}|ConvertTo-Json -Depth 10 -Compress))
}finally{foreach($h in $held){$h.Dispose()}}
