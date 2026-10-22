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
  [Parameter(Mandatory = $true,ParameterSetName='Base')][switch]$GeneralizedBase,
  [Parameter(ParameterSetName='Guest')][switch]$ResumeEmptyPartition,
  [switch]$DeferBootFiles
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
if ($vhd.Attached -or $vhd.VhdType -ne 'Dynamic' -or (!$ResumeEmptyPartition -and $vhd.FileSize -gt 10MB) -or $vhd.ParentPath) {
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
  if($ResumeEmptyPartition){
    if($disk.IsBoot -or $disk.IsSystem -or $disk.PartitionStyle -ne 'GPT' -or $disk.Size -ne $vhd.Size){throw 'Original empty virtual GPT disk required'}
    $parts=@(Get-Partition -DiskNumber $disk.Number)
    $efi=@($parts|Where-Object {$_.GptType -ieq '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'})
    $windows=@($parts|Where-Object {$_.GptType -ieq '{ebd0a0a2-b9e5-4433-87c0-68b6b72699c7}'})
    $msr=@($parts|Where-Object {$_.GptType -ieq '{e3c9e316-0b5c-4db8-817d-f92df00215ae}'})
    if($parts.Count -ne 3 -or $efi.Count -ne 1 -or $efi[0].Size -ne 260MB -or $windows.Count -ne 1 -or $msr.Count -ne 1 -or $windows[0].PartitionNumber -notin @(3,4)){throw 'Original empty customer partition layout required'}
    $volume=$windows[0]|Get-Volume
    if($volume.FileSystem -cne 'NTFS' -or !$volume.Path){throw 'Original empty Windows volume required'}
    $contents=@(Get-ChildItem -LiteralPath $volume.Path -Force)
    foreach($entry in $contents){if(!$entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.Name -cnotin @('System Volume Information','$RECYCLE.BIN')){throw 'Populated virtual disk preserved'}}
    if($efi[0].DriveLetter -cne 'S'){$efi[0]|Set-Partition -NewDriveLetter S}
    if($windows[0].DriveLetter -cne 'W'){$windows[0]|Set-Partition -NewDriveLetter W}
    if((Get-Volume -DriveLetter S).FileSystem -cne 'FAT32'){throw 'Original EFI filesystem required'}
  }else{
  if ($disk.PartitionStyle -ne 'RAW' -or $disk.IsBoot -or $disk.IsSystem -or $disk.Size -ne $vhd.Size) {
    throw 'Virtual disk is not empty; original partitions preserved'
  }
  $disk | Initialize-Disk -PartitionStyle GPT
  $efi = New-Partition -DiskNumber $disk.Number -Size 260MB -GptType '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}' -DriveLetter S
  $efi | Format-Volume -FileSystem FAT32 -NewFileSystemLabel 'System' -Confirm:$false | Out-Null
  $reserved=@(Get-Partition -DiskNumber $disk.Number | Where-Object {$_.GptType -ieq '{e3c9e316-0b5c-4db8-817d-f92df00215ae}'})
  if($reserved.Count -eq 0){New-Partition -DiskNumber $disk.Number -Size 16MB -GptType '{e3c9e316-0b5c-4db8-817d-f92df00215ae}' | Out-Null}
  elseif($reserved.Count -ne 1 -or $reserved[0].Offset -ne 17408 -or $reserved[0].Size -ne (16MB-17408)){throw 'Unexpected automatic reserved partition; preserve the new virtual disk'}
  $windows = New-Partition -DiskNumber $disk.Number -UseMaximumSize -DriveLetter W
  $windows | Format-Volume -FileSystem NTFS -NewFileSystemLabel 'Windows' -Confirm:$false | Out-Null
  }
  $apply=[Diagnostics.ProcessStartInfo]::new();$apply.FileName=Join-Path $env:SystemRoot 'System32\dism.exe'
  $apply.Arguments='/Apply-Image /ImageFile:"'+$image+'" /Index:'+$ImageIndex+' /ApplyDir:W:\ /CheckIntegrity /Verify'
  $apply.UseShellExecute=$false;$apply.CreateNoWindow=$true;$apply.RedirectStandardOutput=$true;$apply.RedirectStandardError=$true
  $applyProcess=[Diagnostics.Process]::new();$applyProcess.StartInfo=$apply
  try {
    if(!$applyProcess.Start()){throw 'Windows image application could not start'}
    $applyOutput=$applyProcess.StandardOutput.ReadToEndAsync();$applyError=$applyProcess.StandardError.ReadToEndAsync()
    if(!$applyProcess.WaitForExit(1200000)){$applyProcess.Kill();$applyProcess.WaitForExit();throw 'Windows image application timed out'}
    $applyText=$applyOutput.GetAwaiter().GetResult()+$applyError.GetAwaiter().GetResult()
    if($applyProcess.ExitCode -ne 0){throw ('OS image application failed: '+$applyProcess.ExitCode+' '+$applyText.Substring([Math]::Max(0,$applyText.Length-2000)))}
  } finally {$applyProcess.Dispose()}

  # The password exists only in the authorized guest's answer file. Remove the
  # cached answer file through PowerShell Direct after first boot/account setup.
  if (!$GeneralizedBase) {
  $user = [Security.SecurityElement]::Escape($GuestCredential.UserName)
  $password = [Security.SecurityElement]::Escape($GuestCredential.GetNetworkCredential().Password)
  $answer = @"
<?xml version="1.0" encoding="utf-8"?>
<!-- Aglit's Windows guest answer template. Native Hyper-V customer installation. -->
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
   <UserAccounts><LocalAccounts><LocalAccount wcm:action="add"><Name>$user</Name><DisplayName>Aglit Mini Computer</DisplayName><Group>Administrators</Group><Password><Value>$password</Value><PlainText>true</PlainText></Password></LocalAccount></LocalAccounts></UserAccounts>
   <FirstLogonCommands>
    <SynchronousCommand wcm:action="add"><Order>1</Order><Description>Complete one-time sign-in</Description><CommandLine>reg.exe add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v AutoLogonCount /t REG_DWORD /d 0 /f</CommandLine></SynchronousCommand>
    <SynchronousCommand wcm:action="add"><Order>2</Order><Description>Disable temporary automatic sign-in</Description><CommandLine>reg.exe add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v AutoAdminLogon /t REG_SZ /d 0 /f</CommandLine></SynchronousCommand>
    <SynchronousCommand wcm:action="add"><Order>3</Order><Description>Remove temporary sign-in password</Description><CommandLine>reg.exe delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v DefaultPassword /f</CommandLine></SynchronousCommand>
   </FirstLogonCommands>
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
  if(!$DeferBootFiles){
  $bootTool=Join-Path $env:SystemRoot 'System32\bcdboot.exe'
  $bootArguments=@('W:\Windows','/s','S:','/f','UEFI','/c','/v','/vbcd')
  if((& $bootTool /? | Out-String).Contains('/offline')){$bootArguments+='/offline'}
  & $bootTool @bootArguments
  if ($LASTEXITCODE -ne 0) { throw 'Guest-only UEFI boot configuration failed' }
  }
  if($DeferBootFiles){Write-Output 'VM_OS_APPLIED'}else{Write-Output 'VM_OS_APPLIED_BOOT_CONFIGURATION_READY'}
} finally {
  if ($diskMounted) { Dismount-VHD -Path $VhdPath }
  if ($isoMounted) { Dismount-DiskImage -ImagePath $IsoPath | Out-Null }
}
# Starting and runtime identity adoption are separate, guarded operations.
