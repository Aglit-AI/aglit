import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';

/** Public, pinned installer only. No credentials, executable selection or renderer paths. */
export const customerWindowsCodexCache=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'owner,phase' -or $r.phase -cnotin @('probe','seal')){throw 'Closed native vendor cache operation required'}
if((@($r.owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'){throw 'Original native vendor cache enrollment required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if($sid.Value -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original vendor cache guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
$markerFile=Join-Path $parent 'profile\native-local-owner.json'
[AglitPrivateGuestFile]::Verify($markerFile,$sid.Value,$false)
$marker=Get-Content -LiteralPath $markerFile -Raw|ConvertFrom-Json
foreach($key in $r.owner.PSObject.Properties.Name){if($marker.$key -cne $r.owner.$key){throw 'Original native vendor cache owner changed'}}
$file=Join-Path $parent 'native-baseline-${customerWindowsCodexRelease.sha256}.zip'
if(@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue).Count){@{state='installed';path=$file}|ConvertTo-Json -Compress;exit}
if(!(Test-Path -LiteralPath $file)){if($r.phase -ceq 'seal'){throw 'Copied vendor cache required'};@{state='missing';path=$file}|ConvertTo-Json -Compress;exit}
$st=Get-Item -LiteralPath $file -Force
if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.LinkType -eq 'HardLink' -or $st.Length -ne ${customerWindowsCodexRelease.bytes}){throw 'Existing vendor cache preserved'}
if($r.phase -ceq 'seal'){
 $acl=Get-Acl -LiteralPath $file
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin @($sid.Value,'S-1-5-32-544')){throw 'Original copied vendor cache required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private copied vendor cache required'}}
 if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsCodexRelease.sha256}'){throw 'Reviewed copied vendor bytes required'}
 $acl.SetOwner($sid);Set-Acl -LiteralPath $file -AclObject $acl
}
[AglitPrivateGuestFile]::Verify($file,$sid.Value,$false)
if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsCodexRelease.sha256}'){throw 'Reviewed vendor cache required'}
@{state='present';path=$file}|ConvertTo-Json -Compress
`;
