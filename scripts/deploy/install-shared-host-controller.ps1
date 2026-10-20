# Run the ordinary customer NSIS installer. Never changes a guest or grants access.
param(
 [Parameter(Mandatory=$true)][string]$Installer,
 [Parameter(Mandatory=$true)][string]$Manifest,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$Source,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Sha256,
 [switch]$AllowUnsignedWindows,
 [string]$ExpectedPublisherSubject='',
 [string]$ExpectedPublisherCertificateThumbprint='',
 [string]$ExpectedDeviceId='',
 [string]$ExpectedPublicKeyFingerprint='',
 [switch]$VerifyInstalled,
 [switch]$CurrentCustomer
)
$ErrorActionPreference='Stop'
# Only fixed phases and bounded native numbers may cross captured runner stderr.
$installPhase='input';$installerExit='none'
$currentProof=$null;$managedVBoxProof=$null;$managedVBoxState=$null;$currentHolds=[Collections.Generic.List[IDisposable]]::new()
trap {
 foreach($currentHeld in $currentHolds){$currentHeld.Dispose()}
 $nativeCode=0;$failure=$_.Exception
 for($depth=0;$failure -and $depth -lt 8;$depth++){
  if($failure -is [ComponentModel.Win32Exception]){$nativeCode=$failure.NativeErrorCode -band 65535;break}
  $failure=$failure.InnerException
 }
 [Console]::Error.WriteLine(('AGLIT_WINDOWS_HOST_INSTALL_FAILURE={0};win32={1};hresult={2};installerExit={3}' -f $installPhase,$nativeCode,($_.Exception.HResult -band 65535),$installerExit))
 exit 1
}
if($CurrentCustomer){. (Join-Path $PSScriptRoot 'current-customer-host-preservation.ps1')}
foreach($file in @($Installer,$Manifest)){$item=Get-Item -LiteralPath $file -Force;if(![IO.Path]::IsPathRooted($file) -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical shared installer input required'}}
if((Get-Item -LiteralPath $Manifest).Length -gt 16384){throw 'Bounded installer manifest required'}
$m=Get-Content -LiteralPath $Manifest -Raw|ConvertFrom-Json
$managed=$m.kind -ceq 'aglit-managed-host-installer';$stem=if($managed){'Aglit.Managed-'}else{'Aglit.Customer-'}
$manifestKeys='arch,fileName,kind,notarized,platform,sha256,signed,size,sourceCommit,version'
if($m.signed -isnot [bool]){throw 'Explicit Windows manifest signing mode required'}
if($managed){
 if(!$ExpectedDeviceId -or !$ExpectedPublicKeyFingerprint){throw 'Managed artifact requires original enrollment'}
 if(!$m.signed -and !$AllowUnsignedWindows){throw 'Explicit internal unsigned Windows policy required'}
}
if($m.signed){
 if($AllowUnsignedWindows){throw 'Signed Windows release cannot select unsigned policy'}
 $manifestKeys='arch,fileName,kind,notarized,platform,publisher,sha256,signed,size,sourceCommit,version'
 if(!$m.publisher -or (@($m.publisher.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'certificateThumbprint,subject' -or $m.publisher.subject -isnot [string] -or $m.publisher.subject.Length -gt 1024 -or $m.publisher.subject -cmatch '[\r\n\x00]' -or $m.publisher.subject -cnotmatch '(?:^|,\s*)CN=Aglit AI(?:,|$)' -or $m.publisher.certificateThumbprint -isnot [string] -or $m.publisher.certificateThumbprint -cnotmatch '^[A-F0-9]{40}$' -or $ExpectedPublisherSubject -cne $m.publisher.subject -or $ExpectedPublisherCertificateThumbprint -cne $m.publisher.certificateThumbprint){throw 'Exact protected Windows publisher pin required'}
}else{if(!$AllowUnsignedWindows -or $ExpectedPublisherSubject -or $ExpectedPublisherCertificateThumbprint){throw 'Signed Windows release cannot downgrade; existing unsigned policy required'}}
if((@($m.PSObject.Properties.Name|Sort-Object)-join ',') -cne $manifestKeys -or (!$managed -and $m.kind -cne 'aglit-customer-installer') -or $m.platform -cne 'windows' -or $m.arch -cne 'x64' -or $m.notarized -isnot [bool] -or $m.notarized -or $m.sourceCommit -cne $Source -or $m.sha256 -cne $Sha256 -or $m.version -cnotmatch '^\d+\.\d+\.\d+$' -or $m.fileName -cne ($stem+$m.version+'-windows-x64.exe') -or [IO.Path]::GetFileName($Installer) -cne $m.fileName){throw 'Exact shared customer installer required'}
if((Get-Item -LiteralPath $Installer).Length -ne $m.size -or (Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Sha256){throw 'Installer bytes differ'}
function Assert-ExpectedWindowsSignature([string]$Executable){
 $file=Get-Item -LiteralPath $Executable -Force
 if($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Actual native Windows executable required'}
 $signature=Get-AuthenticodeSignature -LiteralPath $Executable
 if($m.signed){if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -cne $ExpectedPublisherSubject -or $signature.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedPublisherCertificateThumbprint){throw 'Native Windows publisher signature rejected'};return 'authenticode-windows'}
 if($signature.Status -ne 'NotSigned'){throw 'Explicit unsigned artifact identity differs'}
 return 'explicit-unsigned-windows'
}
function Assert-CurrentCustomerWindowsExecutable([string]$Executable){
 if($m.signed){$null=Assert-ExpectedWindowsSignature $Executable;return}
 $file=Get-Item -LiteralPath $Executable -Force
 if($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Actual current native executable required'}
 # Existing unsigned NSIS policy permits Electron's retained vendor signature.
 if((Get-AuthenticodeSignature -LiteralPath $Executable).Status -notin @('Valid','NotSigned')){throw 'Current native executable signature invalid'}
}
$nativeSignature=Assert-ExpectedWindowsSignature $Installer
$target=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Aglit AI'
$enrollment=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed\host-vm-enrollment.json'
$enrollmentHash=$null;$vmId=$null;$vmState=$null;$enrolledDevice=$null;$enrolledKey=$null;$managedVBox=$false
function Assert-ManagedVBoxHostClosed {
 # A VBox update handoff is not implemented. Do not contact a legacy descriptor
 # or ask the app/broker to exit; defer until the real installed Host is closed.
 if($managedVBox -and @(Get-CimInstance Win32_Process -OperationTimeoutSec 5 -ErrorAction Stop|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase) -or !$_.ExecutablePath -and $_.Name -ceq 'Aglit AI.exe'}).Count){throw 'Live or unobservable managed VBox Host has no native update handoff; preserve it and defer apply'}
}
if($ExpectedDeviceId -or $ExpectedPublicKeyFingerprint){if($ExpectedDeviceId -cnotmatch '^[a-f0-9]{16}$' -or $ExpectedPublicKeyFingerprint -cnotmatch '^[a-f0-9]{64}$' -or !(Test-Path -LiteralPath $enrollment)){throw 'Exact original enrolled host required'}}
if(Test-Path -LiteralPath $enrollment){
 $item=Get-Item -LiteralPath $enrollment -Force;if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 32768){throw 'Bounded original enrollment required'}
 $owner=Get-Content -LiteralPath $enrollment -Raw|ConvertFrom-Json
 $managedVBox=$owner.kind -ceq 'aglit-managed-windows-vbox-enrollment-v1'
 if($CurrentCustomer){throw 'An administrative enrollment cannot use the local-customer update protocol'}
 if($managedVBox){
  if($managed){throw 'Managed VBox requires the full customer Host artifact'}
  # This must precede inspector invocation, pipe contact, staging and NSIS.
  Assert-ManagedVBoxHostClosed
  . (Join-Path $PSScriptRoot 'current-customer-host-preservation.ps1')
  $managedVBoxProof=Read-ManagedVBoxInstallPreservation
  $enrollmentHash=$managedVBoxProof.enrollmentSha256;$enrolledDevice=$managedVBoxState.binding.deviceId;$enrolledKey=$managedVBoxState.binding.publicKeyFingerprint
  if($ExpectedDeviceId -and ($enrolledDevice -cne $ExpectedDeviceId -or $enrolledKey -cne $ExpectedPublicKeyFingerprint)){throw 'Original registered VBox enrollment differs'}
 }else{
 $enrollmentHash=(Get-FileHash -LiteralPath $enrollment -Algorithm SHA256).Hash
 if($owner.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $owner.runtimeSid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Original enrolled runtime user required'}
 $enrolledDevice=$owner.deviceId;$enrolledKey=$owner.publicKeyFingerprint
 if($ExpectedDeviceId -and ($enrolledDevice -cne $ExpectedDeviceId -or $enrolledKey -cne $ExpectedPublicKeyFingerprint)){throw 'Original registered enrollment differs'}
 $hostUuid=[string](Get-CimInstance Win32_ComputerSystemProduct).UUID;$hostHash=[Security.Cryptography.SHA256]::Create();try{$hostBinding='customer-windows:'+([BitConverter]::ToString($hostHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($hostUuid.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$hostHash.Dispose()};if($owner.hostBinding -cne $hostBinding){throw 'Original physical host required'}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 foreach($path in @((Split-Path -Parent (Split-Path -Parent $enrollment)),(Split-Path -Parent $enrollment),$enrollment)){$acl=Get-Acl -LiteralPath $path;if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Administrator-owned original enrollment required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($rule.IdentityReference.Value -eq $sid -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Protected original enrollment required'}}}
 $vm=Get-VM -Id ([guid]$owner.vmId);if($vm.Name -cne $owner.vmName){throw 'Original VM binding changed'}
 $vmId=$vm.Id;$vmState=$vm.State
 }
}
if($CurrentCustomer -and ($managed -or $ExpectedDeviceId -or $ExpectedPublicKeyFingerprint -or $VerifyInstalled)){throw 'Current customer mode requires its full customer artifact and live native owner'}
function Read-InstalledHostController {
# Signed mode requires our exact publisher on the installed app. Explicit internal
# unsigned admission covers the NSIS installer only; Electron may retain its vendor signature.
$installedExecutable=Join-Path $target 'Aglit AI.exe'
$installedFile=Get-Item -LiteralPath $installedExecutable -Force
if($installedFile.PSIsContainer -or ($installedFile.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Actual installed Windows executable required'}
if($m.signed){$installedSignature=Assert-ExpectedWindowsSignature $installedExecutable;if($installedSignature -cne $nativeSignature){throw 'Installed Windows signature differs'}}
$entry=Get-Content -LiteralPath (Join-Path $target 'resources\customer-host-entry.json') -Raw|ConvertFrom-Json
if(($managed -and $entry.buildFlavor -cne 'managed-existing-vm') -or (!$managed -and $entry.PSObject.Properties.Name -contains 'buildFlavor')){throw 'Installed artifact flavor differs'}
if($entry.kind -cne 'aglit-customer-controller-entry-v1' -or $entry.sourceCommit -cne $Source -or $entry.version -cne $m.version){throw 'Installed shared host source differs'}
if($CurrentCustomer){
 Assert-CurrentCustomerWindowsExecutable $installedExecutable
 Assert-CurrentCustomerPreservation $currentProof
 $receipt=[ordered]@{kind='aglit-current-customer-host-install-v1';platform='win';sourceCommit=$Source;installerSha256=$Sha256;installedVersion=$m.version;nativeSignatureAdmitted=$nativeSignature;hostEntryAdmitted=$true;nativeCustodyPreserved=$true;guestRuntimeModified=$false;desktopVerified=$false;modelAccountsVerified=$false;guestPreservationSha256=$currentProof.guestSha256;vmId=$currentProof.owner.vmId;installationId=$currentProof.owner.installationId;powerState=$currentProof.powerState}
 Write-CurrentCustomerPackageProvenance $receipt $installedExecutable (Join-Path $target 'resources\customer-host-entry.json') $Manifest
 return $receipt|ConvertTo-Json -Compress
}
 if($managedVBox){
  Assert-CurrentCustomerWindowsExecutable $installedExecutable
  Assert-ManagedVBoxInstallPreservation $managedVBoxProof
  $receipt=[ordered]@{kind='aglit-managed-windows-vbox-host-install-v1';platform='win';sourceCommit=$Source;installerSha256=$Sha256;installedVersion=$m.version;nativeSignatureAdmitted=$nativeSignature;hostEntryAdmitted=$true;enrollmentPreserved=$true;nativeCustodyPreserved=$true;vmPreserved=$true;guestRuntimeModified=$false;desktopVerified=$false;modelAccountsVerified=$false;enrollmentSha256=$managedVBoxProof.enrollmentSha256;enrolledDeviceId=$enrolledDevice;enrolledPublicKeyFingerprint=$enrolledKey;vmId=$managedVBoxProof.owner.vmId;installationId=$managedVBoxProof.owner.installationId;powerState=$managedVBoxProof.powerState}
  Write-CurrentCustomerPackageProvenance $receipt $installedExecutable (Join-Path $target 'resources\customer-host-entry.json') $Manifest -ManagedVBox
  return $receipt|ConvertTo-Json -Compress
 }
if($enrollmentHash){if((Get-FileHash -LiteralPath $enrollment -Algorithm SHA256).Hash -cne $enrollmentHash){throw 'Original enrollment changed'};$vm=Get-VM -Id $vmId;if($vm.State -ne $vmState){throw 'Original VM power state changed'}}
return [ordered]@{kind='aglit-shared-host-controller-install-v1';platform='win';checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();sourceCommit=$Source;installerSha256=$Sha256;installedVersion=$m.version;nativeSignatureAdmitted=$nativeSignature;hostEntryAdmitted=$true;enrollmentPreserved=$true;vmPreserved=$true;guestRuntimeModified=$false;desktopVerified=$false;modelAccountsVerified=$false;enrolledDeviceId=$enrolledDevice;enrolledPublicKeyFingerprint=$enrolledKey}|ConvertTo-Json -Compress

}
if($VerifyInstalled){$installPhase='verify';try{Read-InstalledHostController}finally{foreach($currentHeld in $currentHolds){$currentHeld.Dispose()}};exit}
function Prepare-InstalledHostUpdate {
 if($managedVBox){Assert-ManagedVBoxHostClosed;Assert-ManagedVBoxInstallPreservation $managedVBoxProof;return}
 $running=@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase)})
 if(!$running.Count){if($CurrentCustomer){throw 'Running current native owner required'};return}
 if(!$CurrentCustomer -and !$enrollmentHash){throw 'Running unadopted host must be closed before updating'}
 $expectedExecutable=Join-Path $target 'Aglit AI.exe'
 if($CurrentCustomer){Assert-CurrentCustomerWindowsExecutable $expectedExecutable}
 $oldEntry=Get-Content -LiteralPath (Join-Path $target 'resources\customer-host-entry.json') -Raw|ConvertFrom-Json
 if($oldEntry.kind -cne 'aglit-customer-controller-entry-v1' -or $oldEntry.sourceCommit -cnotmatch '^[a-f0-9]{40}$'){throw 'Existing installed controller source required'}
 $descriptor=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host\managed-update-owner.json'
 $profile=Split-Path -Parent $descriptor
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 foreach($path in @($profile,$descriptor)){
  $item=Get-Item -LiteralPath $path -Force;$acl=Get-Acl -LiteralPath $path
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($path -ceq $profile -and !$acl.AreAccessRulesProtected) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Private current-user update owner required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private update owner access required'}}
 }
 $item=Get-Item -LiteralPath $descriptor -Force;if($item.PSIsContainer -or $item.Length -lt 1 -or $item.Length -gt 4096){throw 'Bounded private update owner required'}
 $descriptorHash=(Get-FileHash -LiteralPath $descriptor -Algorithm SHA256).Hash
 try{$d=Get-Content -LiteralPath $descriptor -Raw|ConvertFrom-Json}catch{throw 'Private native update owner malformed'}
 $descriptorKeys=if($CurrentCustomer){'broker,capability,endpoint,executable,installedSource,instanceId,kind,mode,owner,pid'}else{'broker,capability,endpoint,executable,installedSource,instanceId,kind,owner,pid'}
 if($CurrentCustomer -and $d.mode -cne 'current-customer'){throw 'Actual current customer update owner required'}
 if((@($d.PSObject.Properties.Name|Sort-Object)-join ',') -cne $descriptorKeys -or (@($d.owner.PSObject.Properties.Name)-join ',') -cne 'sid' -or (@($d.broker.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'creationTicks,executable,pid' -or $d.kind -cne 'aglit-host-update-owner-v1' -or $d.owner.sid -cne $sid -or $d.installedSource -cne $oldEntry.sourceCommit -or $d.executable -ine $expectedExecutable -or $d.pid -isnot [long] -and $d.pid -isnot [int] -or $d.pid -lt 1 -or $d.pid -gt 2147483647 -or $d.capability -cnotmatch '^[a-f0-9]{64}$' -or $d.instanceId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or $d.endpoint -cnotmatch '^\\\\\.\\pipe\\aglit-host-update-[a-f0-9]{64}$'){throw 'Closed original installed update owner required'}
 foreach($value in @($d.capability,$d.endpoint,$d.executable,$d.installedSource,$d.instanceId,$d.owner.sid,$d.broker.executable,$d.broker.creationTicks)){if($value -isnot [string]){throw 'Typed native update owner required'}}
 if($d.broker.creationTicks -cnotmatch '^[0-9]{1,19}$'){throw 'Native broker creation identity required'}
 $main=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$d.pid)
 if(!$main -or $main.ExecutablePath -ine $expectedExecutable -or (Invoke-CimMethod -InputObject $main -MethodName GetOwnerSid).Sid -cne $sid){throw 'Actual installed process owner required'}
 $mainProcess=[Diagnostics.Process]::GetProcessById([int]$d.pid);$null=$mainProcess.Handle;$mainBirth=$mainProcess.StartTime.ToUniversalTime().Ticks
 $pipe=$null;$brokerProcess=$null
 try{
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AglitHostUpdatePipePeer {
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint processId);
}
'@
  $pipeName=$d.endpoint.Substring('\\.\pipe\'.Length)
  $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$pipeName,[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::Asynchronous,[Security.Principal.TokenImpersonationLevel]::Identification)
  $pipe.Connect(5000)
  [uint32]$serverPid=0
  if(![AglitHostUpdatePipePeer]::GetNamedPipeServerProcessId($pipe.SafePipeHandle,[ref]$serverPid) -or $serverPid -ne $d.broker.pid){throw 'Actual native update broker required'}
  $expectedBroker=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $broker=Get-CimInstance Win32_Process -Filter ('ProcessId='+$serverPid)
  if(!$broker -or $d.broker.executable -ine $expectedBroker -or $broker.ExecutablePath -ine $expectedBroker -or $broker.ParentProcessId -ne $d.pid -or (Invoke-CimMethod -InputObject $broker -MethodName GetOwnerSid).Sid -cne $sid){throw 'Owned installed update broker required'}
  $brokerProcess=[Diagnostics.Process]::GetProcessById([int]$serverPid);$null=$brokerProcess.Handle
  if($brokerProcess.StartTime.ToUniversalTime().Ticks.ToString() -cne [string]$d.broker.creationTicks -or $brokerProcess.StartTime.ToUniversalTime().Ticks -lt $mainBirth -or $mainProcess.HasExited -or (Get-FileHash -LiteralPath $descriptor -Algorithm SHA256).Hash -cne $descriptorHash){throw 'Native update broker lifetime changed'}
  $requestId=[guid]::NewGuid().ToString()
  $request=[ordered]@{action='prepare-update';capability=$d.capability;installedSource=$d.installedSource;instanceId=$d.instanceId;requestId=$requestId}|ConvertTo-Json -Compress
  $encoding=[Text.UTF8Encoding]::new($false,$true);$bytes=$encoding.GetBytes($request+"`n")
  try{$pipe.Write($bytes,0,$bytes.Length);$pipe.Flush()}finally{[Array]::Clear($bytes,0,$bytes.Length);$request=$null;$d.capability=$null}
  $buffer=New-Object byte[] 4097;$size=0;$timer=[Diagnostics.Stopwatch]::StartNew();$ended=$false
  while(!$ended -and $size -lt $buffer.Length){
   $task=$pipe.ReadAsync($buffer,$size,1)
   if(!$task.Wait([Math]::Max(1,20000-[int]$timer.ElapsedMilliseconds))){throw 'Native update acknowledgement timed out'}
   if($task.Result -ne 1){break};if($buffer[$size] -eq 10){$ended=$true};$size++
   if($timer.ElapsedMilliseconds -ge 20000){throw 'Native update acknowledgement timed out'}
  }
  if(!$ended -or $size -gt 4096){throw 'Bounded native update acknowledgement required'}
  try{$ack=$encoding.GetString($buffer,0,$size)|ConvertFrom-Json}catch{throw 'Native acknowledgement malformed'}
  $ackKeys=if($CurrentCustomer){'instanceId,installedSource,kind,mode,pid,preservation,requestId,status'}else{'instanceId,installedSource,kind,pid,requestId,status'}
  if($CurrentCustomer -and $ack.mode -cne 'current-customer'){throw 'Actual current customer acknowledgement required'}
  if((@($ack.PSObject.Properties.Name|Sort-Object)-join ',') -cne $ackKeys -or $ack.kind -cne 'aglit-host-update-ack-v1' -or $ack.status -cne 'quiescent' -or $ack.installedSource -cne $d.installedSource -or $ack.instanceId -cne $d.instanceId -or $ack.requestId -cne $requestId -or $ack.pid -ne $d.pid){throw 'Native quiescence not acknowledged'}
  if($CurrentCustomer){$script:currentProof=$ack.preservation;Assert-CurrentCustomerPreservation $currentProof}
  $pipe.Dispose();$pipe=$null
  if(!$mainProcess.WaitForExit(20000)){throw 'Original host process did not exit; update stopped'}
  if(!$brokerProcess.WaitForExit(5000)){throw 'Original update broker remains active; update stopped'}
 }finally{if($pipe){$pipe.Dispose()};if($brokerProcess){$brokerProcess.Dispose()};$mainProcess.Dispose()}
 if(@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase)}).Count){throw 'Original host children remain active; update stopped'}
 if($CurrentCustomer){Assert-CurrentCustomerPreservation $currentProof}
 elseif((Get-FileHash -LiteralPath $enrollment -Algorithm SHA256).Hash -cne $enrollmentHash -or (Get-VM -Id $vmId).State -ne $vmState){throw 'Original VM/enrollment changed during detach'}
}

function Assert-HostInstallCapacity([string]$Target,[uint64]$RequiredBytes=12000000000) {
 # Operator-selected 10 GB reserve plus 2 GB start margin, not a reservation.
 if($RequiredBytes -lt 12000000000){throw 'Canonical native installation capacity required'}
 if(!('AglitHostInstallDiskV2' -as [type])){
  $null=Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;
public static class AglitHostInstallDiskV2 {
 [StructLayout(LayoutKind.Sequential)]
 private struct FileInfo {
  public uint Attributes;
  public System.Runtime.InteropServices.ComTypes.FILETIME Creation;
  public System.Runtime.InteropServices.ComTypes.FILETIME Access;
  public System.Runtime.InteropServices.ComTypes.FILETIME Write;
  public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
 }
 private sealed class HeldDirectory : IDisposable {
  public string Path;
  public SafeFileHandle Handle;
  public FileInfo Identity;
  public void Dispose(){if(Handle!=null){Handle.Dispose();}}
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 private static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]
 private static extern bool GetFileInformationByHandle(SafeFileHandle handle,out FileInfo information);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint length,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 private static extern uint GetLongPathName(string path,StringBuilder result,uint length);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 private static extern uint GetFileAttributes(string path);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 private static extern bool GetDiskFreeSpaceEx(string directory,out ulong available,out ulong total,out ulong free);
 private static string Normalize(string value){
  if(value.StartsWith(@"\\?\",StringComparison.Ordinal))value=value.Substring(4);
  return value.Length==3?value:value.TrimEnd('\\');
 }
 private static void AssertCanonical(string value){
  if(String.IsNullOrEmpty(value)||value.Length>32760||!Regex.IsMatch(value,@"^[A-Za-z]:\\")||
     !String.Equals(System.IO.Path.GetFullPath(value),value,StringComparison.OrdinalIgnoreCase))
   throw new IOException("Canonical local installation path required");
  foreach(string part in value.Substring(3).Split('\\')){
   if(part.EndsWith(".",StringComparison.Ordinal)||part.EndsWith(" ",StringComparison.Ordinal))
    throw new IOException("Canonical installation path components required");
  }
 }
 private static FileInfo Read(SafeFileHandle handle){
  FileInfo value;
  if(!GetFileInformationByHandle(handle,out value))throw new Win32Exception(Marshal.GetLastWin32Error());
  if((value.Attributes&0x10)==0||(value.Attributes&0x400)!=0)
   throw new IOException("Reparse or non-directory installation ancestor refused");
  return value;
 }
 private static bool Same(FileInfo a,FileInfo b){
  return a.Volume==b.Volume&&a.IndexHigh==b.IndexHigh&&a.IndexLow==b.IndexLow&&
   a.Creation.dwHighDateTime==b.Creation.dwHighDateTime&&a.Creation.dwLowDateTime==b.Creation.dwLowDateTime;
 }
 private static void AssertNativePath(string path,SafeFileHandle handle){
  StringBuilder final=new StringBuilder(32768);
  uint size=GetFinalPathNameByHandle(handle,final,(uint)final.Capacity,0);
  if(size==0||size>=final.Capacity||!String.Equals(Normalize(final.ToString()),Normalize(path),StringComparison.OrdinalIgnoreCase))
   throw new IOException("Native installation ancestor alias refused");
  StringBuilder expanded=new StringBuilder(32768);
  size=GetLongPathName(path,expanded,(uint)expanded.Capacity);
  if(size==0||size>=expanded.Capacity||!String.Equals(Normalize(expanded.ToString()),Normalize(path),StringComparison.OrdinalIgnoreCase))
   throw new IOException("Short installation ancestor alias refused");
 }
 private static HeldDirectory Open(string path){
  // FILE_READ_ATTRIBUTES, ShareRead|ShareWrite|ShareDelete, OPEN_EXISTING,
  // FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_BACKUP_SEMANTICS. No write access.
  SafeFileHandle handle=CreateFile(path,0x80,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
  if(handle.IsInvalid){int error=Marshal.GetLastWin32Error();handle.Dispose();throw new Win32Exception(error);}
  try{
   FileInfo identity=Read(handle);AssertNativePath(path,handle);
   return new HeldDirectory{Path=path,Handle=handle,Identity=identity};
  }catch{handle.Dispose();throw;}
 }
 public static ulong Available(string target){
  AssertCanonical(target);
  string ancestor=Normalize(target);int depth=0;
  while(!Directory.Exists(ancestor)){
   uint attributes=GetFileAttributes(ancestor);
   if(attributes!=0xffffffff)throw new IOException("Existing installation ancestor is not an ordinary accessible directory");
   int error=Marshal.GetLastWin32Error();
   if(error!=2&&error!=3)throw new Win32Exception(error);
   string parent=System.IO.Path.GetDirectoryName(ancestor);
   if(String.IsNullOrEmpty(parent)||String.Equals(parent,ancestor,StringComparison.OrdinalIgnoreCase)||++depth>32)
    throw new IOException("Native installation volume unavailable");
   ancestor=Normalize(parent);
  }
  List<HeldDirectory> held=new List<HeldDirectory>();
  try{
   string current=ancestor;
   while(!String.IsNullOrEmpty(current)){
    if(held.Count>=32)throw new IOException("Installation ancestor inventory bounded");
    held.Add(Open(current));
    string parent=System.IO.Path.GetDirectoryName(current);
    if(String.IsNullOrEmpty(parent))break;
    current=Normalize(parent);
   }
   ulong available,total,free;
   if(!GetDiskFreeSpaceEx(ancestor,out available,out total,out free))throw new Win32Exception(Marshal.GetLastWin32Error());
   foreach(HeldDirectory original in held){
    if(!Same(original.Identity,Read(original.Handle)))throw new IOException("Held installation directory identity changed");
    AssertNativePath(original.Path,original.Handle);
    using(HeldDirectory fresh=Open(original.Path)){
     if(!Same(original.Identity,fresh.Identity))throw new IOException("Installation directory was replaced during capacity inventory");
    }
   }
   return available;
  }finally{foreach(HeldDirectory item in held)item.Dispose();}
 }
}
'@
 }
 [uint64]$available=[AglitHostInstallDiskV2]::Available($Target)
 if($available -lt $RequiredBytes){throw 'Insufficient native disk headroom before Host installation; no installer started'}
}
$installPhase='capacity'
Assert-HostInstallCapacity $target
$installPhase='detach'
Prepare-InstalledHostUpdate
$installPhase='prepare'
if($managedVBox){Assert-ManagedVBoxHostClosed;Assert-ManagedVBoxInstallPreservation $managedVBoxProof}
$parent=Split-Path -Parent $target
if(!(Test-Path -LiteralPath $parent)){New-Item -ItemType Directory -Path $parent|Out-Null}
$parentItem=Get-Item -LiteralPath $parent -Force;if(!$parentItem.PSIsContainer -or ($parentItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original installation parent required'}
if(Test-Path -LiteralPath $target){
 $item=Get-Item -LiteralPath $target -Force;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Existing installation preserved'}
 $entry=Get-Content -LiteralPath (Join-Path $target 'resources\customer-host-entry.json') -Raw|ConvertFrom-Json
 if($entry.kind -cne 'aglit-customer-controller-entry-v1'){throw 'Existing non-controller application preserved'}
}
# NSIS updates the admitted target in place. Recovery is a fresh deploy; do not
# allocate or retain another complete previous application for rollback.
# Default same-user install; no per-machine elevation, VM account or new credential.
$installPhase='installer-custody'
$held=[IO.File]::Open($Installer,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 $hash=[Security.Cryptography.SHA256]::Create()
 try{$digest=([BitConverter]::ToString($hash.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
 if($digest -cne $Sha256){throw 'Installer changed before execution'}
 if($managedVBox){Assert-ManagedVBoxHostClosed;Assert-ManagedVBoxInstallPreservation $managedVBoxProof}
 $installPhase='capacity'
 Assert-HostInstallCapacity $target
 $installPhase='launch'
  $process=Start-Process -FilePath $Installer -ArgumentList @('/S',('/D='+$target)) -PassThru -WindowStyle Hidden
 $installPhase='wait'
 if(!$process.WaitForExit(1200000)){throw 'Installer did not finish; installation outcome requires review'}
 $installPhase='installer-exit'
 if($null -ne $process.ExitCode){$installerExit=[int]$process.ExitCode}
 if($process.ExitCode -ne 0){throw 'Shared installer failed; installation outcome requires review'}
}finally{$held.Dispose()}
$installPhase='verify'
try{Read-InstalledHostController}finally{foreach($currentHeld in $currentHolds){$currentHeld.Dispose()}}
