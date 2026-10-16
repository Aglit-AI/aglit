# Native administrator enrollment only. Does not create, move, stop or modify a VM.
param(
 [Parameter(Mandatory=$true)][string]$RegistryPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RegistrySha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{16}$')][string]$DeviceId,
 [Parameter(Mandatory=$true)][string]$RuntimeUser
)
$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=New-Object Security.Principal.WindowsPrincipal($identity)
if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Native administrator enrollment required'}
$item=Get-Item -LiteralPath $RegistryPath -Force
if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 4MB){throw 'Reviewed registry bytes required'}
$stream=[IO.File]::Open($RegistryPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 if($stream.Length -lt 1 -or $stream.Length -gt 4MB){throw 'Bounded reviewed registry required'}
 $memory=New-Object IO.MemoryStream
 try{$stream.CopyTo($memory);$registryBytes=$memory.ToArray()}finally{$memory.Dispose()}
}finally{$stream.Dispose()}
$registryHasher=[Security.Cryptography.SHA256]::Create()
try{$digest=([BitConverter]::ToString($registryHasher.ComputeHash($registryBytes))).Replace('-','').ToLowerInvariant()}finally{$registryHasher.Dispose()}
if($digest -cne $RegistrySha256){throw 'Reviewed registry bytes required'}
$registryText=[Text.Encoding]::UTF8.GetString($registryBytes).TrimStart([char]0xFEFF)
if(!$registryText.TrimStart().StartsWith('[')){throw 'Canonical registry array required'}
$registry=$registryText|ConvertFrom-Json
$deviceMatches=@($registry|Where-Object {$_.deviceId -ceq $DeviceId})
if($deviceMatches.Count -ne 1){throw 'One original registered device required'}
$device=$deviceMatches[0]
if($device.platform -cne 'win' -or $device.runtimeTarget -cne 'vm' -or $device.rolloutEnabled -ne $true -or $device.vmName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$'){throw 'Enabled registered Windows VM required'}
$hostDns=if($device.rolloutHostDns){[string]$device.rolloutHostDns}else{[string]$device.dns}
if($hostDns -cnotmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$'){throw 'Original physical host address required'}
$local=@(Get-NetIPAddress|ForEach-Object {$_.IPAddress})
$assigned=@([Net.Dns]::GetHostAddresses($hostDns)|ForEach-Object {$_.IPAddressToString})
if(!@($assigned|Where-Object {$local -contains $_}).Count){throw 'Registry physical host is not this computer'}
$vm=@(Get-VM -Name $device.vmName)
if($vm.Count -ne 1 -or $vm[0].Name -cne $device.vmName){throw 'Exact original Hyper-V VM required'}
$account=@(Get-LocalUser -Name $RuntimeUser)
if($account.Count -ne 1 -or !$account[0].Enabled -or $account[0].SID.Value -notmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'Existing enabled runtime user required'}
$key=[string]$device.deviceIdentity.publicKey
if($key -notmatch '^-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----\s*$'){throw 'Registered SPKI identity required'}
$der=[Convert]::FromBase64String(($Matches[1] -replace '\s',''))
$sha=[Security.Cryptography.SHA256]::Create()
try{
 $fingerprint=([BitConverter]::ToString($sha.ComputeHash($der))).Replace('-','').ToLowerInvariant()
 # Same SPKI SHA-256 contract as scripts/deploy/managed-device-registry.mts.
 if($device.deviceIdentity.publicKeyFingerprint -isnot [string] -or $device.deviceIdentity.publicKeyFingerprint -cnotmatch '^[a-f0-9]{64}$' -or $device.deviceIdentity.publicKeyFingerprint -cne $fingerprint){throw 'Registered public identity fingerprint mismatch'}
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct).UUID
 if(!$hardware -or $hardware -eq '00000000-0000-0000-0000-000000000000'){throw 'Native physical identity required'}
 $binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()
}finally{$sha.Dispose()}
$record=[ordered]@{kind='aglit-managed-windows-hyperv-enrollment-v1';hostBinding=$binding;originalHostDns=$hostDns;runtimeSid=$account[0].SID.Value;vmId=$vm[0].Id.ToString().ToLowerInvariant();vmName=$device.vmName;deviceId=$DeviceId;publicKeyFingerprint=$fingerprint;registrySha256=$RegistrySha256}
$admins=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
$system=New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
$runtime=$account[0].SID
$parent=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller'
$directory=Join-Path $parent 'managed'
function Assert-Directory($path){$st=Get-Item -LiteralPath $path -Force;$acl=Get-Acl -LiteralPath $path;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($admins.Value,$system.Value)){throw 'Existing administrator directory preserved'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($admins.Value,$system.Value,$runtime.Value) -or ($rule.IdentityReference.Value -eq $runtime.Value -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Existing directory access preserved'}}}
foreach($path in @($parent,$directory)){
 if(Test-Path -LiteralPath $path){Assert-Directory $path;continue}
 New-Item -ItemType Directory -Path $path|Out-Null
 $acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($admins);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($admins,$system)){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
 $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($runtime,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')))
 Set-Acl -LiteralPath $path -AclObject $acl;Assert-Directory $path
}
$file=Join-Path $directory 'host-vm-enrollment.json'
if(Test-Path -LiteralPath $file){throw 'Existing host enrollment preserved; explicit administrator review required'}
$stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{$bytes=[Text.Encoding]::UTF8.GetBytes(($record|ConvertTo-Json -Compress));$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
$acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($admins);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($admins,$system)){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($runtime,'Read','Allow')))
Set-Acl -LiteralPath $file -AclObject $acl
[pscustomobject]@{state='host-enrolled';deviceId=$DeviceId;runtimeReady=$false;vmChanged=$false}|ConvertTo-Json -Compress
