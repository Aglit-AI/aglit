[CmdletBinding()]
param([ValidateRange(64000000000,70368744177664)][int64]$ExpectedDiskBytes=137438953472,[Parameter(Mandatory=$true)][guid]$VmId,[Parameter(Mandatory=$true)][string]$ExpectedName,[Parameter(Mandatory=$true)][string]$VhdPath,[Parameter(Mandatory=$true)][string]$WindowsImage,[Parameter(Mandatory=$true)][string]$AnswerImage,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9-]{36}$')][string]$Nonce,[Parameter(Mandatory=$true)][ValidateRange(3,4)][int]$WindowsPartition,[Parameter(Mandatory=$true)][string]$WindowsSha256,[Parameter(Mandatory=$true)][string]$AnswerSha256)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
if(@($args).Count){throw 'Closed guest boot preparation required'}
$vm=Get-VM -Id $VmId;$folder=Split-Path -Parent $VhdPath
$drives=@(Get-VMHardDiskDrive -VM $vm)
if($vm.State -ne 'Off' -or $vm.Name -cne $ExpectedName -or $vm.Generation -ne 2 -or $drives.Count -ne 1 -or $drives[0].Path -ine $VhdPath -or !(Get-Item -LiteralPath $folder).PSIsContainer){throw 'Original stopped new Hyper-V computer required'}
if((Get-FileHash -LiteralPath $WindowsImage -Algorithm SHA256).Hash -ine $WindowsSha256 -or (Get-FileHash -LiteralPath $AnswerImage -Algorithm SHA256).Hash -ine $AnswerSha256 -or (Get-Item -LiteralPath $AnswerImage).Length -gt 1MB){throw 'Verified Windows installer and fixed answer media required'}
function ReadGuestRoot{
 $disk=Mount-VHD -Path $VhdPath -ReadOnly -NoDriveLetter -Passthru|Get-Disk
 if($disk.IsBoot -or $disk.IsSystem -or $disk.Size -ne $ExpectedDiskBytes){throw 'Original virtual Windows disk required'}
 $partition=Get-Partition -DiskNumber $disk.Number -PartitionNumber $WindowsPartition
 if($partition.GptType -ine '{ebd0a0a2-b9e5-4433-87c0-68b6b72699c7}'){throw 'Original virtual Windows partition required'}
 $volume=$partition|Get-Volume
 if(!$volume.Path){throw 'Original private Windows volume required'}
 $volume.Path
}
function SaveGuestFrame([string]$stage){
 try{
    Add-Type -AssemblyName System.Drawing
    $settings=Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_VirtualSystemSettingData -Filter ("VirtualSystemIdentifier='"+$VmId.ToString()+"' AND VirtualSystemType='Microsoft:Hyper-V:System:Realized'")
    $service=Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_VirtualSystemManagementService
    $shot=Invoke-CimMethod -InputObject $service -MethodName GetVirtualSystemThumbnailImage -Arguments @{TargetSystem=$settings;WidthPixels=[uint16]1024;HeightPixels=[uint16]768}
    if($shot.ReturnValue -eq 0 -and $shot.ImageData.Length -eq 1024*768*2){$bitmap=New-Object Drawing.Bitmap(1024,768,([Drawing.Imaging.PixelFormat]::Format16bppRgb565));try{$bits=$bitmap.LockBits([Drawing.Rectangle]::new(0,0,1024,768),[Drawing.Imaging.ImageLockMode]::WriteOnly,[Drawing.Imaging.PixelFormat]::Format16bppRgb565);try{[Runtime.InteropServices.Marshal]::Copy([byte[]]$shot.ImageData,0,$bits.Scan0,$shot.ImageData.Length)}finally{$bitmap.UnlockBits($bits)};$bitmap.Save((Join-Path $folder ('boot-environment-'+$Nonce+'-'+$stage+'.png')),[Drawing.Imaging.ImageFormat]::Png)}finally{$bitmap.Dispose()}}
   }catch{}
}
$mounted=$false;$originalAnswer=$null;$started=$false;$finished=$false
try{
 $mounted=$true;$base=ReadGuestRoot
 $originalAnswer=[IO.File]::ReadAllBytes((Join-Path $base 'Windows\Panther\unattend.xml'))
 if($originalAnswer.Length -lt 100 -or $originalAnswer.Length -gt 65536){throw 'Original Windows answer file required'}
 Dismount-VHD -Path $VhdPath;$mounted=$false
 $existing=@(Get-VMDvdDrive -VM $vm)
 foreach($dvd in $existing){if($dvd.Path -ine $WindowsImage -and !([IO.Path]::GetDirectoryName($dvd.Path) -ieq $folder -and [IO.Path]::GetFileName($dvd.Path) -cmatch '^boot-repair-[a-f0-9-]{36}\.iso$')){throw 'Unknown VM optical media preserved'};Remove-VMDvdDrive -VMDvdDrive $dvd}
 $windowsDvd=Add-VMDvdDrive -VM $vm -ControllerNumber 0 -ControllerLocation 1 -Path $WindowsImage -Passthru
 $answerDvd=Add-VMDvdDrive -VM $vm -ControllerNumber 0 -ControllerLocation 2 -Path $AnswerImage -Passthru
 Set-VMFirmware -VM $vm -FirstBootDevice $windowsDvd
 $stateFile=Join-Path $folder ('boot-environment-'+$Nonce+'.json')
 [IO.File]::WriteAllText($stateFile,(@{hypervId=$VmId.ToString();nonce=$Nonce;state='starting-windows-installer'}|ConvertTo-Json -Compress))
 Start-VM -VM $vm|Out-Null;$started=$true
 $keyboard=@(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_Keyboard -Filter ("SystemName='"+$VmId.ToString()+"'"))
 if($keyboard.Count -ne 1){throw 'Original virtual keyboard required'}
 $keyWorked=$false;$lastKeyCode=0
 for($i=0;$i -lt 30;$i++){
  Start-Sleep -Milliseconds 500
  if((Get-VM -Id $VmId).State -eq 'Off'){break}
  try{
   $keyboard=@(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_Keyboard -Filter ("SystemName='"+$VmId.ToString()+"'"))
   if($keyboard.Count -ne 1){continue}
   $key=Invoke-CimMethod -InputObject $keyboard[0] -MethodName TypeKey -Arguments @{keyCode=[uint32]32}
   $lastKeyCode=[uint32]$key.ReturnValue
  }catch [Microsoft.Management.Infrastructure.CimException]{
   # The keyboard provider can disappear briefly during firmware-to-WinPE handoff.
   if($_.Exception.HResult -ne -2147217406){throw}
   continue
  }
  if($lastKeyCode -eq 0){$keyWorked=$true}
 }
 [IO.File]::WriteAllText($stateFile,(@{hypervId=$VmId.ToString();nonce=$Nonce;state='waiting-for-windows-installer';keyWorked=$keyWorked;keyReturnValue=$lastKeyCode}|ConvertTo-Json -Compress))
 if(!$keyWorked){SaveGuestFrame 'keyboard';throw ('Windows installer boot key unavailable ('+$lastKeyCode+')')}

 $deadline=[DateTime]::UtcNow.AddMinutes(3)
 while((Get-VM -Id $VmId).State -ne 'Off'){
  if([DateTime]::UtcNow -gt $deadline){
   SaveGuestFrame 'timeout'
   throw 'Windows installer boot preparation observation expired'
  }
  Start-Sleep -Seconds 1
 }
 $mounted=$true;$base=ReadGuestRoot
 $proof=Join-Path $base 'Windows\Panther\aglit-boot-ready.txt'
 if(![IO.File]::Exists($proof) -or [IO.File]::ReadAllText($proof).Trim() -cne $Nonce){throw 'Original Windows installer boot completion required'}
 $answer=[IO.File]::ReadAllBytes((Join-Path $base 'Windows\Panther\unattend.xml'))
 if([Convert]::ToBase64String($answer) -cne [Convert]::ToBase64String($originalAnswer)){throw 'Original Windows account setup changed'}
 Dismount-VHD -Path $VhdPath;$mounted=$false
 Set-VMFirmware -VM (Get-VM -Id $VmId) -FirstBootDevice $drives[0]
 Remove-VMDvdDrive -VMDvdDrive (Get-VMDvdDrive -VM (Get-VM -Id $VmId))
 [IO.File]::WriteAllText($stateFile,(@{hypervId=$VmId.ToString();nonce=$Nonce;state='boot-files-ready'}|ConvertTo-Json -Compress))
 $finished=$true
}finally{
 if($mounted){Dismount-VHD -Path $VhdPath}
 if($started -and !$finished -and (Get-VM -Id $VmId).State -eq 'Running'){SaveGuestFrame 'failure';Stop-VM -VM (Get-VM -Id $VmId) -TurnOff -Confirm:$false}
 if($originalAnswer){[Array]::Clear($originalAnswer,0,$originalAnswer.Length)}
}
