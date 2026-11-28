import {runCustomerWindowsVerification} from '../../desktop-app/electron/customer-windows-private-custody';

/** Read-only original Windows user's public-media protection check. No DACL,
 * owner, device binding or file contents are changed. */
export async function assertCustomerWindowsIsoOwner(file:string):Promise<void>{
 const source=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if(($r.PSObject.Properties.Name -join ',') -cne 'path' -or $r.path -isnot [string] -or $r.path.Length -gt 4096 -or $r.path -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($r.path) -ine $r.path){throw 'Closed canonical public media source required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$p=$r.path
while($p){$item=Get-Item -LiteralPath $p -Force;if(($item.Attributes -band 0x00441400) -ne 0){throw 'Local non-provider media required'};$next=[IO.Path]::GetDirectoryName($p);if($next -eq $p){break};$p=$next}
foreach($target in @($r.path,[IO.Path]::GetDirectoryName($r.path))){
 $acl=Get-Acl -LiteralPath $target
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Original media owner required'}
 foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -eq 'Allow' -and ($ace.FileSystemRights -band [Security.AccessControl.FileSystemRights]'Write,Delete,ChangePermissions,TakeOwnership') -and $ace.IdentityReference.Value -cnotin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Protected public media required'}}
}
[Console]::Write('bound')
`;
 if(await runCustomerWindowsVerification(source,{path:file})!=='bound')throw Error('Original protected Windows media required');
}
