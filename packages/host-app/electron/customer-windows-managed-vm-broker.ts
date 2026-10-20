/** Fixed read-only client bootstrap. The reviewed administrator installation is
 * the authority for the helper, plan and task; this never starts/elevates them.
 * Shared with the original-VM reader so no caller can choose a VM or script. */
const inspectionClientSource=String.raw`
$brokerAbsenceMode=__ABSENCE_MODE__
$brokerRoot='C:\ProgramData\Aglit AI Host Controller\managed\vm-inspection-broker'
$brokerHelper=Join-Path $brokerRoot 'broker.ps1';$brokerPlan=Join-Path $brokerRoot 'plan.json'
if(!(Test-Path -LiteralPath $brokerHelper) -or !(Test-Path -LiteralPath $brokerPlan)){throw 'Original VM inspection broker administrator setup required'}
$brokerHolds=[Collections.Generic.List[IO.FileStream]]::new()
try{
 foreach($brokerPath in @($brokerRoot,$brokerPlan,$brokerHelper)){
  for($brokerAt=$brokerPath;$brokerAt;$brokerAt=Split-Path -Parent $brokerAt){$brokerItem=Get-Item -LiteralPath $brokerAt -Force;if($brokerItem.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native broker required'}}
  $brokerAcl=Get-Acl -LiteralPath $brokerPath
  if(!$brokerAcl.AreAccessRulesProtected -or $brokerAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Administrator-owned inspection broker required'}
  $brokerAllowed=if($brokerPath -ceq $brokerRoot){0x1200a9L}else{0x120089L}
  foreach($brokerAce in $brokerAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($brokerAce.AccessControlType -ne 'Allow' -or $brokerAce.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($brokerAce.IdentityReference.Value -eq $sid -and (([long]$brokerAce.FileSystemRights -band (0xffffffffL -bxor $brokerAllowed)) -ne 0))){throw 'Runtime read-only inspection broker required'}}
 }
 $brokerPlanStream=[IO.File]::Open($brokerPlan,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$brokerHolds.Add($brokerPlanStream)
 if($brokerPlanStream.Length -lt 1 -or $brokerPlanStream.Length -gt 16384){throw 'Bounded original inspection plan required'}
 $brokerPlanBytes=New-Object byte[] ([int]$brokerPlanStream.Length);$brokerOffset=0
 while($brokerOffset -lt $brokerPlanBytes.Length){$brokerRead=$brokerPlanStream.Read($brokerPlanBytes,$brokerOffset,$brokerPlanBytes.Length-$brokerOffset);if($brokerRead -lt 1){throw 'Complete broker plan required'};$brokerOffset+=$brokerRead}
 $brokerPlanValue=[Text.Encoding]::UTF8.GetString($brokerPlanBytes)|ConvertFrom-Json
 $brokerPlanKind=if($brokerAbsenceMode){'aglit-retired-windows-hyperv-absence-plan-v1'}else{'aglit-original-windows-vm-inspection-plan-v1'}
 $brokerPlanKeys=if($brokerAbsenceMode){'deviceId,enrollmentSha256,helperSha256,hostBinding,installationId,kind,launcherSha256,launcherSourceSha256,originalVmId,originalVmName,physicalHardwareId,publicKeyFingerprint,registrySha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,sourceCommit,transactionId,vmId,vmName'}else{'deviceId,enrollmentSha256,helperSha256,hostBinding,kind,launcherSha256,launcherSourceSha256,physicalHardwareId,publicKeyFingerprint,registrySha256,runtimeSid,sourceCommit,transactionId,vmId,vmName'}
 if((@($brokerPlanValue.PSObject.Properties.Name|Sort-Object)-join ',') -cne $brokerPlanKeys -or $brokerPlanValue.kind -cne $brokerPlanKind){throw 'Separate closed original broker plan required'}
 if($brokerPlanValue.runtimeSid -cne $sid -or $brokerPlanValue.hostBinding -cne $record.hostBinding -or $brokerPlanValue.vmId -cne $record.vmId -or $brokerPlanValue.deviceId -cne $record.deviceId -or $brokerPlanValue.helperSha256 -isnot [string] -or $brokerPlanValue.helperSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact original inspection broker required'}
 if($brokerAbsenceMode){foreach($brokerKey in @('originalVmId','originalVmName','retiredEnrollmentSha256','restoreOperationId','installationId')){if($brokerPlanValue.$brokerKey -isnot [string] -or $brokerPlanValue.$brokerKey -cne $record.$brokerKey){throw 'Exact protected historical broker scope required'}}}
 $brokerSourceStream=[IO.File]::Open($brokerHelper,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$brokerHolds.Add($brokerSourceStream)
 if($brokerSourceStream.Length -lt 1 -or $brokerSourceStream.Length -gt 65536){throw 'Bounded original inspection helper required'}
 $brokerSha=[Security.Cryptography.SHA256]::Create()
 try{
  $brokerSourceSha=([BitConverter]::ToString($brokerSha.ComputeHash($brokerSourceStream))).Replace('-','').ToLowerInvariant()
  $brokerPlanSha=([BitConverter]::ToString($brokerSha.ComputeHash($brokerPlanBytes))).Replace('-','').ToLowerInvariant()
 }finally{$brokerSha.Dispose()}
 if($brokerSourceSha -cne $brokerPlanValue.helperSha256){throw 'Installed immutable inspection helper required'}
 # Both files remain held without write/delete sharing during execution. The
 # helper also checks native single-link identity and the actual kernel peer.
 $brokerSourceStream.Position=0;$brokerMemory=[IO.MemoryStream]::new();try{$brokerSourceStream.CopyTo($brokerMemory);$brokerFrozenSource=$brokerMemory.ToArray()}finally{$brokerMemory.Dispose()}
 $brokerRaw=& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($brokerFrozenSource))) -Mode Inspect -PlanFile $brokerPlan -PlanSha256 $brokerPlanSha -FrozenSourcePath $brokerHelper
 if(!$? -or @($brokerRaw).Count -ne 1 -or $brokerRaw -isnot [string] -or [Text.Encoding]::UTF8.GetByteCount($brokerRaw) -gt 4096){throw 'Original broker inspection unavailable'}
 $broker=$brokerRaw|ConvertFrom-Json
 $brokerReplyKeys=if($brokerAbsenceMode){'checkedAt,deviceId,enrollmentSha256,hostBinding,installationId,kind,nonce,originalObjectState,originalVmId,originalVmName,planSha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,vmId,vmName'}else{'checkedAt,deviceId,enrollmentSha256,guestAddresses,hostBinding,kind,nonce,planSha256,power,runtimeSid,vmId,vmName'}
 $brokerReplyKind=if($brokerAbsenceMode){'aglit-retired-hyperv-absence-v1'}else{'aglit-original-vm-inspection-v1'}
 if((@($broker.PSObject.Properties.Name|Sort-Object)-join ',') -cne $brokerReplyKeys -or $broker.kind -cne $brokerReplyKind -or $broker.planSha256 -cne $brokerPlanSha){throw 'Distinct original broker observation required'}
 if($broker.enrollmentSha256 -cne (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -or $broker.hostBinding -cne $record.hostBinding -or $broker.runtimeSid -cne $sid -or $broker.vmId -cne $record.vmId -or $broker.vmName -cne $record.vmName -or $broker.deviceId -cne $record.deviceId){throw 'Original broker inspection scope changed'}
 if($brokerAbsenceMode){foreach($brokerKey in @('originalVmId','originalVmName','retiredEnrollmentSha256','restoreOperationId','installationId')){if($broker.$brokerKey -isnot [string] -or $broker.$brokerKey -cne $record.$brokerKey){throw 'Exact original absence observation scope required'}};if($broker.originalObjectState -isnot [string] -or $broker.originalObjectState -cne 'absent'){throw 'Successful native absence observation required'}}
 $broker
}finally{foreach($brokerHeld in $brokerHolds){$brokerHeld.Dispose()}}
`;

export const managedWindowsVmInspectionClient=inspectionClientSource.replace('__ABSENCE_MODE__',()=>'$false');

/** Read-only fallback after a genuine direct-query access failure. The caller
 * first admits the closed native VBox record and holds its protected bytes.
 * Requires native $sid, $record and fixed enrollment $file variables. Never
 * starts the task, grants access or interprets an unavailable query as absence. */
export const managedWindowsRetiredHyperVAbsenceClient=inspectionClientSource.replace('__ABSENCE_MODE__',()=>'$true');

/** Catch discriminator only, not an absence observation. Query directly first;
 * every other native error must be rethrown, and any observed row must deny. */
export const managedWindowsRetiredHyperVAccessDeniedCheck=String.raw`
function Test-AglitRetiredHyperVAccessDenied([Management.Automation.ErrorRecord]$nativeError) {
 return $nativeError.Exception -is [Microsoft.Management.Infrastructure.CimException] -and $nativeError.Exception.NativeErrorCode -eq [Microsoft.Management.Infrastructure.NativeErrorCode]::AccessDenied
}
`;
