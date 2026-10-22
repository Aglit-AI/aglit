[CmdletBinding(DefaultParameterSetName='Guest')]
param(
  [Parameter(Mandatory = $true)][string]$ExpectedHostName,
  [Parameter(Mandatory = $true)][string]$ExpectedHostModel,
  [Parameter(Mandatory = $true)][string]$VhdPath,
  [Parameter(Mandatory = $true)][string]$IsoPath,
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$IsoSha256,
  [Parameter(Mandatory = $true)][ValidateRange(1, 20)][int]$ImageIndex,
  [Parameter(Mandatory = $true,ParameterSetName='Guest')][ValidatePattern('^[A-Za-z][A-Za-z0-9-]{0,14}$')][string]$GuestComputerName,
  [Parameter(Mandatory = $true,ParameterSetName='Guest')][pscredential]$GuestCredential,
  [Parameter(Mandatory = $true,ParameterSetName='Base')][switch]$GeneralizedBase
)

# Apply a verified OS image only to an existing, empty, dedicated VM disk.
# Never repartition the physical installation or overwrite a populated VM disk.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$computer = Get-CimInstance Win32_ComputerSystem
if ($env:COMPUTERNAME -ine $ExpectedHostName -or $computer.Model -ne $ExpectedHostModel) {
  throw 'Physical host or hypervisor does not match the authorized VM target'
}
if (@($args).Count) { throw 'Unknown Windows image provisioning arguments' }
$vhd = Get-VHD -Path $VhdPath
if ($vhd.Attached -or $vhd.VhdType -ne 'Dynamic' -or $vhd.FileSize -gt 10MB -or $vhd.ParentPath) {
  throw 'Only a new empty dynamic virtual disk may be provisioned'
}
if ((Get-FileHash -LiteralPath $IsoPath -Algorithm SHA256).Hash -ine $IsoSha256) { throw 'OS media hash mismatch' }
if ((Get-DiskImage -ImagePath $IsoPath).Attached) { throw 'Existing media mount preserved' }
foreach ($letter in @('S', 'W')) {
  if (Get-Volume -DriveLetter $letter -ErrorAction SilentlyContinue) { throw "Temporary drive letter $letter is already in use" }
}
if (!$GeneralizedBase -and $GuestCredential.UserName -notmatch '^[A-Za-z][A-Za-z0-9_-]{0,19}$') { throw 'Expected a local guest account name' }
$isoMounted = $false
$diskMounted = $false
try {
  Mount-DiskImage -ImagePath $IsoPath | Out-Null
  $isoMounted = $true
  $media = Get-DiskImage -ImagePath $IsoPath | Get-Volume
  $image = Join-Path ($media.DriveLetter + ':\') 'sources\install.wim'
  if (!(Test-Path -LiteralPath $image)) { throw 'Installation media has no install.wim' }
  $selected = Get-WindowsImage -ImagePath $image -Index $ImageIndex
  if ($selected.Architecture -ne 9) { throw 'Expected an x64 Windows image' }
  Write-Output ("Applying verified image: {0}" -f $selected.ImageName)
  $mounted = Mount-VHD -Path $VhdPath -Passthru
  $diskMounted = $true
  $disk = $mounted | Get-Disk
  if ($disk.PartitionStyle -ne 'RAW' -or $disk.IsBoot -or $disk.IsSystem -or $disk.Size -ne $vhd.Size) {
    throw 'Virtual disk is not empty; original partitions preserved'
  }
  $disk | Initialize-Disk -PartitionStyle GPT
  $efi = New-Partition -DiskNumber $disk.Number -Size 260MB -GptType '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}' -DriveLetter S
  $efi | Format-Volume -FileSystem FAT32 -NewFileSystemLabel 'System' -Confirm:$false | Out-Null
  New-Partition -DiskNumber $disk.Number -Size 16MB -GptType '{e3c9e316-0b5c-4db8-817d-f92df00215ae}' | Out-Null
  $windows = New-Partition -DiskNumber $disk.Number -UseMaximumSize -DriveLetter W
  $windows | Format-Volume -FileSystem NTFS -NewFileSystemLabel 'Windows' -Confirm:$false | Out-Null
  & dism.exe /Apply-Image ("/ImageFile:$image") ("/Index:$ImageIndex") /ApplyDir:W:\ /CheckIntegrity /Verify
  if ($LASTEXITCODE -ne 0) { throw "OS image application failed: $LASTEXITCODE" }

  # The password exists only in the authorized guest's answer file. Remove the
  # cached answer file through PowerShell Direct after first boot/account setup.
  if (!$GeneralizedBase) {
  $user = [Security.SecurityElement]::Escape($GuestCredential.UserName)
  $password = [Security.SecurityElement]::Escape($GuestCredential.GetNetworkCredential().Password)
  $cleanup="`$ErrorActionPreference='Stop';`$key='HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon';Set-ItemProperty -LiteralPath `$key -Name AutoLogonCount -Value 0;Set-ItemProperty -LiteralPath `$key -Name AutoAdminLogon -Value '0';Remove-ItemProperty -LiteralPath `$key -Name DefaultPassword -ErrorAction SilentlyContinue"
  $cleanupCommand='powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cleanup))
  $answer = @"
<?xml version="1.0" encoding="utf-8"?>
<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">
 <settings pass="specialize">
  <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
   <ComputerName>$GuestComputerName</ComputerName><TimeZone>Pacific Standard Time</TimeZone>
  </component>
 </settings>
 <settings pass="oobeSystem">
  <component name="Microsoft-Windows-International-Core" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
   <InputLocale>0409:00000409</InputLocale><SystemLocale>en-US</SystemLocale><UILanguage>en-US</UILanguage><UserLocale>en-US</UserLocale>
  </component>
  <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
   <OOBE><HideEULAPage>true</HideEULAPage><HideOnlineAccountScreens>true</HideOnlineAccountScreens><HideWirelessSetupInOOBE>true</HideWirelessSetupInOOBE><ProtectYourPC>3</ProtectYourPC></OOBE>
   <UserAccounts><LocalAccounts><LocalAccount wcm:action="add"><Name>$user</Name><DisplayName>$user</DisplayName><Group>Administrators</Group><Password><Value>$password</Value><PlainText>true</PlainText></Password></LocalAccount></LocalAccounts></UserAccounts>
   <FirstLogonCommands><SynchronousCommand wcm:action="add"><Order>1</Order><Description>Complete private sign-in setup</Description><CommandLine>$cleanupCommand</CommandLine></SynchronousCommand></FirstLogonCommands>
   <AutoLogon><Enabled>true</Enabled><LogonCount>1</LogonCount><Username>$user</Username><Password><Value>$password</Value><PlainText>true</PlainText></Password></AutoLogon>
  </component>
 </settings>
</unattend>
"@
  [xml]$answer | Out-Null
  New-Item -ItemType Directory -Path 'W:\Windows\Panther' -Force | Out-Null
  $answerPath = 'W:\Windows\Panther\unattend.xml'
  New-Item -ItemType File -Path $answerPath | Out-Null
  $answerAcl = New-Object Security.AccessControl.FileSecurity
  $answerAcl.SetSecurityDescriptorSddlForm('O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)')
  Set-Acl -LiteralPath $answerPath -AclObject $answerAcl
  $answer | Set-Content -LiteralPath $answerPath -Encoding UTF8
  $answer = $null; $password = $null
  }
  & (Join-Path $env:SystemRoot 'System32\bcdboot.exe') 'W:\Windows' /s S: /f UEFI /v
  if ($LASTEXITCODE -ne 0) { throw 'Guest-only UEFI boot configuration failed' }
  Write-Output 'VM_OS_APPLIED_BOOT_CONFIGURATION_READY'
} finally {
  if ($diskMounted) { Dismount-VHD -Path $VhdPath }
  if ($isoMounted) { Dismount-DiskImage -ImagePath $IsoPath | Out-Null }
}
# Starting and runtime identity adoption are separate, guarded operations.
