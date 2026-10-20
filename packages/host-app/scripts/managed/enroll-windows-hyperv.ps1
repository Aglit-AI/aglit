# Native administrator enrollment only. Does not create, move, stop or modify a VM.
param(
 [Parameter(Mandatory=$true)][string]$RegistryPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RegistrySha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{16}$')][string]$DeviceId,
 [Parameter(Mandatory=$true)][string]$RuntimeUser,
 [ValidateSet('existing-pinned-ssh-v1','existing-powershell-direct-v1')][string]$GuestTransport,
 [string]$GuestAddress,[string]$SshUser,[string]$SshHostKeyAlias,[string]$SshIdentityFile,[string]$SshKnownHostsFile,
 [string]$CredentialFile,
 [string]$GuestSid,[string]$GuestHardwareId,[string]$GuestNodePath,[string]$GuestNodeSha256,
 [ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedEnrollmentSha256,
 [switch]$Retire
)
$ErrorActionPreference='Stop'
if($Retire){$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'}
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
$vm=@()
if(!$Retire){
 $vm=@(Get-VM -Name $device.vmName)
 if($vm.Count -ne 1 -or $vm[0].Name -cne $device.vmName){throw 'Exact original Hyper-V VM required'}
}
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
if($Retire){
 if(!$ExpectedEnrollmentSha256 -or $GuestTransport -or @(@($GuestAddress,$SshUser,$SshHostKeyAlias,$SshIdentityFile,$SshKnownHostsFile,$CredentialFile,$GuestSid,$GuestHardwareId,$GuestNodePath,$GuestNodeSha256)|Where-Object {$_}).Count -gt 0){throw 'Exact original enrollment hash and no guest transport inputs required for retirement'}
 # The existing reviewed registry/native host checks above remain authority.
 # Retirement only archives the obsolete selector, never a VM or its data.
 & (Join-Path $PSScriptRoot 'retire-windows-hyperv-enrollment.ps1') -ExpectedEnrollmentSha256 $ExpectedEnrollmentSha256 -ExpectedHostBinding $binding -ExpectedOriginalHostDns $hostDns -ExpectedRuntimeSid $account[0].SID.Value -ExpectedDeviceId $DeviceId -ExpectedPublicKeyFingerprint $fingerprint -ExpectedVmName $device.vmName
 return
}
$record=[ordered]@{kind='aglit-managed-windows-hyperv-enrollment-v1';hostBinding=$binding;originalHostDns=$hostDns;runtimeSid=$account[0].SID.Value;vmId=$vm[0].Id.ToString().ToLowerInvariant();vmName=$device.vmName;deviceId=$DeviceId;publicKeyFingerprint=$fingerprint;registrySha256=$RegistrySha256}
function ExistingPrivateFile([string]$file){
 if(!$file -or ![IO.Path]::IsPathRooted($file) -or [IO.Path]::GetFullPath($file) -ine $file){throw 'Canonical existing private guest transport file required'}
 $st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file
 if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt 65536 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $account[0].SID.Value){throw 'Existing runtime-owned guest transport file required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($account[0].SID.Value,'S-1-5-18')){throw 'Existing private guest transport access required'}}
 for($at=Split-Path -Parent $file;$at;$at=Split-Path -Parent $at){$dir=Get-Item -LiteralPath $at -Force;if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Existing canonical guest transport path required'}}
 return (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
}
$guestInputs=@($GuestAddress,$SshUser,$SshHostKeyAlias,$SshIdentityFile,$SshKnownHostsFile,$CredentialFile,$GuestSid,$GuestHardwareId,$GuestNodePath,$GuestNodeSha256)
if(!$GuestTransport -and @($guestInputs|Where-Object {$_}).Count){throw 'Explicit existing guest transport required'}
if($GuestTransport){
 if($GuestSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or $GuestHardwareId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or $GuestNodeSha256 -cnotmatch '^[a-f0-9]{64}$' -or !$GuestNodePath -or ![IO.Path]::IsPathRooted($GuestNodePath) -or [IO.Path]::GetFullPath($GuestNodePath) -ine $GuestNodePath -or [IO.Path]::GetFileName($GuestNodePath) -ine 'node.exe' -or $GuestNodePath.Length -gt 4096 -or $GuestNodePath -match '[\x00-\x1f\x7f"<>|?*]'){throw 'Explicit existing guest SID/hardware/admitted Node required'}
 $transport=[ordered]@{kind=$GuestTransport;guestSid=$GuestSid;guestHardwareId=$GuestHardwareId;guestNodePath=$GuestNodePath;guestNodeSha256=$GuestNodeSha256;devicePublicKey=$key}
 if($GuestTransport -ceq 'existing-pinned-ssh-v1'){
  if($CredentialFile -or $GuestAddress -cnotmatch '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' -or $SshUser -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' -or $SshHostKeyAlias -cnotmatch '^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$'){throw 'Explicit existing pinned SSH transport required'}
  $ip=$null;if(![Net.IPAddress]::TryParse($GuestAddress,[ref]$ip) -or $ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork){throw 'Original guest IPv4 required'}
  $addresses=@(Get-VMNetworkAdapter -VM $vm[0]|ForEach-Object {$_.IPAddresses});if($addresses -cnotcontains $GuestAddress){throw 'Guest address does not belong to the original VM'}
  $transport.guestAddress=$GuestAddress;$transport.sshUser=$SshUser;$transport.sshHostKeyAlias=$SshHostKeyAlias
  $transport.sshIdentityFile=$SshIdentityFile;$transport.sshIdentitySha256=ExistingPrivateFile $SshIdentityFile
  $transport.sshKnownHostsFile=$SshKnownHostsFile;$transport.sshKnownHostsSha256=ExistingPrivateFile $SshKnownHostsFile
 }else{
  if(@($GuestAddress,$SshUser,$SshHostKeyAlias,$SshIdentityFile,$SshKnownHostsFile)|Where-Object {$_}){throw 'Mixed native guest transports rejected'}
  $transport.credentialFile=$CredentialFile;$transport.credentialSha256=ExistingPrivateFile $CredentialFile
  $private=Get-Content -LiteralPath $CredentialFile -Raw|ConvertFrom-Json
  if((@($private.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'deviceId,guestSid,guestUser,hostBinding,kind,passwordDpapi,runtimeSid,vmId' -or $private.kind -cne 'aglit-managed-windows-direct-credential-v1' -or $private.guestSid -cne $GuestSid){throw 'Closed bound existing guest credential required'}
  foreach($name in @('deviceId','hostBinding','runtimeSid','vmId')){if($private.$name -cne $record[$name]){throw 'Original guest credential belongs to another host/VM/user/device'}}
 }
 $record.transport=$transport
}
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
if(Test-Path -LiteralPath $file){
 $st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file
 if(!$ExpectedEnrollmentSha256 -or $st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -gt 32768 -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($admins.Value,$system.Value) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedEnrollmentSha256){throw 'Existing host enrollment preserved; explicit exact administrator review required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($admins.Value,$system.Value,$runtime.Value) -or ($rule.IdentityReference.Value -eq $runtime.Value -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Existing enrollment access preserved'}}
 $old=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
 foreach($name in @('kind','hostBinding','originalHostDns','runtimeSid','vmId','vmName','deviceId','publicKeyFingerprint')){if($old.$name -cne $record[$name]){throw 'Original host/VM/device identity preserved'}}
}elseif($ExpectedEnrollmentSha256){throw 'Expected existing enrollment missing'}
$temporary=Join-Path $directory ([guid]::NewGuid().ToString()+'.json.tmp')
$stream=[IO.File]::Open($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{$bytes=[Text.Encoding]::UTF8.GetBytes(($record|ConvertTo-Json -Compress -Depth 8));$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
$acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($admins);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($admins,$system)){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($runtime,'Read','Allow')))
Set-Acl -LiteralPath $temporary -AclObject $acl
if(Test-Path -LiteralPath $file){
 if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedEnrollmentSha256){throw 'Concurrent enrollment change preserved'}
 $backup=Join-Path $directory ('host-vm-enrollment.previous-'+$ExpectedEnrollmentSha256+'.json')
 if(Test-Path -LiteralPath $backup){throw 'Prior enrollment backup preserved'}
 [IO.File]::Replace($temporary,$file,$backup)
}else{[IO.File]::Move($temporary,$file)}
[pscustomobject]@{state='host-enrolled';deviceId=$DeviceId;runtimeReady=$false;guestTransportAvailable=[bool]$GuestTransport;vmChanged=$false}|ConvertTo-Json -Compress
