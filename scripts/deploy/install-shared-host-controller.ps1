# Run the ordinary customer NSIS installer. Never changes a guest or grants access.
param(
 [Parameter(Mandatory=$true)][string]$Installer,
 [Parameter(Mandatory=$true)][string]$Manifest,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$Source,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Sha256,
 [switch]$AllowUnsignedWindows,
 [string]$ExpectedDeviceId='',
 [string]$ExpectedPublicKeyFingerprint='',
 [switch]$VerifyInstalled
)
$ErrorActionPreference='Stop'
if(!$AllowUnsignedWindows){throw 'Existing explicit unsigned Windows policy required'}
foreach($file in @($Installer,$Manifest)){$item=Get-Item -LiteralPath $file -Force;if(![IO.Path]::IsPathRooted($file) -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical shared installer input required'}}
if((Get-Item -LiteralPath $Manifest).Length -gt 16384){throw 'Bounded installer manifest required'}
$m=Get-Content -LiteralPath $Manifest -Raw|ConvertFrom-Json
if((@($m.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'arch,fileName,kind,notarized,platform,sha256,signed,size,sourceCommit,version' -or $m.kind -cne 'aglit-customer-installer' -or $m.platform -cne 'windows' -or $m.arch -cne 'x64' -or $m.signed -isnot [bool] -or $m.signed -or $m.notarized -isnot [bool] -or $m.notarized -or $m.sourceCommit -cne $Source -or $m.sha256 -cne $Sha256 -or $m.version -cnotmatch '^\d+\.\d+\.\d+$' -or $m.fileName -cne ('Aglit.Customer-'+$m.version+'-windows-x64.exe') -or [IO.Path]::GetFileName($Installer) -cne $m.fileName){throw 'Exact shared customer installer required'}
if((Get-Item -LiteralPath $Installer).Length -ne $m.size -or (Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Sha256){throw 'Installer bytes differ'}
$signature=Get-AuthenticodeSignature -LiteralPath $Installer
if($signature.Status -ne 'NotSigned'){throw 'Explicit unsigned artifact identity differs'}
$target=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Aglit AI'
if(!$VerifyInstalled -and @(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase)}).Count){throw 'Close the host controller before updating; active app and VM preserved'}
$enrollment=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed\host-vm-enrollment.json'
$enrollmentHash=$null;$vmId=$null;$vmState=$null;$enrolledDevice=$null;$enrolledKey=$null
if($ExpectedDeviceId -or $ExpectedPublicKeyFingerprint){if($ExpectedDeviceId -cnotmatch '^[a-f0-9]{16}$' -or $ExpectedPublicKeyFingerprint -cnotmatch '^[a-f0-9]{64}$' -or !(Test-Path -LiteralPath $enrollment)){throw 'Exact original enrolled host required'}}
if(Test-Path -LiteralPath $enrollment){
 $item=Get-Item -LiteralPath $enrollment -Force;if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original enrollment required'}
 $enrollmentHash=(Get-FileHash -LiteralPath $enrollment -Algorithm SHA256).Hash
 $owner=Get-Content -LiteralPath $enrollment -Raw|ConvertFrom-Json
 if($owner.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $owner.runtimeSid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Original enrolled runtime user required'}
 $enrolledDevice=$owner.deviceId;$enrolledKey=$owner.publicKeyFingerprint
 if($ExpectedDeviceId -and ($enrolledDevice -cne $ExpectedDeviceId -or $enrolledKey -cne $ExpectedPublicKeyFingerprint)){throw 'Original registered enrollment differs'}
 $hostUuid=[string](Get-CimInstance Win32_ComputerSystemProduct).UUID;$hostHash=[Security.Cryptography.SHA256]::Create();try{$hostBinding='customer-windows:'+([BitConverter]::ToString($hostHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($hostUuid.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$hostHash.Dispose()};if($owner.hostBinding -cne $hostBinding){throw 'Original physical host required'}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 foreach($path in @((Split-Path -Parent (Split-Path -Parent $enrollment)),(Split-Path -Parent $enrollment),$enrollment)){$acl=Get-Acl -LiteralPath $path;if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Administrator-owned original enrollment required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($rule.IdentityReference.Value -eq $sid -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Protected original enrollment required'}}}
 $vm=Get-VM -Id ([guid]$owner.vmId);if($vm.Name -cne $owner.vmName){throw 'Original VM binding changed'}
 $vmId=$vm.Id;$vmState=$vm.State
}
function Read-InstalledHostController {
$entry=Get-Content -LiteralPath (Join-Path $target 'resources\customer-host-entry.json') -Raw|ConvertFrom-Json
if($entry.kind -cne 'aglit-customer-controller-entry-v1' -or $entry.sourceCommit -cne $Source -or $entry.version -cne $m.version){throw 'Installed shared host source differs'}
if($enrollmentHash){if((Get-FileHash -LiteralPath $enrollment -Algorithm SHA256).Hash -cne $enrollmentHash){throw 'Original enrollment changed'};$vm=Get-VM -Id $vmId;if($vm.State -ne $vmState){throw 'Original VM power state changed'}}
return [ordered]@{kind='aglit-shared-host-controller-install-v1';platform='win';checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();sourceCommit=$Source;installerSha256=$Sha256;installedVersion=$m.version;nativeSignatureAdmitted='explicit-unsigned-windows';hostEntryAdmitted=$true;enrollmentPreserved=$true;vmPreserved=$true;guestRuntimeModified=$false;desktopVerified=$false;modelAccountsVerified=$false;enrolledDeviceId=$enrolledDevice;enrolledPublicKeyFingerprint=$enrolledKey}|ConvertTo-Json -Compress

}
if($VerifyInstalled){Read-InstalledHostController;exit}
$parent=Split-Path -Parent $target
if(!(Test-Path -LiteralPath $parent)){New-Item -ItemType Directory -Path $parent|Out-Null}
$parentItem=Get-Item -LiteralPath $parent -Force;if(!$parentItem.PSIsContainer -or ($parentItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original installation parent required'}
$stage=Join-Path $parent ('.aglit-host-install-'+[guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $stage|Out-Null
if(Test-Path -LiteralPath $target){
 $item=Get-Item -LiteralPath $target -Force;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Existing installation preserved'}
 $entry=Get-Content -LiteralPath (Join-Path $target 'resources\customer-host-entry.json') -Raw|ConvertFrom-Json
 if($entry.kind -cne 'aglit-customer-controller-entry-v1'){throw 'Existing non-controller application preserved'}
 Copy-Item -LiteralPath $target -Destination (Join-Path $stage 'previous') -Recurse
}
# Default same-user install; no per-machine elevation, VM account or new credential.
$held=[IO.File]::Open($Installer,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 $hash=[Security.Cryptography.SHA256]::Create()
 try{$digest=([BitConverter]::ToString($hash.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
 if($digest -cne $Sha256){throw 'Installer changed before execution'}
 $process=Start-Process -FilePath $Installer -ArgumentList @('/S',('/D='+$target)) -PassThru
 if(!$process.WaitForExit(1200000)){throw 'Installer did not finish; retained candidate and backup require review'}
 if($process.ExitCode -ne 0){throw 'Shared installer failed; original backup retained'}
}finally{$held.Dispose()}
Read-InstalledHostController
