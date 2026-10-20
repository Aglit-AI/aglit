# Fixed original-host operator adapter. Dot sourcing defines functions only.
# Never dot-source the qualification helper: reuse only its reviewed native custody type.
function Initialize-ManagedEmployeeRestoreCustody {
 if('AglitEmployeeRestoreCustody' -as [type]){return}
 $helper=Join-Path $PSScriptRoot 'customer-qualification-maintenance-windows.ps1'
 $text=[IO.File]::ReadAllText($helper).Replace("`r`n","`n")
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes($text)
 $hash=[Security.Cryptography.SHA256]::Create();try{$digest=([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
 if($digest -cne '2c6ef08f3808034c3ae3e46395d4a44c3d16b8a1b47bd1e9440c4174c6693de7'){throw 'Reviewed native custody source required'}
 $match=[regex]::Match($text,"(?s)Add-Type -TypeDefinition @'\n(.*?)\n'@")
 if(!$match.Success){throw 'Fixed native custody type unavailable'}
 # This data-copy adapter admits empty regular files; the qualification helper is unchanged.
 $nativeSource=$match.Groups[1].Value.Replace('public static class AglitQualificationCustody','public static class AglitEmployeeRestoreCustody')
 if(([regex]::Matches($nativeSource,[regex]::Escape('directory||length>0&&length<=maximum'))).Count -ne 1){throw 'Exact reviewed empty-file admission point required'}
 $nativeSource=$nativeSource.Replace('directory||length>0&&length<=maximum','directory||length>=0&&length<=maximum')
 # Extend the reviewed adapter without weakening its ACL/native identity checks.
 # This lease denies writes/deletes continuously from the pinned hash through copy/attachment.
 $lease=@'
 public sealed class SourceFile:IDisposable {
  readonly Chain parents;readonly SafeFileHandle handle;readonly string path,sid;readonly Info before;readonly string security;public readonly Proof proof;public readonly FileStream stream;
  public SourceFile(string file,string owner,long maximum){path=file;sid=owner;try{parents=new Chain(file,owner);handle=Open(file,false,false);proof=Inspect(handle,file,false,owner,0,maximum,false);before=Meta(handle);security=Hash(Security(handle));stream=new FileStream(handle,FileAccess.Read);stream.Position=0;}catch{Dispose();throw;}}
  public void Current(){parents.Current();Need(Same(before,Meta(handle))&&Hash(Security(handle))==security&&String.Equals(Native(handle),path,StringComparison.OrdinalIgnoreCase));Access(Security(handle),sid,0,false);using(var named=Open(path,false,true)){Need(Same(before,Meta(named)));}}
  public void Dispose(){if(stream!=null)stream.Dispose();if(handle!=null)handle.Dispose();if(parents!=null)parents.Dispose();}
 }
'@
 Assert-ManagedEmployeeNeed ($nativeSource.TrimEnd().EndsWith('}'))
 $nativeSource=$nativeSource.TrimEnd();$nativeSource=$nativeSource.Substring(0,$nativeSource.Length-1)+$lease+"`n}"
 Add-Type -TypeDefinition $nativeSource
}
function Assert-ManagedEmployeeNeed($value){if(!$value){throw 'Original managed Windows employee custody unavailable'}}
function Assert-ManagedEmployeeClosed($value,[string]$keys){Assert-ManagedEmployeeNeed ($null -ne $value -and (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -ceq $keys)}
function Convert-ManagedEmployeeJsonBytes([byte[]]$bytes,[bool]$retained){
 $text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes)
 if($text.StartsWith([string][char]0xFEFF,[StringComparison]::Ordinal)){Assert-ManagedEmployeeNeed $retained;$text=$text.Substring(1)}
 Assert-ManagedEmployeeNeed (!$text.StartsWith([string][char]0xFEFF,[StringComparison]::Ordinal));[AglitEmployeeRestoreCustody]::UniqueObjectKeys($text);return ($text|ConvertFrom-Json)
}
function Read-ManagedEmployeeJson([string]$file,[string]$sid,[int]$kind,[string]$expectedSha='',[switch]$RetainedRecoveryMetadata){
 if(!$RetainedRecoveryMetadata){
  $bytes=[AglitEmployeeRestoreCustody]::Bytes($file,$sid,$kind,4194304)
  if($expectedSha){Assert-ManagedEmployeeNeed ([AglitEmployeeRestoreCustody]::Hash($bytes) -ceq $expectedSha)}
  return Convert-ManagedEmployeeJsonBytes $bytes $false
 }
 # Only fixed legacy backup JSON proof slots opt in. Native/request/assets and
 # generated contracts remain BOM strict. Aux proofs keep their existing native
 # byte-custody semantics; an observed raw digest is never new signed authority.
 $root=Join-Path ([Environment]::GetFolderPath('UserProfile')) '.aglit-ai\retired-guests';$parent=Split-Path -Parent $file;$leaf=Split-Path -Leaf $parent
 Assert-ManagedEmployeeNeed ($kind -eq 0 -and $leaf -cmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' -and $parent -ieq (Join-Path $root $leaf) -and (Split-Path -Leaf $file) -cin @('custody-plan.json','retirement-complete.json','verification-complete.json','copy-complete.json','whole-image-copy-complete.json','critical-state-proof.json','external-work-verification-complete.json','common-external-work-verification-complete.json','durable-critical-proof.json'))
 $lease=[AglitEmployeeRestoreCustody+SourceFile]::new($file,$sid,4194304)
 try{
  Assert-ManagedEmployeeNeed ($lease.proof.bytes -ge 1 -and $lease.proof.bytes -le 4194304)
  $bytes=New-Object byte[] ([int]$lease.proof.bytes);$at=0;while($at -lt $bytes.Length){$count=$lease.stream.Read($bytes,$at,$bytes.Length-$at);Assert-ManagedEmployeeNeed ($count -gt 0);$at+=$count};Assert-ManagedEmployeeNeed ($lease.stream.ReadByte() -eq -1)
  $rawSha=[AglitEmployeeRestoreCustody]::Hash($bytes);Assert-ManagedEmployeeNeed ($rawSha -ceq $lease.proof.sha256);if($expectedSha){Assert-ManagedEmployeeNeed ($rawSha -ceq $expectedSha)}
  $lease.Current();$value=Convert-ManagedEmployeeJsonBytes $bytes $true;$lease.Current();return $value
 }finally{$lease.Dispose()}
}
function Set-ManagedEmployeeAdminFile([string]$file,[string]$sid){
 $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'));$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @('S-1-5-32-544','S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','Allow'))}
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'ReadAndExecute','Allow'));[IO.File]::SetAccessControl($file,$acl)
}
function Write-ManagedEmployeeExclusiveJson([string]$file,$value,[string]$sid){
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($value|ConvertTo-Json -Depth 32 -Compress)+"`n")
 $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
 Set-ManagedEmployeeAdminFile $file $sid;return [AglitEmployeeRestoreCustody]::Hash($bytes)
}
function Assert-ManagedEmployeeRelative([string]$value){
 Assert-ManagedEmployeeNeed ($value -and $value.Length -le 2048 -and $value -cnotmatch '[\\:\x00-\x1f\x7f<>"|?*]')
 foreach($part in $value.Split('/')){Assert-ManagedEmployeeNeed ($part -and $part -cnotin @('.','..') -and $part -notmatch '[. ]$' -and $part -notmatch '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)')}
}
function Get-ManagedEmployeeOperation([string]$operationId){
 Assert-ManagedEmployeeNeed ($operationId -cmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$')
 return Join-Path (Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed\employee-restores') $operationId
}
function Assert-ManagedEmployeeHostAssets([string]$source,[string]$exeSha,[string]$asarSha,[string]$entrySha,[bool]$allowUnsigned,[ValidateSet('restore','prepare')][string]$operation='restore',[string]$assetsSha=''){
 Initialize-ManagedEmployeeRestoreCustody
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 Assert-ManagedEmployeeNeed ($source -cmatch '^[a-f0-9]{40}$');foreach($pin in @($exeSha,$asarSha,$entrySha)){Assert-ManagedEmployeeNeed ($pin -cmatch '^[a-f0-9]{64}$')}
 if($operation -ceq 'prepare'){Assert-ManagedEmployeeNeed ($assetsSha -cmatch '^[a-f0-9]{64}$')}elseif($assetsSha){throw 'Preparation descriptor pin is preparation-only'}
 $app=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Aglit AI';$exe=Join-Path $app 'Aglit AI.exe';$resources=Join-Path $app 'resources'
 $assetHolds=[Collections.Generic.List[IDisposable]]::new()
 try{
 $pins=@(@{path=$exe;sha=$exeSha;maximum=1073741824},@{path=(Join-Path $resources 'app.asar');sha=$asarSha;maximum=1073741824},@{path=(Join-Path $resources 'customer-host-entry.json');sha=$entrySha;maximum=16384})
 if($operation -ceq 'prepare'){$pins+=@{path=(Join-Path $resources 'managed-windows-assets.json');sha=$assetsSha;maximum=16384}}
 foreach($pin in $pins){
  if($operation -ceq 'prepare'){$lease=[AglitEmployeeRestoreCustody+SourceFile]::new($pin.path,$sid,$pin.maximum);$assetHolds.Add($lease);$proof=$lease.proof}else{$proof=[AglitEmployeeRestoreCustody]::Read($pin.path,$false,$sid,0,1073741824)}
  Assert-ManagedEmployeeNeed ($proof.sha256 -ceq $pin.sha)
 }
 $entry=Read-ManagedEmployeeJson (Join-Path $resources 'customer-host-entry.json') $sid 0
 Assert-ManagedEmployeeNeed ($entry.kind -ceq 'aglit-customer-controller-entry-v1' -and $entry.sourceCommit -ceq $source -and $null -eq $entry.PSObject.Properties['buildFlavor'])
 $assets=Read-ManagedEmployeeJson (Join-Path $resources 'managed-windows-assets.json') $sid 0
 $preparationAdvertised=$null -ne $assets.PSObject.Properties['prepareSelectorVersion']
 if($preparationAdvertised){Assert-ManagedEmployeeClosed $assets 'kind,prepareSelectorVersion,restoreSelectorVersion,signer,sourceCommit';Assert-ManagedEmployeeNeed (($assets.prepareSelectorVersion -is [int] -or $assets.prepareSelectorVersion -is [long]) -and $assets.prepareSelectorVersion -eq 1)}
 else{Assert-ManagedEmployeeClosed $assets 'kind,restoreSelectorVersion,signer,sourceCommit'}
 if($operation -ceq 'prepare' -and !$preparationAdvertised){throw 'Installed Host does not advertise the native preparation selector; no executable launched'}
 Assert-ManagedEmployeeClosed $assets.signer 'bytes,path,sha256'
 foreach($value in @($assets.kind,$assets.sourceCommit,$assets.signer.path,$assets.signer.sha256)){Assert-ManagedEmployeeNeed ($value -is [string])}
 Assert-ManagedEmployeeNeed ($assets.kind -ceq 'aglit-managed-windows-vbox-assets-v1' -and ($assets.restoreSelectorVersion -is [int] -or $assets.restoreSelectorVersion -is [long]) -and $assets.restoreSelectorVersion -eq 1 -and $assets.sourceCommit -ceq $source -and $assets.signer.path -ceq 'managed-windows/aglit-codex-signed-proxy.js' -and $assets.signer.sha256 -ceq '11567008b89ab9a28a7f3dfe75f4e1c72c51b11080160b9c53555a6091c5c6ed' -and ($assets.signer.bytes -is [int] -or $assets.signer.bytes -is [long]) -and $assets.signer.bytes -gt 0 -and $assets.signer.bytes -le 4MB)
 $signer=Join-Path $resources $assets.signer.path.Replace('/','\')
 if($operation -ceq 'prepare'){$lease=[AglitEmployeeRestoreCustody+SourceFile]::new($signer,$sid,4194304);$assetHolds.Add($lease);$proof=$lease.proof}else{$proof=[AglitEmployeeRestoreCustody]::Read($signer,$false,$sid,0,4194304)}
 Assert-ManagedEmployeeNeed ($proof.sha256 -ceq $assets.signer.sha256 -and $proof.bytes -eq $assets.signer.bytes)
 $signature=Get-AuthenticodeSignature -LiteralPath $exe
 if($allowUnsigned){Assert-ManagedEmployeeNeed ($signature.Status -cin @('Valid','NotSigned'))}else{Assert-ManagedEmployeeNeed ($signature.Status -ceq 'Valid' -and $signature.SignerCertificate.Subject -match '(?:^|,\s*)CN=Aglit AI(?:,|$)')}
 foreach($lease in $assetHolds){$lease.Current()}
 return [pscustomobject]@{exe=$exe;signer=$signer;signerSha256=$assets.signer.sha256;sid=$sid;prepareSelectorVersion=$(if($preparationAdvertised){1}else{$null});holds=$assetHolds}
 }catch{foreach($lease in $assetHolds){$lease.Dispose()};throw}
}
function Stage-ManagedWindowsEmployeeRestore([string]$operationId,$hostAssets){
 $ErrorActionPreference='Stop';Initialize-ManagedEmployeeRestoreCustody
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent();Assert-ManagedEmployeeNeed ([Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
 $op=Get-ManagedEmployeeOperation $operationId;$caller=$identity.User.Value
 # Original runtime SID comes only from this protected native enrollment.
 $managed=Split-Path -Parent (Split-Path -Parent $op);$nativeFile=Join-Path $managed 'host-vm-enrollment.json'
 $native=Read-ManagedEmployeeJson $nativeFile $caller 3;$sid=[string]$native.runtimeSid
 Assert-ManagedEmployeeNeed ($sid -ceq $caller -and $native.kind -ceq 'aglit-managed-windows-vbox-enrollment-v1' -and $native.restoreOperationId -ceq $operationId)
 $schemaPath=Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'packages\host-app\schema\managed-windows-vbox-enrollment.schema.json'
 $nativeSchema=[IO.File]::ReadAllText($schemaPath)|ConvertFrom-Json
 Assert-ManagedEmployeeNeed ((@($native.PSObject.Properties.Name|Sort-Object)-join ',') -ceq (@($nativeSchema.required|Sort-Object)-join ','))
 foreach($field in $nativeSchema.required){$value=$native.$field;$rule=$nativeSchema.properties.$field;Assert-ManagedEmployeeNeed ($value -is [string]);if($rule.'$ref'){$rule=$nativeSchema.'$defs'.($rule.'$ref'.Split('/')[-1])};if($rule.pattern){Assert-ManagedEmployeeNeed ($value -cmatch $rule.pattern)};if($rule.const){Assert-ManagedEmployeeNeed ($value -ceq $rule.const)};if($rule.minLength){Assert-ManagedEmployeeNeed ($value.Length -ge $rule.minLength)};if($rule.maxLength){Assert-ManagedEmployeeNeed ($value.Length -le $rule.maxLength)}}
 Assert-ManagedEmployeeNeed ($native.vmName -ceq ('aglit-'+$native.vmId) -and $native.guestHardwareId -ceq $native.vmId -and $native.vmId -cne $native.originalVmId)
 $null=[AglitEmployeeRestoreCustody]::Read($op,$true,$sid,3,1);$guard=[AglitEmployeeRestoreCustody+Chain]::new((Join-Path $op 'plan.json'),$sid)
 $imageProjection=$null
 try{
  $request=Read-ManagedEmployeeJson (Join-Path $op 'request.json') $sid 3
  Assert-ManagedEmployeeClosed $request 'binding,kind,operationId,source,version';Assert-ManagedEmployeeNeed ($request.version -is [int] -and $request.version -eq 1 -and $request.kind -ceq 'aglit-managed-windows-employee-restore-request-v1' -and $request.operationId -ceq $operationId)
  Assert-ManagedEmployeeNeed ((@($request.binding.PSObject.Properties.Name|Sort-Object)-join ',') -ceq (@($native.PSObject.Properties.Name|Sort-Object)-join ','));foreach($field in $native.PSObject.Properties.Name){Assert-ManagedEmployeeNeed ($request.binding.$field -is [string] -and $request.binding.$field -ceq $native.$field)}
  $hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant();Assert-ManagedEmployeeNeed ($native.hostBinding -ceq ('customer-windows:'+([AglitEmployeeRestoreCustody]::Hash([Text.Encoding]::UTF8.GetBytes($hardware)))))
  $local=@(Get-NetIPAddress|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($native.originalHostDns)|ForEach-Object {$_.IPAddressToString});Assert-ManagedEmployeeNeed (@($assigned|Where-Object {$local -contains $_}).Count -gt 0)
  $registry=Read-ManagedEmployeeJson (Join-Path $op 'registry.json') $sid 3 $native.registrySha256;$rows=@($registry|Where-Object {$_.deviceId -ceq $native.deviceId})
  Assert-ManagedEmployeeNeed ($rows.Count -eq 1 -and $rows[0].platform -ceq 'win' -and $rows[0].rolloutEnabled -eq $true -and $rows[0].deviceIdentity.publicKeyFingerprint -ceq $native.publicKeyFingerprint -and $rows[0].deviceIdentity.publicKey -ceq $native.devicePublicKey -and $rows[0].vmName -ceq $native.originalVmName)
  # Public updater preference only; the pinned registry remains independent enrollment authority.
  Assert-ManagedEmployeeNeed ($rows[0].tags -is [Array]);foreach($tag in $rows[0].tags){Assert-ManagedEmployeeNeed ($tag -is [string])}
  $desktopReleaseChannel=if($rows[0].tags -ccontains 'canary'){'canary'}else{'stable'}
  $hostDns=if($rows[0].rolloutHostDns){$rows[0].rolloutHostDns}else{$rows[0].dns};Assert-ManagedEmployeeNeed ($hostDns -ceq $native.originalHostDns)
  $old=Read-ManagedEmployeeJson (Join-Path $managed ('host-vm-enrollment.retired-'+$native.retiredEnrollmentSha256+'.json')) $sid 3 $native.retiredEnrollmentSha256
  foreach($field in @('hostBinding','runtimeSid','deviceId','publicKeyFingerprint')){Assert-ManagedEmployeeNeed ($old.$field -ceq $native.$field)};Assert-ManagedEmployeeNeed ($old.vmId -ceq $native.originalVmId -and $old.vmName -ceq $native.originalVmName)
  $s=$request.source
  $reset=$s.adapter -ceq 'verified-app-state-reset-v1'
  if($s.adapter -ceq 'verified-user-tree-v1'){Assert-ManagedEmployeeClosed $s 'adapter,backupDirectoryLeaf,custodyPlanSha256,manifests,originalUserHomeLeaf,retirementSha256,verificationSha256'}elseif($reset){Assert-ManagedEmployeeClosed $s 'adapter,backupDirectoryLeaf,copyProofSha256,custodyPlanSha256,externalWork,manifests,originalUserHomeLeaf,retirementSha256,verificationSha256';Assert-ManagedEmployeeNeed ($s.externalWork -ceq 'not-restored-by-user-authorized-reset')}else{Assert-ManagedEmployeeNeed ($s.adapter -ceq 'verified-readonly-image-v1');Assert-ManagedEmployeeClosed $s 'adapter,backupDirectoryLeaf,criticalProofSha256,custodyPlanSha256,imageBytes,imageCopyProofSha256,imageSha256,originalUserHomeLeaf,retirementSha256'}
  foreach($leaf in @($s.backupDirectoryLeaf,$s.originalUserHomeLeaf)){Assert-ManagedEmployeeNeed ($leaf -is [string] -and $leaf -cmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' -and $leaf -cnotin @('.','..'))}
  $sourcePins=if($s.adapter -cne 'verified-readonly-image-v1'){@($s.verificationSha256)}else{@($s.imageCopyProofSha256,$s.criticalProofSha256,$s.imageSha256);Assert-ManagedEmployeeNeed (($s.imageBytes -is [int] -or $s.imageBytes -is [long]) -and $s.imageBytes -gt 0 -and $s.imageBytes -le 1TB)}
  if($reset){$sourcePins=@($sourcePins)+@($s.copyProofSha256)}
  foreach($pin in (@($s.retirementSha256,$s.custodyPlanSha256)+$sourcePins)){Assert-ManagedEmployeeNeed ($pin -is [string] -and $pin -cmatch '^[a-f0-9]{64}$')}
  $runtimeProfile=[Environment]::ExpandEnvironmentVariables((Get-ItemProperty -LiteralPath ('HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\'+$sid)).ProfileImagePath)
  $backup=Join-Path (Join-Path $runtimeProfile '.aglit-ai\retired-guests') $s.backupDirectoryLeaf;$null=[AglitEmployeeRestoreCustody]::Read($backup,$true,$sid,0,1)
  $retirement=Read-ManagedEmployeeJson (Join-Path $backup 'retirement-complete.json') $sid 0 $s.retirementSha256 -RetainedRecoveryMetadata
  $custody=Read-ManagedEmployeeJson (Join-Path $backup 'custody-plan.json') $sid 0 $s.custodyPlanSha256 -RetainedRecoveryMetadata
  Assert-ManagedEmployeeNeed ($custody.deviceId -ceq $native.deviceId -and $custody.runtimeSid -ceq $sid -and $custody.vmId -ceq $native.originalVmId -and $custody.physicalUuid.ToLowerInvariant() -ceq $hardware -and $custody.publicKeyFingerprint -ceq $native.publicKeyFingerprint -and $custody.appDirectory -ceq 'AppData\Roaming\Aglit AI')
  Assert-ManagedEmployeeNeed ((Split-Path -Leaf $custody.sourceUserRoot) -ceq $s.originalUserHomeLeaf -and (Split-Path -Leaf (Split-Path -Parent $custody.sourceUserRoot)) -ceq 'Users')
  foreach($name in @('payload.zip','payload.partial.zip','plan.json','staging.pending.json')){Assert-ManagedEmployeeNeed (!(Test-Path -LiteralPath (Join-Path $op $name)))}
  $all=[Collections.Generic.List[object]]::new();$paths=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$exclusions=@{};$sourceFiles=0L;$sourceBytes=0L;$restoredBytes=0L;$critical=[Collections.Generic.List[object]]::new();$retainedLinks=[Collections.Generic.List[object]]::new()
  if($s.adapter -ceq 'verified-readonly-image-v1'){
   . (Join-Path $PSScriptRoot 'managed-windows-employee-restore-image.ps1')
   $imageProjection=Open-ManagedEmployeeReadonlyImageProjection $s $native $custody $retirement $backup $sid
   foreach($row in $imageProjection.rows){
    Assert-ManagedEmployeeRelative $row.relativePath;Assert-ManagedEmployeeNeed ($paths.Add($row.relativePath))
    if($row.attributes -band 0x400){$retainedLinks.Add([pscustomobject]@{relativePath=$row.relativePath;attributes=$row.attributes;reparseTag=$row.reparseTag;reparseDataBase64=$row.reparseDataBase64});continue}
    if($row.attributes -band 0x10){continue}
    $sourceFiles++;$sourceBytes+=[long]$row.bytes;Assert-ManagedEmployeeNeed ($sourceFiles -le 1000000 -and $sourceBytes -le 1TB)
    $reason=$null;$scope=$null;$relative=$null
    if($row.relativePath.StartsWith('AppData/Roaming/Aglit AI/',[StringComparison]::Ordinal)){$scope='profile';$relative=$row.relativePath.Substring('AppData/Roaming/Aglit AI/'.Length);$first=$relative.Split('/')[0];if($first -cin @('ipc','deploy','native-local-owner.json','windows-model-selection.json','provider-account-copies','application-copy.json','managed-update-owner.json','customer-local-guest-configuration-v1.json','customer-guest-configuration.json','.aglit-employee-restore-pending.json')){$reason='stale-native-sdk-checkpoint-authority'}}
    elseif($row.relativePath.StartsWith('AppData/',[StringComparison]::Ordinal) -or $row.relativePath -match '^(NTUSER[.]DAT|ntuser[.]dat)([.{}-]|$)' -or $row.relativePath -ceq 'ntuser.ini'){$reason='old-windows-profile-support-retained-in-image'}
    else{$scope='original-user';$relative=$row.relativePath}
    if($reason){if(!$exclusions.ContainsKey($reason)){$exclusions[$reason]=@{reason=$reason;files=0L;bytes=0L}};$exclusions[$reason].files++;$exclusions[$reason].bytes+=[long]$row.bytes;continue}
    Assert-ManagedEmployeeRelative $relative;$input=$imageProjection.native.OpenFile($row.relativePath);$hash=[Security.Cryptography.SHA256]::Create();try{Assert-ManagedEmployeeNeed ($input.Length -eq $row.bytes);$digest=([BitConverter]::ToString($hash.ComputeHash($input))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose();$input.Dispose()}
    $all.Add([pscustomobject][ordered]@{entry=('f/'+($all.Count+1).ToString('D9'));scope=$scope;relativePath=$relative;sha256=$digest;bytes=[long]$row.bytes});$restoredBytes+=[long]$row.bytes
    if($scope -ceq 'profile' -and $relative -cin @('app-rsa-key.pem','storage-v2.sqlite','storage-v2.sqlite-wal','storage-v2.sqlite-shm')){$critical.Add([pscustomobject]@{name=$relative;sha256=$digest;bytes=[long]$row.bytes})}
   }
   Assert-ManagedEmployeeNeed ($critical.Count -eq 4 -and @($critical.name|Sort-Object -Unique).Count -eq 4)
   foreach($pin in $critical){$evidence=@($imageProjection.criticalProof.files|Where-Object {$_.name -ceq $pin.name});Assert-ManagedEmployeeNeed ($evidence.Count -eq 1 -and $evidence[0].sha256 -ceq $pin.sha256 -and $evidence[0].bytes -eq $pin.bytes)}
   $imageProjection.native.Current();$imageProjection.backing.Current()
  }else{
  $verification=Read-ManagedEmployeeJson (Join-Path $backup 'verification-complete.json') $sid 0 $s.verificationSha256 -RetainedRecoveryMetadata
  if($reset){
   $copy=Read-ManagedEmployeeJson (Join-Path $backup 'copy-complete.json') $sid 0 $s.copyProofSha256 -RetainedRecoveryMetadata
   Assert-ManagedEmployeeNeed ($custody.kind -ceq 'aglit-standard-offline-custody-plan-v1' -and $custody.sourceReadOnly -eq $true -and $copy.kind -ceq 'aglit-original-windows-standard-offline-custody-copy-complete-v1' -and $copy.phase -ceq 'complete' -and $copy.sourceReadOnly -eq $true -and $copy.hostRebooted -eq $false -and $copy.backupPath -ieq $backup)
   Assert-ManagedEmployeeNeed ($retirement.kind -ceq 'aglit-original-windows-verified-backup-retirement-complete-v1' -and $retirement.deviceId -ceq $native.deviceId -and $retirement.vmId -ceq $native.originalVmId -and $retirement.physicalUuid -ieq $hardware -and $retirement.runtimeSid -ceq $sid -and $retirement.backupPath -ieq $backup -and $retirement.shutdownForced -eq $false -and $retirement.hostRebooted -eq $false)
   foreach($field in @('durableDatabaseAndWalPreserved','registeredIdentityPreserved','originalVmRemoved','originalSoleDiskRemoved','sourceDismounted','privateBackupAclProtected','enrollmentRecordRetainedForNormalFreshProvisioning')){Assert-ManagedEmployeeNeed ($retirement.$field -eq $true)}
   Assert-ManagedEmployeeNeed ($verification.kind -ceq 'aglit-original-windows-offline-custody-full-file-verification-v1' -and $verification.sourceAndDestinationEveryRegularFileHashMatch -eq $true -and $verification.privateRsaParsesAndSigns -eq $true -and $verification.sourceReadOnly -eq $true -and $verification.linkCount -eq 0 -and $verification.registeredPublicFingerprint -ceq $native.publicKeyFingerprint -and $retirement.verifiedFiles -eq $verification.files -and $retirement.verifiedBytes -eq $verification.bytes -and $retirement.manifestSha256 -ceq $verification.manifestSha256)
  }else{Assert-ManagedEmployeeNeed ($retirement.deviceId -ceq $native.deviceId -and $retirement.vmId -ceq $native.originalVmId -and $retirement.originalEnrollmentSha256 -ceq $native.retiredEnrollmentSha256 -and $retirement.durableAppDataAndWalPreserved -eq $true -and $retirement.originalIdentityKeyUsable -eq $true -and $verification.sourceAndDestinationEveryRegularFileHashMatch -eq $true -and $verification.everyRegularFileContentVerified -eq $true -and $verification.privateRsaParsesAndSigns -eq $true)}
  # The explicit reset adapter does not claim or restore external work. Full preservation still requires all three manifests.
  $manifestNames=if($reset){@('verified-file-hashes.jsonl')}else{@('verified-file-hashes.jsonl','external-work-file-hashes.jsonl','common-external-work-file-hashes.jsonl')};Assert-ManagedEmployeeNeed (@($s.manifests).Count -eq $manifestNames.Count);$seenManifests=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach($manifest in @($s.manifests)){
   Assert-ManagedEmployeeClosed $manifest 'bytes,files,name,sha256';Assert-ManagedEmployeeNeed ($manifest.name -is [string] -and $manifest.name -cin $manifestNames -and $seenManifests.Add($manifest.name) -and $manifest.sha256 -is [string] -and $manifest.sha256 -cmatch '^[a-f0-9]{64}$' -and ($manifest.files -is [int] -or $manifest.files -is [long]) -and $manifest.files -ge 1 -and $manifest.files -le 1000000 -and ($manifest.bytes -is [int] -or $manifest.bytes -is [long]) -and $manifest.bytes -gt 0 -and $manifest.bytes -le 1TB)
   $manifestLease=[AglitEmployeeRestoreCustody+SourceFile]::new((Join-Path $backup $manifest.name),$sid,268435456)
   try{
   Assert-ManagedEmployeeNeed ($manifestLease.proof.sha256 -ceq $manifest.sha256)
   if($manifest.name -ceq 'verified-file-hashes.jsonl'){Assert-ManagedEmployeeNeed ($verification.manifestSha256 -ceq $manifest.sha256 -and $verification.files -eq $manifest.files -and $verification.bytes -eq $manifest.bytes)}else{$evidenceName=if($manifest.name -ceq 'external-work-file-hashes.jsonl'){'external-work-verification-complete.json'}else{'common-external-work-verification-complete.json'};$evidence=Read-ManagedEmployeeJson (Join-Path $backup $evidenceName) $sid 0 -RetainedRecoveryMetadata;Assert-ManagedEmployeeNeed ($evidence.allIncludedRegularFilesExactSha256 -eq $true -and $evidence.sourceReadOnly -eq $true -and $evidence.manifestSha256 -ceq $manifest.sha256 -and $evidence.files -eq $manifest.files -and $evidence.bytes -eq $manifest.bytes)}
   $count=0L;$bytes=0L;$reader=[IO.StreamReader]::new($manifestLease.stream,[Text.UTF8Encoding]::new($false,$true),$false,65536,$true)
   try{while($null -ne ($line=$reader.ReadLine())){Assert-ManagedEmployeeNeed ($line.Length -le 32768 -and $line.Length -gt 0);[AglitEmployeeRestoreCustody]::UniqueObjectKeys($line);$row=$line|ConvertFrom-Json
    $keys=if(!$reset -and $manifest.name -ceq 'verified-file-hashes.jsonl'){'bytes,path,sha256,sourceHashMethod'}else{'bytes,path,sha256'};Assert-ManagedEmployeeClosed $row $keys
    Assert-ManagedEmployeeNeed ($row.path -is [string]);Assert-ManagedEmployeeRelative $row.path;Assert-ManagedEmployeeNeed ($paths.Add($row.path) -and $row.sha256 -is [string] -and $row.sha256 -cmatch '^[a-f0-9]{64}$' -and ($row.bytes -is [int] -or $row.bytes -is [long]) -and $row.bytes -ge 0 -and $row.bytes -le 1TB);if(!$reset -and $manifest.name -ceq 'verified-file-hashes.jsonl'){Assert-ManagedEmployeeNeed ($row.sourceHashMethod -ceq 'direct-read')}
    $count++;$bytes+=[long]$row.bytes;$reason=$null;$scope=$null;$relative=$null
    if($row.path.StartsWith('user/AppData/Roaming/Aglit AI/',[StringComparison]::Ordinal)){$scope='profile';$relative=$row.path.Substring('user/AppData/Roaming/Aglit AI/'.Length);$first=$relative.Split('/')[0];if($first -cin @('ipc','deploy','native-local-owner.json','windows-model-selection.json','provider-account-copies','application-copy.json','managed-update-owner.json','customer-local-guest-configuration-v1.json','customer-guest-configuration.json','.aglit-employee-restore-pending.json')){$reason='stale-native-sdk-checkpoint-authority'}}
    elseif($reset){$reason='external-work-not-restored-by-user-authorized-reset'}
    elseif($row.path.StartsWith('system-auth-hives/',[StringComparison]::Ordinal) -or $row.path -match '^user/(NTUSER[.]DAT|ntuser[.]dat)([.{}-]|$)' -or $row.path -match '^user/AppData/(Roaming|Local)/Microsoft/'){$reason='old-windows-authentication-support'}
    elseif($row.path.StartsWith('user/',[StringComparison]::Ordinal)){$scope='original-user';$relative=$row.path.Substring(5);$first=$relative.Split('/')[0];Assert-ManagedEmployeeNeed ($first -cin @('.aglit-ai','Projects','Documents','Desktop','Downloads','.codex','.ssh','%SystemDrive%','Tools','Contacts','Favorites','Links','Music','OneDrive','Pictures','Saved Games','Searches','Videos','clean-windows-deploy-stages.ps1','startup-marker.txt','ntuser.ini'))}
    else{throw 'Unknown original durable path class; custody remains preserved'}
    if($reason){if(!$exclusions.ContainsKey($reason)){$exclusions[$reason]=@{reason=$reason;files=0L;bytes=0L}};$exclusions[$reason].files++;$exclusions[$reason].bytes+=[long]$row.bytes;continue}
    Assert-ManagedEmployeeRelative $relative;$record=[ordered]@{entry=('f/'+($all.Count+1).ToString('D9'));scope=$scope;relativePath=$relative;sha256=$row.sha256;bytes=[long]$row.bytes};$all.Add([pscustomobject]$record);$restoredBytes+=[long]$row.bytes
    if($scope -ceq 'profile' -and $relative -cin @('app-rsa-key.pem','storage-v2.sqlite','storage-v2.sqlite-wal','storage-v2.sqlite-shm')){$critical.Add([pscustomobject]@{name=$relative;sha256=$row.sha256;bytes=[long]$row.bytes})}
   }}finally{$reader.Dispose()};Assert-ManagedEmployeeNeed ($count -eq $manifest.files -and $bytes -eq $manifest.bytes);$manifestLease.Current();$sourceFiles+=$count;$sourceBytes+=$bytes
   }finally{$manifestLease.Dispose()}
  }
  Assert-ManagedEmployeeNeed ($critical.Count -eq 4 -and @($critical.name|Sort-Object -Unique).Count -eq 4)
  foreach($pin in $critical){$evidence=@($verification.criticalFiles|Where-Object {$_.path -ceq ('user/AppData/Roaming/Aglit AI/'+$pin.name)});Assert-ManagedEmployeeNeed ($evidence.Count -eq 1 -and $evidence[0].sha256 -ceq $pin.sha256 -and $evidence[0].bytes -eq $pin.bytes)}
  if(!$reset){$criticalProof=Read-ManagedEmployeeJson (Join-Path $backup 'durable-critical-proof.json') $sid 0 -RetainedRecoveryMetadata;Assert-ManagedEmployeeNeed ($criticalProof.normalGuestShutdownPrecededCopy -eq $true -and $criticalProof.sqliteDatabaseAndWalAndShmCopiedTogether -eq $true -and $criticalProof.sourceAndDestinationCriticalContentMatch -eq $true)}
  }
  # All requests, native/registry/custody inputs and destination classes were admitted before staging effects.
  foreach($name in @('payload.zip','payload.partial.zip','plan.json','staging.pending.json')){Assert-ManagedEmployeeNeed (!(Test-Path -LiteralPath (Join-Path $op $name)))}
  Assert-ManagedEmployeeNeed ($sourceFiles -le 1000000 -and $sourceBytes -le 1TB)
  $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($op));Assert-ManagedEmployeeNeed ($drive.AvailableFreeSpace -ge $restoredBytes+50GB)
  $accounting=[ordered]@{sourceFiles=$sourceFiles;sourceBytes=$sourceBytes;restoredFiles=$all.Count;restoredBytes=$restoredBytes;excludedFiles=($sourceFiles-$all.Count);excludedBytes=($sourceBytes-$restoredBytes)}
  $inventory=[ordered]@{version=1;kind='aglit-managed-windows-employee-restore-inventory-v1';operationId=$operationId;entries=$all.ToArray();accounting=$accounting;exclusions=@($exclusions.Values);retainedSourceLinks=$retainedLinks.ToArray()}
  $inventoryBytes=[Text.UTF8Encoding]::new($false).GetBytes(($inventory|ConvertTo-Json -Depth 12 -Compress));Assert-ManagedEmployeeNeed ($inventoryBytes.Length -le 256MB)
  $null=Write-ManagedEmployeeExclusiveJson (Join-Path $op 'staging.pending.json') @{kind='aglit-managed-windows-employee-restore-staging-pending-v1';operationId=$operationId} $sid
  Add-Type -AssemblyName System.IO.Compression;$partial=Join-Path $op 'payload.partial.zip';$zipFile=[IO.File]::Open($partial,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);$zip=[IO.Compression.ZipArchive]::new($zipFile,[IO.Compression.ZipArchiveMode]::Create,$false)
  try{
   $entry=$zip.CreateEntry('inventory.json',[IO.Compression.CompressionLevel]::Optimal);$stream=$entry.Open();try{$stream.Write($inventoryBytes,0,$inventoryBytes.Length)}finally{$stream.Dispose()}
   foreach($row in $all){$relative=if($row.scope -ceq 'profile'){'AppData/Roaming/Aglit AI/'+$row.relativePath}else{$row.relativePath};$sourceLease=$null
    try{if($imageProjection){$input=$imageProjection.native.OpenFile($relative)}else{$file=Join-Path $backup ('user/'+$relative).Replace('/','\');$sourceLease=[AglitEmployeeRestoreCustody+SourceFile]::new($file,$sid,1099511627776);Assert-ManagedEmployeeNeed ($sourceLease.proof.bytes -eq $row.bytes -and $sourceLease.proof.sha256 -ceq $row.sha256);$input=$sourceLease.stream};$entry=$zip.CreateEntry($row.entry,[IO.Compression.CompressionLevel]::Optimal);$output=$entry.Open();$hash=[Security.Cryptography.SHA256]::Create()
     try{$buffer=New-Object byte[] 131072;$written=0L;while(($n=$input.Read($buffer,0,$buffer.Length)) -gt 0){$written+=$n;Assert-ManagedEmployeeNeed ($written -le $row.bytes);$output.Write($buffer,0,$n);[void]$hash.TransformBlock($buffer,0,$n,$null,0)};[void]$hash.TransformFinalBlock([byte[]]@(),0,0);Assert-ManagedEmployeeNeed ($written -eq $row.bytes -and ([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $row.sha256);if($sourceLease){$sourceLease.Current()}}finally{$output.Dispose();$input.Dispose();$hash.Dispose()}
    }finally{if($sourceLease){$sourceLease.Dispose()}}
   }
  }finally{$zip.Dispose();$zipFile.Dispose()}
  if($imageProjection){$imageProjection.native.Current();$imageProjection.backing.Current()}
  Set-ManagedEmployeeAdminFile $partial $sid;$payload=Join-Path $op 'payload.zip';[IO.File]::Move($partial,$payload);$archive=[AglitEmployeeRestoreCustody]::Read($payload,$false,$sid,3,1099511627776)
  # No completed plan is published until the exact owned read-only attachment is gone.
  if($imageProjection){$imageProjection.native.Current();$imageProjection.backing.Current();try{$imageProjection.native.Dispose()}finally{$imageProjection.backing.Dispose()};$imageProjection=$null}
  $plan=[ordered]@{version=1;kind='aglit-managed-windows-employee-restore-plan-v1';operationId=$operationId;desktopReleaseChannel=$desktopReleaseChannel;binding=$native;source=$s;archive=[ordered]@{sha256=$archive.sha256;bytes=$archive.bytes;entries=$all.Count;totalBytes=$restoredBytes;inventorySha256=[AglitEmployeeRestoreCustody]::Hash($inventoryBytes)};accounting=$accounting;criticalFiles=$critical.ToArray()}
  $requestSha=Write-ManagedEmployeeExclusiveJson (Join-Path $op 'plan.json') $plan $sid;$guard.Current();$null=Read-ManagedEmployeeJson (Join-Path $op 'plan.json') $sid 3 $requestSha
  Remove-Item -LiteralPath (Join-Path $op 'staging.pending.json') -Force
  return [pscustomobject]@{version=1;kind='aglit-managed-windows-employee-restore-selector-v1';operationId=$operationId;requestSha256=$requestSha}
 }finally{try{if($imageProjection){try{$imageProjection.native.Dispose()}finally{$imageProjection.backing.Dispose()}}}finally{$guard.Dispose()}}
}
