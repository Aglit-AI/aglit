$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
$held=[Collections.Generic.List[IDisposable]]::new()
$result=$null
$phase='request'
try {
 $text=[Console]::In.ReadToEnd()
 if($text.Length-lt1-or$text.Length-gt262144){throw 'request'}
 $r=$text|ConvertFrom-Json
 function Check($value){if(!$value){throw 'observation'}}
 function Closed($value,[string[]]$keys){Check ($null-ne$value-and(@($value.PSObject.Properties.Name|Sort-Object)-join ',')-ceq(@($keys|Sort-Object)-join ','))}
 Closed $r @('mode','stageId','operation','operationSha256','nativeBindingSha256','inspectionSource','toolingSha256','toolingRoot','sourceFiles','typeSource','custodyTypeSource','requesterPid','node','sealedInputSha256')
 Check ([Environment]::Is64BitProcess-and$r.mode-cin@('inspect','retain-inactive')-and$r.stageId-cmatch'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'-and$r.operationSha256-cmatch'^[a-f0-9]{64}$'-and$r.nativeBindingSha256-cmatch'^[a-f0-9]{64}$'-and$r.inspectionSource-cmatch'^[a-f0-9]{40}$'-and$r.toolingSha256-cmatch'^[a-f0-9]{64}$'-and$r.requesterPid-is[int]-and$r.requesterPid-gt1)
 $sealed=$null-ne$r.sealedInputSha256
 if($sealed){Check ($r.sealedInputSha256-is[string]-and$r.sealedInputSha256-cmatch'^[a-f0-9]{64}$')}
 $type=[Convert]::FromBase64String($r.typeSource)
 Check ($type.Length-gt0-and$type.Length-le65536-and[Convert]::ToBase64String($type)-ceq$r.typeSource)
 $phase='compilation';Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString($type))
 if($r.mode-ceq'retain-inactive'){$privateType=[Convert]::FromBase64String($r.custodyTypeSource);Check ($privateType.Length-gt0-and$privateType.Length-le65536-and[Convert]::ToBase64String($privateType)-ceq$r.custodyTypeSource);Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString($privateType))}else{Check ($null-eq$r.custodyTypeSource)}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 function Hold([string]$file,[bool]$directory,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($file,$sid,$directory,$false,$private);$held.Add($h);return $h}
 function Read-Private([string]$file){$h=Hold $file $false $true;$bytes=[IO.File]::ReadAllBytes($file);Check ($bytes.Length-gt0-and$bytes.Length-le65536-and$h.Digest($bytes.Length)-ceq[AglitPublicationRetirement]::Hash($bytes));return ,$bytes}
 $phase='parent';$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
 $parent=[AglitPublicationRetirement]::Process($r.requesterPid)
 Check ($self.ParentProcessId-eq$r.requesterPid-and$parent.sid-ceq$sid-and$parent.image-ieq$r.node)
 $parentRow=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.requesterPid) -OperationTimeoutSec 5
 $tokens=[AglitPublicationRetirement]::Arguments($parentRow.CommandLine)
 $scriptLeaf=if($r.mode-ceq'inspect'){'retire-closed-package-publication.cjs'}else{'record-inactive-windows-package-publication.cjs'};$argument=if($r.mode-ceq'inspect'){'--inspect'}else{'--record'}
 $length=if($r.mode-ceq'inspect'){4}else{6}
 Check ($tokens.Length-eq$length-and($tokens[0]-ieq$r.node-or$tokens[0]-cin@('node','node.exe'))-and[IO.Path]::GetFullPath($tokens[1])-ieq(Join-Path $r.toolingRoot ('scripts\deploy\'+$scriptLeaf))-and$tokens[2]-ceq$r.stageId-and$tokens[3]-ceq$argument)
 if($r.mode-ceq'retain-inactive'){Check ($tokens[4]-ceq'--operation-sha256'-and$tokens[5]-ceq$r.operationSha256)}
 $phase='operation';$capsule=Join-Path ([Environment]::GetFolderPath('UserProfile')) ('.aglit-ai\release-artifacts\.package-publication-staging\'+$r.stageId)
 Check ($r.operation-ieq(Join-Path $capsule 'operation.json'))
 $capsuleHeld=Hold $capsule $true $true
 $operationBytes=Read-Private $r.operation
 Check ([AglitPublicationRetirement]::Hash($operationBytes)-ceq$r.operationSha256)
 $o=[Text.UTF8Encoding]::new($false,$true).GetString($operationBytes)|ConvertFrom-Json
 Check ($o.id-ceq$r.stageId-and$o.platform-ceq'win'-and$o.state-ceq'attention'-and($sealed-or$o.nativeChildren.Count-eq0))
 $bindingBytes=[Text.UTF8Encoding]::new($false,$true).GetBytes(($o.windowsRetirement|ConvertTo-Json -Depth 12 -Compress)+"`n")
 Check ([AglitPublicationRetirement]::Hash($bindingBytes)-ceq$r.nativeBindingSha256)
 if($sealed){
  Check ($o.sourceRevision-ceq'2db2e7998be2055040c9897169f465597605d232'-and$o.requestedSource-ceq$o.sourceRevision-and$o.packageName-ceq'desktop-app'-and$o.tooling.'package-publication-owner.cjs'-ceq'962546acb2eb83d995903818457657d74405702fcd13746ddce90b218360032c'-and$o.nativeChildren.Count-eq1-and$o.assets.Count-eq5-and$o.outputFiles.Count-eq5)
  $failed=$o.nativeChildren[0];Closed $failed @('pid','status','signal','error','isolatedProcessGroup','groupAbsent')
  Check ($failed.pid-gt1-and$failed.status-eq1-and$null-eq$failed.signal-and$failed.error-eq$false-and$failed.isolatedProcessGroup-eq$false-and$failed.groupAbsent-eq$false)
 }elseif($r.mode-ceq'retain-inactive'){Check ($o.sourceRevision-ceq'c87f499301e57cbabcd27c3e500f09843101d4c4'-and$o.requestedSource-ceq$o.sourceRevision-and!(@($o.PSObject.Properties.Name)|Where-Object{$_-cin@('assets','outputFiles','publication','completionSha256','deleteIntentSha256')}))}
 $expected=$o.windowsRetirement.profile
 Check ($o.windowsRetirement.kind-ceq'aglit-windows-publication-retirement-binding-v1'-and$o.windowsRetirement.policy-ceq'fresh-original-publisher-v1'-and$o.windowsRetirement.stageId-ceq$r.stageId-and$expected.ownerSid-ceq$sid-and$expected.ownerPid-eq$o.owner.pid)
 $phase='identity';$hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID
 Check ($hardware-ieq$expected.hardwareUuid)
 $source=Hold $o.sourceRoot $true $false
 $original=Hold $o.originalDirectory $true $false
 Check ($o.workspace-ieq(Join-Path $o.sourceRoot ('release\github-stage-'+$r.stageId))-and$o.output-ieq(Join-Path $o.workspace 'artifacts'))
 $workspace=Hold $o.workspace $true $true
 $output=Hold $o.output $true $true
 Check ($source.Identity-ceq$expected.sourceIdentity-and$source.SecuritySha256-ceq$expected.sourceSecurity-and$source.Volume-ceq$expected.volume-and$original.Identity-ceq$expected.originalIdentity-and$workspace.Identity-ceq$expected.workspaceIdentity-and$output.Identity-ceq$expected.outputIdentity)
 $image=Hold $r.node $false $false
 Check ($r.node-ieq$expected.ownerImage-and$image.Digest((Get-Item -LiteralPath $r.node).Length)-ceq$expected.ownerImageSha256)
 $phase='source-custody';Check ($r.sourceFiles-is[array]-and$r.sourceFiles.Count-ge6-and$r.sourceFiles.Count-le38)
 foreach($proof in $r.sourceFiles){Closed $proof @('path','sha256');Check ($proof.sha256-cmatch'^[a-f0-9]{64}$');$h=Hold $proof.path $false $false;$length=(Get-Item -LiteralPath $proof.path).Length;Check ($length-gt0-and$length-le2097152-and$h.Digest($length)-ceq$proof.sha256)}
 function Owner-Closed {Check ([AglitPublicationRetirement]::Closed([int]$expected.ownerPid,[long]$expected.ownerBirth))}
 function Names-Exact([bool]$recorded=$false) {
  $expectedNames=if($recorded){@('inactive-retained.json','operation.json')}else{@('operation.json')}
  Check ((@($capsuleHeld.Names()|Sort-Object)-join "`n")-ceq(@($expectedNames|Sort-Object)-join "`n"))
  $workspaceNames=if($sealed){@('artifacts','publication-input.json')}else{@('artifacts')}
  $outputNames=if($sealed){@($o.assets.name)}else{@($o.originalAssets.name)}
  Check ((@($workspace.Names()|Sort-Object)-join "`n")-ceq(@($workspaceNames|Sort-Object)-join "`n"))
  Check ((@($output.Names()|Sort-Object)-join "`n")-ceq(@($outputNames|Sort-Object)-join "`n"))
 }
 function Observe {
  $session=[AglitPublicationRetirement]::Session($r.requesterPid);$scope='sid-identified-all-sessions'
  try{$observed=[AglitPublicationRetirement]::SidRows($true,$session)}catch{if($_.Exception.InnerException-isnot[ComponentModel.Win32Exception]-or$_.Exception.InnerException.NativeErrorCode-ne5){throw};$observed=[AglitPublicationRetirement]::SidRows($false,$session);$scope='current-original-session'}
  Check ($scope-ceq$expected.observationScope-and$session-eq$expected.ownerSession)
  $rows=@(Get-CimInstance Win32_Process -OperationTimeoutSec 10);Check ($rows.Count-gt0-and$rows.Count-le4096)
  $byPid=@{};foreach($row in $rows){Check (!$byPid.ContainsKey([int]$row.ProcessId));$byPid[[int]$row.ProcessId]=$row}
  $aliases=@($o.workspace,[AglitPublicationRetirement]::Alias($o.workspace));$owned=0;$unknown=0;$unavailable=0;$references=0;$seenSelf=$false;$seenParent=$false
  foreach($seen in $observed){
   if(!$seen.sid){$unknown++;continue};if($seen.sid-cne$sid){continue};$owned++
   $seenSelf=$seenSelf-or$seen.pid-eq$PID;$seenParent=$seenParent-or$seen.pid-eq$r.requesterPid
   if($seen.pid-cin@($PID,$r.requesterPid)){continue}
   if(!$byPid.ContainsKey([int]$seen.pid)){Check ([AglitPublicationRetirement]::ExitedOrAbsent([int]$seen.pid));continue}
   try{$p=[AglitPublicationRetirement]::Process([int]$seen.pid)}catch{if([AglitPublicationRetirement]::ExitedOrAbsent([int]$seen.pid)){continue};throw}
   Check ($p.sid-ceq$sid-and[AglitPublicationRetirement]::Session([int]$seen.pid)-eq$seen.session)
   $row=$byPid[[int]$seen.pid];if(!$row.CommandLine){$unavailable++}else{Check ($row.CommandLine-is[string]-and$row.CommandLine.Length-le32767)}
   $found=$false;foreach($alias in $aliases){if($p.image.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-ge0-or($row.CommandLine-and$row.CommandLine.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-ge0)){$found=$true}}
   if($found){$references++}
  }
  Check ($seenSelf-and$seenParent)
  return [ordered]@{scope=$scope;sidIdentifiedRows=$owned;unknownSidRows=$unknown;argvUnavailable=$unavailable;matchingReferences=$references;historicalDescendantClosureVerified=$false;allProcessReferencesExcluded=$false}
 }
 $phase='owner-and-names';Owner-Closed;Names-Exact
 $phase='census'
 $before=Observe
 $phase='asset-custody'
 Check ($o.originalAssets-is[array]-and$o.originalAssets.Count-eq3)
 $assets=@();foreach($a in $o.originalAssets){
  Closed $a @('name','size','sha256');Check ([IO.Path]::GetFileName($a.name)-ceq$a.name-and$a.size-gt0-and$a.size-le2147483648-and$a.sha256-cmatch'^[a-f0-9]{64}$')
  $old=Hold (Join-Path $o.originalDirectory $a.name) $false $false
  $copy=Hold (Join-Path $o.output $a.name) $false $true
  Check ($old.Identity-cne$copy.Identity-and$old.Digest($a.size)-ceq$a.sha256-and$copy.Digest($a.size)-ceq$a.sha256)
  $assets+= [ordered]@{name=$a.name;size=$a.size;sha256=$a.sha256;originalIdentity=$old.Identity;copiedIdentity=$copy.Identity}
 }
 $sealedProof=$null
 if($sealed){
  $inputBytes=Read-Private (Join-Path $o.workspace 'publication-input.json')
  Check ([AglitPublicationRetirement]::Hash($inputBytes)-ceq$r.sealedInputSha256)
  $metadata=@();$names=@('latest.yml','github-release-win.json')
  for($index=0;$index-lt2;$index++){
   $a=$o.assets[$index+3];Closed $a @('name','size','sha256')
   Check ($a.name-ceq$names[$index]-and$a.size-gt0-and$a.size-le65536-and$a.sha256-cmatch'^[a-f0-9]{64}$')
   $copy=Hold (Join-Path $o.output $a.name) $false $true
   Check ($copy.Digest($a.size)-ceq$a.sha256)
   $metadata+=[ordered]@{name=$a.name;size=$a.size;sha256=$a.sha256;identity=$copy.Identity}
  }
  $sealedProof=[ordered]@{publicationInputSha256=$r.sealedInputSha256;metadata=$metadata}
 }
 $phase='final-recheck';Owner-Closed;Names-Exact
 $observation=Observe
 foreach($h in $held){$h.Current()}
 Check ([AglitPublicationRetirement]::Hash([IO.File]::ReadAllBytes($r.operation))-ceq$r.operationSha256-and[AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$parent.birth)
 $result=[ordered]@{kind='aglit-windows-failed-publication-observation-v1';stageId=$r.stageId;operationSha256=$r.operationSha256;sid=$sid;hardwareUuid=$hardware;volume=$source.Volume;sourceIdentity=$source.Identity;originalIdentity=$original.Identity;workspaceIdentity=$workspace.Identity;outputIdentity=$output.Identity;ownerOccurrenceClosed=$true;copiedAssets=$assets;operationNames=@('operation.json');workspaceNames=@('artifacts');observation=$observation;nativePid=$PID;handlesClosed=$false}
 if($sealed){$result['sealed']=$sealedProof;$result.workspaceNames=@('artifacts','publication-input.json')}
 if($r.mode-ceq'retain-inactive'){
  $phase='retention';Owner-Closed;Names-Exact
  foreach($h in $held){$h.Current()}
  $policy=if($sealed){'canonical-sealed-failed-owner-no-continuation-2db-v1'}else{'canonical-preseal-no-continuation-c87-v1'}
  $receipt=[ordered]@{kind='aglit-windows-inactive-publication-retention-v1';version=1;policy=$policy;stageId=$r.stageId;operationSha256=$r.operationSha256;nativeBindingSha256=$r.nativeBindingSha256;sourceRevision=$o.sourceRevision;inspectionSource=$r.inspectionSource;toolingSha256=$r.toolingSha256;reservedBytes=$o.reservedBytes;originalOwner=[ordered]@{pid=$expected.ownerPid;birth=$expected.ownerBirth;sid=$sid;hardwareUuid=$hardware;volume=$source.Volume};directories=[ordered]@{source=$source.Identity;original=$original.Identity;workspace=$workspace.Identity;output=$output.Identity};assets=$assets;allBytesRetained=$true;countOnly=$true;cleanupAuthority=$false;publicationAuthority=$false;historicalDescendantClosureVerified=$false;currentReferenceClosureVerified=$false;remoteOutcome='not-asserted'}
  if($sealed){$receipt['sealed']=$sealedProof}
  $bytes=[Text.UTF8Encoding]::new($false,$true).GetBytes(($receipt|ConvertTo-Json -Depth 12 -Compress)+"`n")
  Check ($bytes.Length-gt0-and$bytes.Length-le65536)
  $retentionFile=Join-Path $capsule 'inactive-retained.json'
  # Native CREATE_NEW uses a creation-time SID+SYSTEM protected DACL and
  # FILE_FLAG_WRITE_THROUGH; the maintained writer checks DACL before writing.
  # Its share-none output makes concurrent census reads fail closed until flush.
  $written=[AglitControllerBuildCustody]::WritePrivateFile($retentionFile,$sid,$bytes)
  Check ($written.sha256-ceq[AglitPublicationRetirement]::Hash($bytes))
  Check ([AglitPublicationRetirement]::Hash((Read-Private $retentionFile))-ceq$written.sha256)
  Owner-Closed;Names-Exact $true
  foreach($h in $held){$h.Current()}
  Check ([AglitPublicationRetirement]::Hash([IO.File]::ReadAllBytes($r.operation))-ceq$r.operationSha256)
  $result['retention']=[ordered]@{file=$retentionFile;sha256=$written.sha256}
  $result.operationNames=@('inactive-retained.json','operation.json')
 }
} catch {
 [Console]::Error.WriteLine('windows-failed-publication-native-observation-unavailable;phase='+$phase)
 $result=$null
} finally {
 $closed=$true
 for($i=$held.Count-1;$i-ge0;$i--){try{$held[$i].Dispose();if(!$held[$i].Handle.IsClosed){$closed=$false}}catch{$closed=$false}}
 if(!$closed){$result=$null}
}
if($null-eq$result){exit 1}
$result.handlesClosed=$true
[Console]::Out.WriteLine(($result|ConvertTo-Json -Depth 12 -Compress))
