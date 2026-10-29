import { customerWindowsHyperVConfigurationLayout } from './customer-windows-hyperv-layout';
export const customerWindowsHyperVProgram=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
function Closed($value,$keys){if(!$value -or (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -cne (($keys.Split(',')|Sort-Object)-join ',')){throw 'Closed native Hyper-V operation required'}}
Closed $r 'action,options,record,root'
if($r.action -cnotin @('create','inspect','prepare','prepare-pe','run','copy','open','save','stop','resources','grow-disk','disk-info','resize-disk','retire-installed-image')){throw 'Known native Hyper-V operation required'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$principal=New-Object Security.Principal.WindowsPrincipal($identity)
if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Hyper-V administrator access required'}
$computer=Get-CimInstance Win32_ComputerSystem;$os=Get-CimInstance Win32_OperatingSystem
if($os.ProductType -ne 1 -or [int]$os.BuildNumber -lt 22000 -or [int]$os.OperatingSystemSKU -notin @(48,49,161,162,164,165) -or !$computer.HypervisorPresent){throw 'Windows 11 Pro with Hyper-V running is required'}
if(![IO.Path]::IsPathRooted($r.root) -or [IO.Path]::GetFullPath($r.root) -ine $r.root -or [IO.Path]::GetFileName($r.root) -cne 'customer-windows-hyperv-v1'){throw 'Native Hyper-V profile required'}
for($path=$r.root;$path;$path=Split-Path -Parent $path){if((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native Hyper-V paths required'}}
$acl=Get-Acl -LiteralPath $r.root
if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $identity.User.Value){throw 'Original private Hyper-V profile required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($identity.User.Value,'S-1-5-18')){throw 'Private native Hyper-V access required'}}
Closed $r.record 'hostBinding,hypervId,imageSha256,installationId,kind,phase,sid,vmId'
$v4='^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
$owner=$r.record
if($owner.kind -cne 'customer-windows-guest-v1' -or $owner.sid -cne $identity.User.Value -or $owner.installationId -cnotmatch $v4 -or $owner.vmId -cnotmatch $v4 -or $owner.imageSha256 -cnotmatch '^[a-f0-9]{64}$' -or $owner.phase -cnotin @('creating','setup')){throw 'Original native Hyper-V record required'}
$sha=[Security.Cryptography.SHA256]::Create();try{$hostBinding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
if($owner.hostBinding -cne $hostBinding){throw 'Original physical Hyper-V host required'}
$folder=Join-Path (Join-Path $r.root 'machines') $owner.installationId
$disk=Join-Path $folder 'system.vhdx';$image=Join-Path $r.root 'installation.iso'
${customerWindowsHyperVConfigurationLayout}
function Result($value){[Console]::Write(($value|ConvertTo-Json -Compress -Depth 8))}
if($r.action -ceq 'create'){
 Closed $r.options 'cpuCount,diskGB,memoryMiB'
 $hostCpu=[Environment]::ProcessorCount;$hostMemory=(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
 foreach($key in @('cpuCount','memoryMiB','diskGB')){if($r.options.$key -isnot [int] -and $r.options.$key -isnot [long]){throw 'Integer native resource allocation required'}}
 if($r.options.cpuCount -gt [Math]::Max(2,[Math]::Min(64,$hostCpu-1)) -or $r.options.memoryMiB -gt [Math]::Min(131072,[Math]::Floor($hostMemory/1MB)-2048) -or $r.options.diskGB -lt 64 -or $r.options.diskGB -gt 65536){throw 'Available physical host resources required'}
 if($owner.phase -cne 'creating' -or $null -ne $owner.hypervId -or $r.options.cpuCount -lt 2 -or $r.options.cpuCount -gt 64 -or $r.options.memoryMiB -lt 4096 -or $r.options.memoryMiB -gt 131072 -or (Test-Path -LiteralPath $disk)){throw 'New bounded Hyper-V computer required'}
 if(@(Get-VM | Where-Object {$_.Name -ceq ('aglit-'+$owner.vmId) -or $_.ConfigurationLocation -ieq $folder -or $_.ConfigurationLocation.StartsWith($folder+'\',[StringComparison]::OrdinalIgnoreCase) -or $_.ConfigurationLocation.StartsWith($configurationFolder+'\',[StringComparison]::OrdinalIgnoreCase)}).Count -ne 0){throw 'Interrupted creation contains native resources; preserve for recovery'}
 $entries=@(Get-ChildItem -LiteralPath $folder -Force)
 if($entries.Count){
  if($entries.Count -ne 1 -or !$entries[0].PSIsContainer -or $entries[0].Name -cne ('aglit-'+$owner.vmId) -or ($entries[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or @(Get-ChildItem -LiteralPath $entries[0].FullName -Force).Count){throw 'Existing native creation files preserved'}
  $retained=Join-Path (Split-Path -Parent $folder) ($owner.installationId+'.empty-failed-'+[guid]::NewGuid().ToString())
  if(![IO.Path]::GetFullPath($retained).StartsWith((Split-Path -Parent $folder)+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Original recovery directory required'}
  Move-Item -LiteralPath $entries[0].FullName -Destination $retained -ErrorAction Stop
 }
 $switch=@(Get-VMSwitch -Name 'Default Switch');if($switch.Count -ne 1){throw 'Windows Default Switch required'}
 $diskBytes=[int64]([Math]::Ceiling([double]$r.options.diskGB*1000000000/1MB)*1MB)
 InitializePrivateConfigurationDirectory $configurationRoot;InitializePrivateConfigurationDirectory $configurationFolder
 if(@(Get-ChildItem -LiteralPath $configurationFolder -Force).Count){throw 'Existing native configuration preserved'}
 $vm=New-VM -Name ('aglit-'+$owner.vmId) -Generation 2 -MemoryStartupBytes ([int64]$r.options.memoryMiB*1MB) -NewVHDPath $disk -NewVHDSizeBytes $diskBytes -Path $configurationFolder -SwitchName $switch[0].Name
 $creation=[ordered]@{hypervId=$vm.Id.ToString();name=$vm.Name;installationId=$owner.installationId}
 [IO.File]::WriteAllText((Join-Path $folder 'native-creation.json'),($creation|ConvertTo-Json -Compress))
 Set-VM -VM $vm -AutomaticCheckpointsEnabled $false -AutomaticStartAction Nothing -AutomaticStopAction Save
 Set-VMProcessor -VM $vm -Count $r.options.cpuCount
 Set-VMMemory -VM $vm -DynamicMemoryEnabled $false
 Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate MicrosoftWindows
 Set-VMKeyProtector -VM $vm -NewLocalKeyProtector
 Enable-VMTPM -VM $vm
 $settings=@(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_VirtualSystemSettingData -Filter ("VirtualSystemIdentifier='"+$vm.Id.ToString()+"' AND VirtualSystemType='Microsoft:Hyper-V:System:Realized'"))
 if($settings.Count -ne 1){throw 'Original Hyper-V firmware identity unavailable'}
 $hardware=$settings[0].BIOSGUID.Trim('{}').ToLowerInvariant()
 if($hardware -cnotmatch $v4){throw 'Actual Hyper-V hardware UUID required'}
 if($hardware -cne $owner.vmId){Rename-VM -VM $vm -NewName ('aglit-'+$hardware)}
 $actualCpu=Get-VMProcessor -VM $vm;$actualMemory=Get-VMMemory -VM $vm;$actualDisk=Get-VHD -Path $disk
 if($actualCpu.Count -ne $r.options.cpuCount -or $actualMemory.Startup -ne ([int64]$r.options.memoryMiB*1MB) -or $actualDisk.Size -ne $diskBytes){throw 'Native computer allocation did not match'}
 Result @{hypervId=$vm.Id.ToString();vmId=$hardware;cpuCount=[int]$actualCpu.Count;memoryMiB=[int]($actualMemory.Startup/1MB);diskGB=[int]$r.options.diskGB};exit
}
if($owner.phase -cne 'setup' -or $owner.hypervId -cnotmatch $v4){throw 'Completed native Hyper-V creation required'}
$vm=Get-VM -Id ([guid]$owner.hypervId)
if($vm.Name -cne ('aglit-'+$owner.vmId) -or $vm.Generation -ne 2 -or !(TestOriginalConfigurationLocation $vm.ConfigurationLocation)){throw 'Original private Hyper-V VM required'}
$drives=@(Get-VMHardDiskDrive -VM $vm)
if($drives.Count -ne 1 -or [IO.Path]::GetFullPath($drives[0].Path) -ine $disk){throw 'Original Hyper-V disk required'}

if($r.action -ceq 'retire-installed-image'){
 Closed $r.options 'apply'
 if($r.options.apply -isnot [bool]){throw 'Explicit installer retirement mode required'}
 $prepared=Get-Content -LiteralPath (Join-Path $folder 'native-preparation.json') -Raw|ConvertFrom-Json
 if($prepared.state -cne 'prepared' -or $prepared.hypervId -cne $owner.hypervId -or $prepared.vmId -cne $owner.vmId){throw 'Completed original native installation required'}
 if(@(Get-VM|Get-VMDvdDrive|Where-Object{$_.Path -and [IO.Path]::GetFullPath($_.Path) -ieq $image}).Count){throw 'Attached installation media preserved'}
 if(!(Test-Path -LiteralPath $image)){Result @{state='absent';bytes=0};exit}
 $item=Get-Item -LiteralPath $image -Force
 if($item.PSIsContainer -or $item.LinkType -eq 'HardLink' -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1GB -or $item.Length -gt 16GB){throw 'Original installation media required'}
 Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public static class AglitRetiredInstaller {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr x,uint d,uint f,IntPtr t);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint n,uint f);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetFileInformationByHandle(SafeFileHandle h,int c,byte[] p,uint n);
 public static SafeFileHandle Open(string p){var h=CreateFile(p,0x80010000,0,IntPtr.Zero,3,128,IntPtr.Zero);if(h.IsInvalid)throw new IOException("Installer is in use");var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,b,32768,0);if(n==0||n>=32768||!String.Equals(b.ToString(),@"\\?\"+p,StringComparison.OrdinalIgnoreCase)){h.Dispose();throw new IOException("Installer path changed");}return h;}
 public static void Retire(SafeFileHandle h){if(!SetFileInformationByHandle(h,4,new byte[]{1},1))throw new IOException("Installer retirement failed");}
}
'@
 $handle=$null;$stream=$null;$sha=$null
 $freeBefore=([IO.DriveInfo]::new([IO.Path]::GetPathRoot($image))).AvailableFreeSpace
 $ledger=Join-Path $r.root ('development-media-retirement-'+[guid]::NewGuid().ToString()+'.json')
 try{
  $handle=[AglitRetiredInstaller]::Open($image);$stream=[IO.FileStream]::new($handle,[IO.FileAccess]::Read);$sha=[Security.Cryptography.SHA256]::Create()
  if($stream.Length -ne $item.Length -or ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() -cne $owner.imageSha256){throw 'Pinned original installer required'}
  $record=@{kind='aglit-development-installer-retirement-v1';state='intent';installationId=$owner.installationId;hypervId=$owner.hypervId;vmId=$owner.vmId;sha256=$owner.imageSha256;bytes=$stream.Length;freeBefore=$freeBefore;freeAfter=0}
  if(!$r.options.apply){$record.state='would-remove';Result $record;exit}
  [IO.File]::WriteAllText($ledger,($record|ConvertTo-Json -Compress))
  [AglitRetiredInstaller]::Retire($handle)
 }finally{if($sha){$sha.Dispose()};if($stream){$stream.Dispose()};if($handle){$handle.Dispose()}}
 if(Test-Path -LiteralPath $image){throw 'Installer retirement remains unconfirmed'}
 $record.state='removed';$record.freeAfter=([IO.DriveInfo]::new([IO.Path]::GetPathRoot($image))).AvailableFreeSpace
 [IO.File]::WriteAllText($ledger,($record|ConvertTo-Json -Compress));Result $record;exit
}

if($r.action -cin @('disk-info','resize-disk')){
 foreach($at in @((Join-Path $r.root 'machines'),$folder,$disk)){if((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original native disk paths required'}}
 $before=Get-VHD -Path $disk
 if($before.VhdFormat -ne 'VHDX' -or $before.VhdType -ne 'Dynamic' -or $before.ParentPath -or (Get-Item -LiteralPath $disk -Force).LinkType -eq 'HardLink' -or @(Get-VMSnapshot -VM $vm).Count){throw 'Original dynamic disk without checkpoints required'}
 if($r.action -ceq 'resize-disk'){
  Closed $r.options 'bytes,identifier,targetBytes'
  $target=$r.options.targetBytes
  if(($target -isnot [long] -and $target -isnot [int]) -or $target -lt 64000000000 -or $target -gt 1024000000000 -or $target%1000000000 -or $target -le $before.Size -or $vm.State -ne 'Off'){throw 'Grow only fully stopped original disk required'}
  if($before.Size -ne $r.options.bytes -or $before.DiskIdentifier.ToString() -cne $r.options.identifier){throw 'Original disk changed before expansion'}
  if(([IO.DriveInfo]::new([IO.Path]::GetPathRoot($disk))).AvailableFreeSpace -lt 8000000000){throw 'Free host storage required'}
  Resize-VHD -Path $disk -SizeBytes $target
 }else{Closed $r.options 'kind'}
 $after=Get-VHD -Path $disk
 if($after.DiskIdentifier -ne $before.DiskIdentifier -or ($r.action -ceq 'resize-disk' -and $after.Size -ne $target)){throw 'Original disk expansion unconfirmed'}
 Result @{bytes=[long]$after.Size;identifier=$after.DiskIdentifier.ToString()};exit
}
if($r.action -ceq 'grow-disk'){
 Closed $r.options 'additionalBytes'
 $additional=$r.options.additionalBytes
 if(($additional -isnot [long] -and $additional -isnot [int]) -or $additional -lt 1GB -or $additional -gt 32GB -or $additional%1GB -ne 0 -or $vm.State -ne 'Running' -or $drives[0].ControllerType -ne 'SCSI'){throw 'Bounded online native disk growth required'}
 foreach($at in @((Join-Path $r.root 'machines'),$folder,$disk)){if((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original native disk paths required'}}
 if((Get-Item -LiteralPath $disk -Force).LinkType -eq 'HardLink'){throw 'Single native virtual disk required'}
 $before=Get-VHD -Path $disk
 if($before.VhdFormat -ne 'VHDX' -or $before.VhdType -ne 'Dynamic' -or $before.ParentPath -or $before.Size+$additional -gt 64TB){throw 'Original dynamic native disk required'}
 if(([IO.DriveInfo]::new([IO.Path]::GetPathRoot($disk))).AvailableFreeSpace -lt $additional+8GB){throw 'Free host storage before expanding the mini computer'}
 $next=[long]$before.Size+$additional
 Resize-VHD -Path $disk -SizeBytes $next
 $after=Get-VHD -Path $disk
 if($after.Size -ne $next -or $after.DiskIdentifier -ne $before.DiskIdentifier){throw 'Original disk expansion unconfirmed'}
 Result @{previousBytes=$before.Size;sizeBytes=$after.Size};exit
}
if($r.action -ceq 'inspect'){
 Closed $r.options 'kind'
 $memory=Get-VMMemory -VM $vm;$cpu=Get-VMProcessor -VM $vm
 $result=@{state=$vm.State.ToString();cpuCount=[int]$cpu.Count;memoryMiB=[int]($memory.Startup/1MB)}
 if($r.options.kind -ceq 'resources'){
  $settings=@(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_VirtualSystemSettingData -Filter ("VirtualSystemIdentifier='"+$vm.Id.ToString()+"' AND VirtualSystemType='Microsoft:Hyper-V:System:Realized'"))
  if($settings.Count -ne 1 -or $settings[0].BIOSGUID.Trim('{}').ToLowerInvariant() -cne $owner.vmId){throw 'Original Hyper-V hardware identity required'}
  $vhd=Get-VHD -Path $disk;$diskInfo=Get-Item -LiteralPath $disk -Force
  if($diskInfo.PSIsContainer -or $diskInfo.LinkType -eq 'HardLink' -or ($diskInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original native resource disk required'}
  $identity=[ordered]@{hypervId=$vm.Id.ToString();hardware=$owner.vmId;configuration=$vm.ConfigurationLocation;generation=$vm.Generation;diskPath=$drives[0].Path;diskIdentifier=$vhd.DiskIdentifier.ToString();diskParent=$vhd.ParentPath}
  $diskStamp=[ordered]@{identifier=$vhd.DiskIdentifier.ToString();bytes=[long]$diskInfo.Length;written=$diskInfo.LastWriteTimeUtc.ToFileTimeUtc().ToString();created=$diskInfo.CreationTimeUtc.ToFileTimeUtc().ToString()}
  $configuration=[ordered]@{identity=$identity;cpu=[int]$cpu.Count;memory=[long]$memory.Startup;dynamic=[bool]$memory.DynamicMemoryEnabled}
  foreach($row in @(@{name='identitySha256';value=$identity},@{name='diskSha256';value=$diskStamp},@{name='configurationSha256';value=$configuration})){$sha=[Security.Cryptography.SHA256]::Create();try{$result[$row.name]=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($row.value|ConvertTo-Json -Compress -Depth 5))))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}}
 }
 Result $result;exit
}
if($r.action -ceq 'open'){Closed $r.options 'kind';if($vm.State -notin @('Off','Saved','Running')){throw 'Stable original Hyper-V VM required'};if($vm.State -ne 'Running'){Start-VM -VM $vm|Out-Null};Result @{started=$true};exit}
if($r.action -ceq 'save'){
 Closed $r.options 'kind'
 if($vm.State -notin @('Running','Saved','Off')){throw 'Stable original Hyper-V VM required before saving'}
 $beforeSave=$vm.State.ToString()
 if($vm.State -eq 'Running'){Save-VM -VM $vm -Confirm:$false -ErrorAction Stop|Out-Null}
 $saved=Get-VM -Id $vm.Id -ErrorAction Stop
 if($saved.Id -ne $vm.Id -or $saved.State.ToString() -cne $(if($beforeSave -ceq 'Off'){'Off'}else{'Saved'})){throw 'Original Hyper-V saved state remains unconfirmed'}
 Result @{state=$saved.State.ToString()};exit
}
if($r.action -ceq 'stop'){Closed $r.options 'kind';if($vm.State -eq 'Running'){Stop-VM -VM $vm -Confirm:$false|Out-Null};Result @{requested=$true};exit}
if($r.action -ceq 'resources'){
 Closed $r.options 'cpuCount,display,memoryMiB'
 foreach($key in @('cpuCount','memoryMiB')){if($r.options.$key -isnot [int] -and $r.options.$key -isnot [long]){throw 'Integer native resource change required'}}
 if($r.options.cpuCount -gt [Math]::Min(64,[Environment]::ProcessorCount-1) -or $r.options.memoryMiB -gt [Math]::Min(131072,[Math]::Floor([double]$computer.TotalPhysicalMemory/1MB)-2048)){throw 'Available native host resources required'}
 if($vm.State -ne 'Off' -or $null -ne $r.options.display -or $r.options.cpuCount -lt 1 -or $r.options.cpuCount -gt 64 -or $r.options.memoryMiB -lt 4096 -or $r.options.memoryMiB -gt 131072){throw 'Stopped native resource change required'}
 Set-VMProcessor -VM $vm -Count $r.options.cpuCount;Set-VMMemory -VM $vm -StartupBytes ([int64]$r.options.memoryMiB*1MB)
 Result @{saved=$true};exit
}
if($r.action -ceq 'prepare'){
 Closed $r.options 'passwordFile,retry,user'
 if($r.options.retry -isnot [bool] -or $vm.State -ne 'Off' -or $r.options.user -cnotin @('aglit','admin') -or [IO.Path]::GetDirectoryName($r.options.passwordFile) -ine $r.root -or [IO.Path]::GetFileName($r.options.passwordFile) -cnotmatch '^guest-password-[a-f0-9-]{36}\.tmp$'){throw 'New owned Hyper-V preparation required'}
 $password=(Get-Content -LiteralPath $r.options.passwordFile -Raw).TrimEnd([char]13,[char]10)
 $credential=New-Object Management.Automation.PSCredential($r.options.user,(ConvertTo-SecureString $password -AsPlainText -Force))
 $program=Join-Path $PSScriptRoot 'provision-windows-virtual-disk.ps1'
 if($r.options.retry){
  try{& (Join-Path $PSScriptRoot 'repair-new-windows-virtual-disk-boot.ps1') -ExpectedHostName $computer.Name -ExpectedHostModel $computer.Model -VhdPath $disk -ExpectedDiskBytes (Get-VHD -Path $disk).Size -InspectOnly|Out-Null}
  catch{& $program -ExpectedHostName $computer.Name -ExpectedHostModel $computer.Model -VhdPath $disk -IsoPath $image -IsoSha256 $owner.imageSha256 -ImageIndex 1 -GuestComputerName ('aglit-'+$owner.vmId.Substring(0,8)) -GuestCredential $credential -DeferBootFiles -ResumeEmptyPartition|Out-Null}
 }else{
  & $program -ExpectedHostName $computer.Name -ExpectedHostModel $computer.Model -VhdPath $disk -IsoPath $image -IsoSha256 $owner.imageSha256 -ImageIndex 1 -GuestComputerName ('aglit-'+$owner.vmId.Substring(0,8)) -GuestCredential $credential -DeferBootFiles|Out-Null
 }
 $credential=$null;$password=$null
 $layout=& (Join-Path $PSScriptRoot 'repair-new-windows-virtual-disk-boot.ps1') -ExpectedHostName $computer.Name -ExpectedHostModel $computer.Model -VhdPath $disk -ExpectedDiskBytes (Get-VHD -Path $disk).Size -InspectOnly
 Result $layout;exit
}
if($r.action -ceq 'prepare-pe'){
 Closed $r.options 'answerSha256,nonce,windowsPartition'
 if($vm.State -ne 'Off' -or $r.options.nonce -cnotmatch $v4 -or $r.options.answerSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.options.windowsPartition -notin @(3,4) -or (Test-Path -LiteralPath (Join-Path $folder 'native-preparation.json'))){throw 'New owned Windows installer boot required'}
 $answerImage=Join-Path $folder ('boot-repair-'+$r.options.nonce+'.iso')
 & (Join-Path $PSScriptRoot 'complete-new-windows-guest-boot.ps1') -VmId $vm.Id -ExpectedName $vm.Name -VhdPath $disk -ExpectedDiskBytes (Get-VHD -Path $disk).Size -WindowsImage $image -AnswerImage $answerImage -Nonce $r.options.nonce -WindowsPartition $r.options.windowsPartition -WindowsSha256 $owner.imageSha256 -AnswerSha256 $r.options.answerSha256|Out-Null
 [IO.File]::WriteAllText((Join-Path $folder 'native-preparation.json'),(@{hypervId=$owner.hypervId;vmId=$owner.vmId;state='prepared'}|ConvertTo-Json -Compress))
 Result @{prepared=$true};exit
}
if($r.action -ceq 'run'){Closed $r.options 'data,passwordFile,scope,source,timeoutMs,user'}else{Closed $r.options 'destination,passwordFile,source,user'}
if($vm.State -ne 'Running' -or $r.options.user -cnotin @('aglit','admin') -or [IO.Path]::GetDirectoryName($r.options.passwordFile) -ine $r.root -or [IO.Path]::GetFileName($r.options.passwordFile) -cnotmatch '^guest-password-[a-f0-9-]{36}\.tmp$'){throw 'Original running Hyper-V guest transport required'}
$password=(Get-Content -LiteralPath $r.options.passwordFile -Raw).TrimEnd([char]13,[char]10)
$credential=New-Object Management.Automation.PSCredential($r.options.user,(ConvertTo-SecureString $password -AsPlainText -Force));$password=$null
$session=$null
try{
 # Match New-GuestPSSessionWithRetry in the managed Windows installer.
 # PowerShell Direct can briefly reject the correct credential during cold boot.
 $sessionFailure=$null
 for($sessionAttempt=1;$sessionAttempt -le 5;$sessionAttempt++){
  try{$session=New-PSSession -VMId $vm.Id -Credential $credential -ErrorAction Stop;break}
  catch{$sessionFailure=$_;if($sessionAttempt -ge 5){break};Start-Sleep -Seconds ([Math]::Min(8,$sessionAttempt*2))}
 }
 if(!$session){throw $sessionFailure}
 $observed=Invoke-Command -Session $session -ScriptBlock { @{model=(Get-CimInstance Win32_ComputerSystem).Model;manufacturer=(Get-CimInstance Win32_ComputerSystem).Manufacturer;hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()} }
 if($observed.model -cne 'Virtual Machine' -or $observed.manufacturer -cne 'Microsoft Corporation' -or $observed.hardware -cne $owner.vmId){throw 'Actual original Hyper-V guest required'}
 if($r.action -ceq 'copy'){
  Invoke-Command -Session $session -ScriptBlock {
   param($destination)
   $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
   $root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
   $leaf=[IO.Path]::GetFileName($destination)
   if([IO.Path]::GetDirectoryName($destination) -cne $root -or $leaf -cnotmatch '^native-baseline-[a-f0-9]{64}\.zip$'){throw 'Original guest baseline destination required'}
   $parent=Get-Item -LiteralPath $root -Force;$parentAcl=Get-Acl -LiteralPath $root
   if(!$parent.PSIsContainer -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$parentAcl.AreAccessRulesProtected -or $parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original private guest baseline directory required'}
   foreach($rule in $parentAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private guest baseline access required'}}
   if(Test-Path -LiteralPath $destination){throw 'Existing guest destination preserved'}
  } -ArgumentList $r.options.destination
  # Reuse the managed Windows transport order: guest-file service, verify,
  # then PowerShell Direct. Retain a failed transfer instead of overwriting it.
  $sourceItem=Get-Item -LiteralPath $r.options.source -Force
  if($sourceItem.PSIsContainer -or ($sourceItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original host baseline file required'}
  $expectedLength=[long]$sourceItem.Length;$expectedSha=(Get-FileHash -LiteralPath $r.options.source -Algorithm SHA256).Hash
  $verifyCopiedBaseline= {
   param($destination,$length,$sha)
   if(!(Test-Path -LiteralPath $destination)){return $false}
   $st=Get-Item -LiteralPath $destination -Force
   if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -ne $length){return $false}
   return (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ceq $sha
  }
  $copied=$false;$transport='hyper-v-file-service'
  try{
   $components=@(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_GuestServiceInterfaceComponent -Filter ("SystemName='"+$vm.Id.ToString()+"'"))
   if($components.Count -ne 1){throw 'Original guest file service unavailable'}
   $service=@(Get-VMIntegrationService -VM $vm|Where-Object {([string]$_.Id) -ceq ([string]$components[0].DeviceID) -or (![string]::IsNullOrWhiteSpace($components[0].ElementName) -and $_.Name -ceq $components[0].ElementName)})
   if($service.Count -ne 1){throw 'Original guest file service unavailable'}
   if(!$service[0].Enabled){Enable-VMIntegrationService -VMIntegrationService $service[0]}
   # Host integration and the guest service must both be ready.
   Invoke-Command -Session $session -ScriptBlock {
    $service=Get-Service -Name vmicguestinterface -ErrorAction Stop
    if($service.Status -ne 'Running'){
     if((Get-CimInstance Win32_Service -Filter "Name='vmicguestinterface'").StartMode -eq 'Disabled'){Set-Service -Name vmicguestinterface -StartupType Manual}
     Start-Service -Name vmicguestinterface -ErrorAction Stop
     $service.WaitForStatus('Running',[TimeSpan]::FromSeconds(10))
    }
   }
   # Match managed transfer path creation; keep the reserved destination non-overwriting.
   Copy-VMFile -VM $vm -SourcePath $r.options.source -DestinationPath $r.options.destination -FileSource Host -CreateFullPath -ErrorAction Stop
   $copied=Invoke-Command -Session $session -ScriptBlock $verifyCopiedBaseline -ArgumentList $r.options.destination,$expectedLength,$expectedSha
  }catch{[Console]::Error.WriteLine('NativeBaselineCopyFallback='+$_.Exception.GetType().Name+':'+$_.Exception.HResult);$errorId=[string]$_.FullyQualifiedErrorId;if($errorId -cmatch '^[A-Za-z0-9_.,:-]{1,180}$'){[Console]::Error.WriteLine('NativeBaselineCopyErrorId='+$errorId)};$copied=$false}
  if(!$copied){
   $transport='powershell-direct'
   Invoke-Command -Session $session -ScriptBlock {
    param($destination)
    if(!(Test-Path -LiteralPath $destination)){return}
    $st=Get-Item -LiteralPath $destination -Force;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $destination
    if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Uncertain guest transfer preserved'}
    foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Uncertain guest transfer preserved'}}
    Move-Item -LiteralPath $destination -Destination ($destination+'.interrupted-'+[guid]::NewGuid().ToString()) -ErrorAction Stop
   } -ArgumentList $r.options.destination
   Copy-Item -LiteralPath $r.options.source -Destination $r.options.destination -ToSession $session
   if(!(Invoke-Command -Session $session -ScriptBlock $verifyCopiedBaseline -ArgumentList $r.options.destination,$expectedLength,$expectedSha)){throw 'Copied guest baseline bytes differ'}
  }
  Invoke-Command -Session $session -ScriptBlock {
   param($destination)
   $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
   $root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
   $leaf=[IO.Path]::GetFileName($destination)
   if([IO.Path]::GetDirectoryName($destination) -cne $root -or $leaf -cnotmatch '^native-baseline-[a-f0-9]{64}\.zip$'){throw 'Original guest baseline destination required'}
   $parent=Get-Item -LiteralPath $root -Force;$parentAcl=Get-Acl -LiteralPath $root
   if(!$parent.PSIsContainer -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$parentAcl.AreAccessRulesProtected -or $parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original private guest baseline directory required'}
   foreach($rule in $parentAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private guest baseline access required'}}
   $st=Get-Item -LiteralPath $destination -Force;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original copied baseline file required'}
   $acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
   foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
   Set-Acl -LiteralPath $destination -AclObject $acl
   if((Get-Acl -LiteralPath $destination).GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Copied guest baseline ownership required'}
  } -ArgumentList $r.options.destination
  [Console]::Error.WriteLine('NativeBaselineTransfer='+$transport)
  [Console]::Write('copied')
 }else{
  Closed $r.options.scope 'guestHardwareId,guestSid'
  if($r.options.scope.guestHardwareId -cne $owner.vmId -or $r.options.source -isnot [string] -or $r.options.source.Length -lt 1 -or $r.options.source.Length -gt 131072 -or $r.options.timeoutMs -lt 1000 -or $r.options.timeoutMs -gt 1500000){throw 'Bounded original guest program required'}
  $result=Invoke-Command -Session $session -ScriptBlock {
   param($source,$data,$scope,$timeoutMs)
   function AssertGuest {
    if((Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $scope.guestHardwareId -or ($scope.guestSid -and [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $scope.guestSid)){throw 'Original guest identity required'}
   }
   AssertGuest
   $file=Join-Path $env:TEMP ('aglit-operation-'+[guid]::NewGuid().ToString()+'.ps1')
   $child=$null
   try{
    $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    try{$encoding=[Text.UTF8Encoding]::new($true);$preamble=$encoding.GetPreamble();$stream.Write($preamble,0,$preamble.Length);$known=@([regex]::Matches($source,"throw '([A-Za-z0-9 .;:_/-]{1,160})'")|ForEach-Object{"'"+$_.Groups[1].Value+"'"});$prefix='[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$knownFailures=@('+($known -join ',')+')'+[Environment]::NewLine;$suffix=[Environment]::NewLine+'}catch{[Console]::Error.Write("GuestFailure:"+$_.Exception.GetType().Name+":"+$_.InvocationInfo.ScriptLineNumber+":guard"+[Array]::IndexOf($knownFailures,[string]$_.Exception.Message));exit 1}';$bytes=$encoding.GetBytes($prefix+'try {'+[Environment]::NewLine+$source+$suffix);$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
    $start=New-Object Diagnostics.ProcessStartInfo
    $start.FileName=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $start.Arguments='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'+$file+'"'
    $start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
    $child=New-Object Diagnostics.Process;$child.StartInfo=$start
    if(!$child.Start()){throw 'Owned guest program could not start'}
    $out=$child.StandardOutput.ReadToEndAsync();$err=$child.StandardError.ReadToEndAsync()
    $child.StandardInput.Write(($data|ConvertTo-Json -Compress -Depth 32));$child.StandardInput.Close()
    if(!$child.WaitForExit($timeoutMs)){$child.Kill();throw 'Owned guest program observation expired'}
    if($child.ExitCode -ne 0){$failure=$err.GetAwaiter().GetResult();if($failure -match 'PSSecurityException|running scripts is disabled'){throw 'Guest local script policy denied'};if($failure -match 'GuestFailure:([A-Za-z]+Exception):([0-9]+):guard(-?[0-9]+)'){throw ('Owned guest program failed '+$Matches[1]+':'+$Matches[2]+':guard'+$Matches[3])};throw 'Owned guest program failed'}
    AssertGuest
    $out.GetAwaiter().GetResult()
   }finally{if($child){if(!$child.HasExited){$child.Kill()};$child.Dispose()};if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file}}
  } -ArgumentList $r.options.source,$r.options.data,$r.options.scope,$r.options.timeoutMs
  [Console]::Write(($result -join [Environment]::NewLine))
 }
}finally{if($session){Remove-PSSession -Session $session};$credential=$null}
`;
