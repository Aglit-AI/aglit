import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';

/** Fresh authorization from the original native guest, never a renderer claim.
 * Renew the held relay in place so its active HTTP streams keep their owner. */
export const customerWindowsGuestUiRenewal=customerWindowsPrivateFilePrelude+String.raw`
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name)-join ',') -cne 'owner'){throw 'Closed guest viewer renewal required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$machine=Get-CimInstance Win32_ComputerSystem
if(!(($machine.Model -ceq 'Virtual Machine' -and $machine.Manufacturer -ceq 'Microsoft Corporation') -or $machine.Model -ceq 'VirtualBox') -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid -cne $r.owner.guestSid){throw 'Original enrolled viewer guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile'
foreach($directory in @($parent,$profile,(Join-Path $profile 'ipc'))){
 $st=Get-Item -LiteralPath $directory -Force;$acl=Get-Acl -LiteralPath $directory
 if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private viewer directory required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private viewer directory required'}}
}
$ownerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($ownerFile,$sid,$false)
$owner=Get-Content -LiteralPath $ownerFile -Raw|ConvertFrom-Json
if((@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($r.owner.PSObject.Properties.Name|Sort-Object)-join ',')){throw 'Original viewer enrollment required'}
foreach($key in $r.owner.PSObject.Properties.Name){if($owner.$key -cne $r.owner.$key){throw 'Original viewer enrollment changed'}}
$sdkFile=Join-Path $profile 'ipc\sdk-ipc.json';[AglitPrivateGuestFile]::Verify($sdkFile,$sid,$true)
$info=Get-Item -LiteralPath $sdkFile -Force;if($info.Length -lt 1 -or $info.Length -gt 16384){throw 'Bounded private viewer authorization required'}
$sdk=Get-Content -LiteralPath $sdkFile -Raw|ConvertFrom-Json
if($sdk.token -isnot [string] -or $sdk.token -cnotmatch '^[A-Za-z0-9._~-]{16,8190}$'){throw 'Fresh native viewer authorization required'}
[Console]::Write($sdk.token)
`;
