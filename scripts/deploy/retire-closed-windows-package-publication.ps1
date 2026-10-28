# Captured by the reviewed original-principal retirement entry. Never elevates,
# terminates processes, follows links, or deletes original build/evidence files.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$script:phase='request'
trap {[Console]::Error.WriteLine('windows-closed-copy-unavailable;phase='+$script:phase);exit 1}
if(![Environment]::Is64BitProcess -or [Environment]::OSVersion.Platform-ne[PlatformID]::Win32NT){throw 'platform'}
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
$PSModuleAutoLoadingPreference='None'
Import-Module (Join-Path $env:PSModulePath 'Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -Global -ErrorAction Stop
Import-Module (Join-Path $env:PSModulePath 'Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1') -Global -ErrorAction Stop
Import-Module (Join-Path $env:PSModulePath 'CimCmdlets\CimCmdlets.psd1') -Global -ErrorAction Stop
$raw=[Console]::In.ReadToEnd();if($raw.Length-lt1-or$raw.Length-gt131072){throw 'request'}
$r=$raw|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',')-cne'expectedHost,mode,node,operation,operationSha256,requesterPid,sourceFiles,stageId,toolingRoot,typeSource'){throw 'request'}
if($r.mode-cnotin@('inspect','apply','fresh','inspect-missing','reconcile-missing','recheck-missing','inspect-orphaned','apply-orphaned')-or$r.requesterPid-isnot[int]-or$r.requesterPid-le1-or$r.stageId-cnotmatch'^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'-or$r.operationSha256-cnotmatch'^[a-f0-9]{64}$'){throw 'request'}
$script:orphaned=$r.mode-cin@('inspect-orphaned','apply-orphaned')
$script:phase='compilation'
$type=[Convert]::FromBase64String($r.typeSource);if($type.Length-lt1-or$type.Length-gt32768){throw 'type'}
Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString($type))
function Need($v){[AglitPublicationRetirement]::Need([bool]$v)}
function Closed($v,[string[]]$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join ',')-ceq(@($keys|Sort-Object)-join ','))}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$held=[Collections.Generic.List[IDisposable]]::new()
function Hold([string]$p,[bool]$directory,[bool]$exclusive,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($p,$sid,$directory,$exclusive,$private);$held.Add($h);return $h}
# fs.mkdtemp inherits the held private workspace's two original ACL entries.
# Admit only that exact inherited form, without rewriting old metadata.
function Need-InheritedPointerPrivacy([string]$path,$policy){
 $script:phase='pointer-acl-open';$who=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=[IO.Directory]::GetAccessControl($path)
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 $script:phase='pointer-acl-scope';Need ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value-ceq$who-and$acl.AreAccessRulesProtected-eq$policy.protected-and$rules.Count-eq$policy.rules)
 $script:phase='pointer-acl-trustees';Need ((@($rules.IdentityReference.Value|Sort-Object)-join ',')-ceq(@($who,$policy.systemSid|Sort-Object)-join ','))
 $script:phase='pointer-acl-rules';foreach($rule in $rules){Need ($rule.IsInherited-eq$policy.inherited-and$rule.AccessControlType-eq[Security.AccessControl.AccessControlType]::Allow-and[long]$rule.FileSystemRights-eq$policy.rights-and$rule.PropagationFlags-eq[Security.AccessControl.PropagationFlags]::None-and$rule.InheritanceFlags-eq([Security.AccessControl.InheritanceFlags]::ContainerInherit-bor[Security.AccessControl.InheritanceFlags]::ObjectInherit))}
}
function Parents([string]$p){$parent=[IO.Path]::GetDirectoryName($p);while($parent-and$parent-ine[IO.Path]::GetPathRoot($parent)){$null=Hold $parent $true $false $false;$parent=[IO.Path]::GetDirectoryName($parent)}}
function Read-Bounded([string]$p){$h=Hold $p $false $false $true;$b=[IO.File]::ReadAllBytes($p);Need ($b.Length-gt0-and$b.Length-le65536-and$h.Digest($b.Length)-ceq[AglitPublicationRetirement]::Hash($b));return ,$b}
function Json-Bytes($v){return [Text.UTF8Encoding]::new($false,$true).GetBytes(($v|ConvertTo-Json -Depth 32 -Compress)+"`n")}
function Absent([string]$p){try{$null=[IO.File]::GetAttributes($p);return $false}catch [IO.FileNotFoundException]{return $true}catch [IO.DirectoryNotFoundException]{return $true}}
function Write-New([string]$p,[byte[]]$b){Need ($b.Length-gt0-and$b.Length-le65536);$s=[IO.FileStream]::new($p,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough);try{$s.Write($b,0,$b.Length);$s.Flush($true)}finally{$s.Dispose()};Need ([AglitPublicationRetirement]::Hash((Read-Bounded $p))-ceq[AglitPublicationRetirement]::Hash($b))}
function Current {foreach($h in $held){if(!$h.Handle.IsClosed){$h.Current()}};Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth);if($script:orphaned){Need (Absent $op.originalDirectory)}}
function Missing-Paths($paths){
 $ancestors=@();$seen=@{}
 foreach($p in $paths){
  [AglitPublicationRetirement]::Canonical($p);Need (Absent $p)
  $parent=[IO.Path]::GetDirectoryName($p)
  while(Absent $parent){$parent=[IO.Path]::GetDirectoryName($parent);Need (![string]::IsNullOrEmpty($parent))}
  Need ($parent-ine[IO.Path]::GetPathRoot($parent))
  if(!$seen.ContainsKey($parent)){Parents $parent;$h=Hold $parent $true $false $false;Need ($h.Volume-ceq$toolRoot.Volume);$seen[$parent]=$true;$ancestors+=@([ordered]@{path=$parent;identity=$h.Identity;securitySha256=$h.SecuritySha256})}
 }
 foreach($p in $paths){Need (Absent $p)};Current
 return ,$ancestors
}
function Census {
 $session=[AglitPublicationRetirement]::Session($r.requesterPid);$scope='sid-identified-all-sessions'
 try{$observed=[AglitPublicationRetirement]::SidRows($true,$session)}catch{if($_.Exception.InnerException-isnot[ComponentModel.Win32Exception]-or$_.Exception.InnerException.NativeErrorCode-ne5){throw};$observed=[AglitPublicationRetirement]::SidRows($false,$session);$scope='current-original-session'}
 $rows=@(Get-CimInstance Win32_Process -OperationTimeoutSec 10);Need ($rows.Count-gt0-and$rows.Count-le4096)
 $byPid=@{};foreach($row in $rows){Need (!$byPid.ContainsKey([int]$row.ProcessId));$byPid[[int]$row.ProcessId]=$row}
 $aliases=@($op.workspace);if([IO.Directory]::Exists($op.workspace)){$aliases+=[AglitPublicationRetirement]::Alias($op.workspace)}
 $unknown=0;$argvUnavailable=0;$seenSelf=$false;$seenOwner=$false
 foreach($seen in $observed){if(!$seen.sid){$unknown++;continue};if($seen.sid-cne$sid){continue};$seenSelf=$seenSelf-or$seen.pid-eq$PID;$seenOwner=$seenOwner-or$seen.pid-eq$r.requesterPid;if($seen.pid-cin@($PID,$r.requesterPid)){continue};if(!$byPid.ContainsKey([int]$seen.pid)){Need ([AglitPublicationRetirement]::ExitedOrAbsent([int]$seen.pid));continue};$row=$byPid[[int]$seen.pid];try{$p=[AglitPublicationRetirement]::Process([int]$seen.pid)}catch{if([AglitPublicationRetirement]::ExitedOrAbsent([int]$seen.pid)){continue};throw};Need ($p.sid-ceq$sid-and[AglitPublicationRetirement]::Session([int]$seen.pid)-eq$seen.session);if(!$row.CommandLine){$argvUnavailable++}else{Need ($row.CommandLine-is[string]-and$row.CommandLine.Length-le32767)};foreach($alias in $aliases){Need ($p.image.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0);if($row.ExecutablePath){Need ($row.ExecutablePath.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0)};if($row.CommandLine){Need ($row.CommandLine.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0)}}}
 Need ($seenSelf-and$seenOwner)
 $script:observation=[ordered]@{scope=$scope;unknownSidRows=$unknown;argvUnavailable=$argvUnavailable;globalProcessCompletenessClaimed=$false;restartManagerIsSupplementary=$true;perFileKernelDispositionIsAuthoritative=$true}
}
try {
 $script:phase='parent';$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5;$owner=[AglitPublicationRetirement]::Process($r.requesterPid)
 Need ($self.ParentProcessId-eq$r.requesterPid-and$owner.sid-ceq$sid-and$owner.image-ieq$r.node)
 $image=Hold $r.node $false $false $false;$imageSha=$image.Digest((Get-Item -LiteralPath $r.node).Length)
 Closed $r.expectedHost @('sid','hardwareUuid');Need ($sid-ceq$r.expectedHost.sid)
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID;Need ($hardware-ieq$r.expectedHost.hardwareUuid)
 $script:phase='source';Parents $r.toolingRoot;$toolRoot=Hold $r.toolingRoot $true $false $false
 Need ($r.sourceFiles-is[array]-and$r.sourceFiles.Count-ge4-and$r.sourceFiles.Count-le32)
 foreach($q in $r.sourceFiles){Closed $q @('path','sha256');Need ($q.sha256-cmatch'^[a-f0-9]{64}$'-and[IO.Path]::GetDirectoryName($q.path)-ieq(Join-Path $r.toolingRoot 'scripts\deploy'));$h=Hold $q.path $false $false $false;Need ($h.Digest((Get-Item -LiteralPath $q.path).Length)-ceq$q.sha256)}
 $script:phase='operation';$capsule=Join-Path ([Environment]::GetFolderPath('UserProfile')) ('.aglit-ai\release-artifacts\.package-publication-staging\'+$r.stageId)
 Need ($r.operation-ieq(Join-Path $capsule 'operation.json'));Parents $capsule
 $root=Hold ([IO.Path]::GetDirectoryName($capsule)) $true $false $true;$cap=Hold $capsule $true $false $true
 $opBytes=Read-Bounded $r.operation;Need ([AglitPublicationRetirement]::Hash($opBytes)-ceq$r.operationSha256)
 $op=[Text.UTF8Encoding]::new($false,$true).GetString($opBytes)|ConvertFrom-Json
 Need ($op.kind-ceq'aglit-package-publication-stage-v1'-and$op.id-ceq$r.stageId-and$op.platform-ceq'win'-and$op.nativeDescendantClosureVerified-eq$false)
 Need ($op.workspace-ieq(Join-Path $op.sourceRoot ('release\github-stage-'+$r.stageId))-and$op.output-ieq(Join-Path $op.workspace 'artifacts')-and$op.originalDirectory-ine$op.output)
 foreach($leaf in @('delete-intent.json','deletion.jsonl','completion.json')){Need (![IO.File]::Exists((Join-Path $capsule $leaf)))}
 if($r.mode-cin@('inspect-missing','reconcile-missing','recheck-missing')){
  $script:phase='identity';Need ($op.state-cin$(if($r.mode-ceq'recheck-missing'){@('attention','cleanup-deferred','reservation-reconciled')}else{@('attention','cleanup-deferred')}))
  $paths=[ordered]@{sourceRoot=$op.sourceRoot;workspace=$op.workspace;output=$op.output;originalDirectory=$op.originalDirectory}
  $ancestors=Missing-Paths @($paths.Values)
  $script:phase='owner'
  if($op.windowsRetirement){$old=$op.windowsRetirement.profile;Need ($old.ownerSid-ceq$sid-and$old.hardwareUuid-ieq$hardware-and$old.volume-ceq$toolRoot.Volume);Need ([AglitPublicationRetirement]::Closed([int]$op.owner.pid,[long]$old.ownerBirth))}else{Need ([AglitPublicationRetirement]::ExitedOrAbsent([int]$op.owner.pid))}
  foreach($child in $op.nativeChildren){Need ([AglitPublicationRetirement]::ExitedOrAbsent([int]$child.pid))}
  foreach($p in $paths.Values){Need (Absent $p)};Current
  $answer=[ordered]@{nativePid=$PID;handlesClosed=$true;stageId=$r.stageId;operationSha256=$r.operationSha256;registeredNamespaceAbsent=$true;logicalBytesUnlinked=0}
  if($r.mode-cne'recheck-missing'){
   foreach($leaf in @('operation-before-reconciliation.json','reconciliation-intent.json','reconciliation.json')){Need (Absent (Join-Path $capsule $leaf))}
  }
  if($r.mode-ceq'reconcile-missing'){
   $script:phase='intent';Write-New (Join-Path $capsule 'operation-before-reconciliation.json') $opBytes
   Write-New (Join-Path $capsule 'reconciliation-intent.json') (Json-Bytes ([ordered]@{kind='aglit-windows-stage-reconciliation-intent-v1';id=$r.stageId;operationSha256=$r.operationSha256;paths=$paths}))
   foreach($p in $paths.Values){Need (Absent $p)};Current
   $script:phase='completion';$receipt=[ordered]@{kind='aglit-windows-stage-reservation-reconciled-v1';id=$r.stageId;policy='registered-windows-stage-paths-absent-v1';originalOperationSha256=$r.operationSha256;paths=$paths;ancestors=@($ancestors);host=[ordered]@{sid=$sid;hardwareUuid=$hardware};reservationReleasedBytes=$op.reservedBytes;registeredNamespaceAbsent=$true;logicalBytesUnlinked=0;uniqueReclaimedBytes=$null;originalObjectsVerified=$false;globalObjectAbsenceVerified=$false;historicalDescendantClosureVerified=$false;publicationClaimed=$false;completedAt=[DateTimeOffset]::UtcNow.ToString('o')}
   $b=Json-Bytes $receipt;Write-New (Join-Path $capsule 'reconciliation.json') $b
   foreach($p in $paths.Values){Need (Absent $p)};Current
   $answer.reconciliationSha256=[AglitPublicationRetirement]::Hash($b)
  }
 }else{
 $script:phase='identity';Parents $op.sourceRoot;$source=Hold $op.sourceRoot $true $false $false
 Need ($source.Volume-ceq$toolRoot.Volume)
 $original=$null;$originalAbsence=@()
 if($script:orphaned){Need ($op.state-cin@('staging','attention','cleanup-deferred')-and$op.windowsRetirement-and$op.workspaceIdentity-and$op.outputIdentity);Need ([IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($op.originalDirectory))-ieq(Join-Path $op.sourceRoot 'release'));$originalAbsence=Missing-Paths @($op.originalDirectory)}else{Parents $op.originalDirectory;$original=Hold $op.originalDirectory $true $false $false;Need ($original.Volume-ceq$source.Volume)}
 Need ($source.Ino-ceq$op.sourceIdentity[1]-and$source.BirthNs-ceq$op.sourceIdentity[5])
 $workspace=$null;$output=$null
 if(!(Absent $op.workspace)){$workspace=Hold $op.workspace $true $false $true;Need ($workspace.Volume-ceq$source.Volume);if($op.workspaceIdentity){Need ($workspace.Ino-ceq$op.workspaceIdentity[1]-and$workspace.BirthNs-ceq$op.workspaceIdentity[5])};if(!(Absent $op.output)){$output=Hold $op.output $true $false $true;Need ($output.Volume-ceq$source.Volume);if($op.outputIdentity){Need ($output.Ino-ceq$op.outputIdentity[1]-and$output.BirthNs-ceq$op.outputIdentity[5])}}}
 $script:phase='owner'
 if($op.windowsRetirement){$old=$op.windowsRetirement.profile;Need ($old.ownerSid-ceq$sid-and$old.ownerImage-ieq$r.node-and$old.ownerImageSha256-ceq$imageSha-and$old.hardwareUuid-ieq$hardware-and$old.volume-ceq$source.Volume-and$old.sourceIdentity-ceq$source.Identity-and$old.sourceSecurity-ceq$source.SecuritySha256-and$old.ownerSession-eq[AglitPublicationRetirement]::Session($r.requesterPid));if(!$script:orphaned){Need ($old.originalIdentity-ceq$original.Identity)};if($workspace){Need ($old.workspaceIdentity-ceq$workspace.Identity)};if($output){Need ($old.outputIdentity-ceq$output.Identity)}}
 if($r.mode-ceq'fresh'){Need ($op.owner.pid-eq$r.requesterPid-and$op.state-ceq'attention'-and$op.windowsRetirement.profile.ownerBirth-ceq$owner.birth)}elseif($op.windowsRetirement){Need ([AglitPublicationRetirement]::Closed([int]$op.owner.pid,[long]$op.windowsRetirement.profile.ownerBirth))}else{Need ([AglitPublicationRetirement]::ExitedOrAbsent([int]$op.owner.pid))}
 foreach($child in $op.nativeChildren){Need ([AglitPublicationRetirement]::ExitedOrAbsent([int]$child.pid))}
 $script:phase='census';Census
 $script:phase='assets';$assets=if($op.assets){@($op.assets)}else{@($op.originalAssets)};Need ($assets.Count-cin@(3,5))
 $names=@($assets|ForEach-Object{$_.name});$present=if($output){@($output.Names())}else{@()}
 # Partial payload sets and unknown names preserve every remaining copy.
 Need ($present.Count-eq0-or(@($present|Sort-Object)-join "`n")-ceq(@($names|Sort-Object)-join "`n"))
 if($script:orphaned){Need ($present.Count-eq$names.Count)}
 if($workspace){
  $allowed=@('artifacts','publication-input.json','publication-authority.json','publication-verification-result.json','publication-writer-result.json','publication-verification-child.json','publication-child.json','timing-summary.json','timings.jsonl')
  # The normal publisher retains one small pointer directory after upload. Keep
  # it and its exact public manifest held; only the copied payload is retired.
  $schemaPath=Join-Path $r.toolingRoot 'scripts\deploy\retire-closed-windows-package-publication.schema.json'
  $definition=[IO.File]::ReadAllText($schemaPath)|ConvertFrom-Json;$pointerPolicy=$definition.'$defs'.publishedPlatformPointer;$pointers=0
  foreach($name in $workspace.Names()){
   # Retain the normal resume/failure records as held private evidence, never
   # as retirement authority or members of the copied-payload deletion set.
   if($name-cin@('publication-resume-proof.json','publication-writer-failure.json')){$null=Read-Bounded (Join-Path $op.workspace $name);continue}
   if($name-cin$allowed){continue}
   Need ($op.state-ceq'cleanup-deferred'-and$op.publication.published-eq$true-and$name-cmatch$pointerPolicy.directoryPattern)
   $pointers++;Need ($pointers-le$pointerPolicy.maximumDirectories)
   $script:phase='assets-pointer-directory';$pointerPath=Join-Path $op.workspace $name;$pointer=Hold $pointerPath $true $false $false;$script:phase='assets-pointer-privacy';Need-InheritedPointerPrivacy $pointerPath $pointerPolicy.directoryAcl
   $script:phase='assets-pointer-inventory';Need ((@($pointer.Names())-join ',')-ceq$pointerPolicy.file)
   $binding=@($op.assets|Where-Object {$_.name-ceq$pointerPolicy.file});Need ($binding.Count-eq1-and$binding[0].size-gt0-and$binding[0].size-le65536)
   $script:phase='assets-pointer-file';$pointerFile=Hold (Join-Path $pointerPath $pointerPolicy.file) $false $false $true;Need ($pointerFile.Digest($binding[0].size)-ceq$binding[0].sha256)
  }
 }
 $script:phase='assets-originals';if(!$script:orphaned){for($n=0;$n-lt3;$n++){$asset=$op.originalAssets[$n];$h=Hold (Join-Path $op.originalDirectory $asset.name) $false $false $false;Need ($h.Digest($asset.size)-ceq$asset.sha256)}}
 $copies=[Collections.Generic.List[object]]::new();$deleted=@();$total=[long]0
 if($present.Count-gt0){$paths=@($assets|ForEach-Object{Join-Path $op.output $_.name});[AglitPublicationRetirement]::ObserveRestartManagerUse($paths,$PID,[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToFileTimeUtc())
  $script:phase='exclusive';foreach($asset in $assets){$h=Hold (Join-Path $op.output $asset.name) $false $true $true;Need ($h.Digest($asset.size)-ceq$asset.sha256);if($op.outputFiles){$binding=@($op.outputFiles|Where-Object{$_.name-ceq$asset.name});Need ($binding.Count-eq1-and$h.Ino-ceq$binding[0].identity[1]-and$h.BirthNs-ceq$binding[0].identity[7])};$copies.Add($h);$deleted+=$asset.name;$total+=$asset.size}}
 # Hold the exact parents exclusively only after every child has been admitted.
 if($output){$prior=@($output.Identity,$output.SecuritySha256);$output.Dispose();$output=Hold $op.output $true $true $true;Need ($output.Identity-ceq$prior[0]-and$output.SecuritySha256-ceq$prior[1]);Need ((@($output.Names()|Sort-Object)-join "`n")-ceq(@($present|Sort-Object)-join "`n"))}
 if($workspace){$prior=@($workspace.Identity,$workspace.SecuritySha256);$workspace.Dispose();$workspace=Hold $op.workspace $true $true $true;Need ($workspace.Identity-ceq$prior[0]-and$workspace.SecuritySha256-ceq$prior[1])}
 Census;Current
 $answer=[ordered]@{nativePid=$PID;handlesClosed=$true;stageId=$r.stageId;operationSha256=$r.operationSha256;eligible=$true;copiedFiles=$present.Count;originalFilesVerified=$(if($script:orphaned){0}else{3});originalBuildMutationPerformed=$false;historicalDescendantClosureVerified=$false}
 if($script:orphaned){$answer.originalBuildAbsenceVerified=$true}
 if($r.mode-cnotin@('inspect','inspect-orphaned')){
  $retirementPolicy=if($script:orphaned){'closed-windows-copy-original-build-absent-v1'}else{'closed-original-windows-copy-v1'}
  $script:phase='intent';Current;$intent=[ordered]@{kind='aglit-windows-publication-stage-delete-v1';id=$r.stageId;policy=$retirementPolicy;operationSha256=$r.operationSha256;ownerSid=$sid;hardwareUuid=$hardware;files=$assets;deletedNames=$deleted;nativeDescendantClosureVerified=$false}
  Write-New (Join-Path $capsule 'delete-intent.json') (Json-Bytes $intent)
  $journal=[IO.FileStream]::new((Join-Path $capsule 'deletion.jsonl'),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough)
  try{for($n=0;$n-lt$copies.Count;$n++){Census;Current;$script:phase='disposition';$h=$copies[$n];$h.Disposition();$h.Dispose();$b=Json-Bytes ([ordered]@{name=$assets[$n].name;sha256=$assets[$n].sha256;size=$assets[$n].size;identity=$h.Identity;disposition='unlinked'});$journal.Write($b,0,$b.Length);$journal.Flush($true)}}finally{$journal.Dispose()}
  if($output){Need ($output.Names().Count-eq0);Census;Current;$output.Disposition();$output.Dispose()}
  Need (Absent $op.output)
  $script:phase='completion';Current;$completion=[ordered]@{kind='aglit-package-publication-stage-complete-v1';id=$r.stageId;policy=$retirementPolicy;originalOperationSha256=$r.operationSha256;terminalCopyRetirement=$true;deletedNames=$deleted;logicalBytesUnlinked=$total;uniqueReclaimedBytes=$null;originalFilesVerified=$(if($script:orphaned){0}else{3});originalBuildRetained=(!$script:orphaned);nativeStageReferenceClosureVerified=$true;nativeDescendantClosureVerified=$false;processObservation=$script:observation;completedAt=[DateTimeOffset]::UtcNow.ToString('o')}
  if($script:orphaned){$completion.originalBuildAbsenceVerified=$true;$completion.originalAbsenceAnchors=@($originalAbsence)}
  $b=Json-Bytes $completion;Write-New (Join-Path $capsule 'completion.json') $b;$answer.removed=$true;$answer.completionSha256=[AglitPublicationRetirement]::Hash($b)
 }
 }
}finally{foreach($h in $held){$h.Dispose()}}
[Console]::WriteLine(($answer|ConvertTo-Json -Depth 20 -Compress))
