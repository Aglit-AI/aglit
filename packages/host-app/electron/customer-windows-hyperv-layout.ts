/** Fixed local configuration path, independent of nested UI profile length. */
export const customerWindowsHyperVConfigurationLayout=String.raw`
$configurationRoot=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) ('Aglit Host VMs '+$identity.User.Value)
$configurationFolder=Join-Path $configurationRoot $owner.installationId
function AssertPrivateConfigurationDirectory($directory){
 for($p=$directory;$p;$p=Split-Path -Parent $p){if((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native configuration directory required'}}
 $item=Get-Item -LiteralPath $directory -Force;$a=Get-Acl -LiteralPath $directory
 if(!$item.PSIsContainer -or !$a.AreAccessRulesProtected -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $identity.User.Value){throw 'Original private configuration directory required'}
 foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($identity.User.Value,'S-1-5-18')){throw 'Private native configuration access required'}}
}
function InitializePrivateConfigurationDirectory($directory){
 if(!(Test-Path -LiteralPath $directory)){
  $parent=Split-Path -Parent $directory
  for($p=$parent;$p;$p=Split-Path -Parent $p){if((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native configuration parent required'}}
  New-Item -ItemType Directory -Path $directory -ErrorAction Stop|Out-Null
  $a=New-Object Security.AccessControl.DirectorySecurity;$a.SetOwner($identity.User);$a.SetAccessRuleProtection($true,$false)
  foreach($account in @($identity.User,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
  Set-Acl -LiteralPath $directory -AclObject $a
 }
 AssertPrivateConfigurationDirectory $directory
}
function TestOriginalConfigurationLocation($location){
 $full=[IO.Path]::GetFullPath($location)
 if($full -ieq $folder -or $full.StartsWith($folder+'\',[StringComparison]::OrdinalIgnoreCase)){return $true}
 if($full -ieq $configurationFolder -or $full.StartsWith($configurationFolder+'\',[StringComparison]::OrdinalIgnoreCase)){
  AssertPrivateConfigurationDirectory $configurationRoot;AssertPrivateConfigurationDirectory $configurationFolder;return $true
 }
 return $false
}
`;
