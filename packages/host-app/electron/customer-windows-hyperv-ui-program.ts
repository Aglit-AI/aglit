import { customerWindowsHyperVConfigurationLayout } from './customer-windows-hyperv-layout';
import {windowsDirectRemoteProgram,windowsDirectPipeline} from './customer-windows-direct-stream';
export const customerWindowsHyperVUiRemoteProgram=windowsDirectRemoteProgram(String.raw`$info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
   if($scope.guestUiFile -isnot [string]){throw 'Native temporary guest UI path must be a string'}
   if([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($scope.guestUiFile)).TrimEnd([char]92) -ine [IO.Path]::GetFullPath($env:TEMP).TrimEnd([char]92)){throw 'Original temporary guest UI directory required'}
   if([IO.Path]::GetFileName($scope.guestUiFile) -cnotmatch '^aglit-ui-[a-f0-9-]{36}\.ps1$'){throw 'Original temporary guest UI filename required'}
   $info.Arguments='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'+$scope.guestUiFile+'"'
   $info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true`);
const admission=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$reader=[IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.UTF8Encoding]::new($false,$true))
$first=$reader.ReadLine();if(!$first -or $first.Length -gt 32768){throw 'Bounded native UI scope required'}
$r=$first|ConvertFrom-Json
function Closed($value,$keys){if(!$value -or (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -cne (($keys.Split(',')|Sort-Object)-join ',')){throw 'Closed native Hyper-V operation required'}}
Closed $r 'action,options,record,root'
if($r.action -cne 'ui'){throw 'Native Hyper-V UI operation required'}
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
if($owner.phase -cne 'setup' -or $owner.hypervId -cnotmatch $v4){throw 'Completed native Hyper-V creation required'}
$vm=Get-VM -Id ([guid]$owner.hypervId)
if($vm.Name -cne ('aglit-'+$owner.vmId) -or $vm.Generation -ne 2 -or !(TestOriginalConfigurationLocation $vm.ConfigurationLocation)){throw 'Original private Hyper-V VM required'}
$drives=@(Get-VMHardDiskDrive -VM $vm)
if($drives.Count -ne 1 -or [IO.Path]::GetFullPath($drives[0].Path) -ine $disk){throw 'Original Hyper-V disk required'}

Closed $r.options 'passwordFile,user'
if($vm.State -ne 'Running' -or $r.options.user -cnotin @('aglit','admin') -or [IO.Path]::GetDirectoryName($r.options.passwordFile) -ine $r.root -or [IO.Path]::GetFileName($r.options.passwordFile) -cnotmatch '^guest-password-[a-f0-9-]{36}\.tmp$'){throw 'Original private UI credential required'}
$password=(Get-Content -LiteralPath $r.options.passwordFile -Raw).TrimEnd([char]13,[char]10)
$secret=ConvertTo-SecureString $password -AsPlainText -Force;$password=$null
$credential=New-Object Management.Automation.PSCredential($r.options.user,$secret)
[Console]::Error.WriteLine('HyperVUiStage=starting-session')
$session=New-PSSession -VMId $vm.Id -Credential $credential -ErrorAction Stop
[Console]::Error.WriteLine('HyperVUiStage=session-ready')
$credential=$null;$secret.Dispose();$secret=$null
$guestUiReceipt=Invoke-Command -Session $session -ScriptBlock {
 param($source)
 $file=Join-Path $env:TEMP ('aglit-ui-'+[guid]::NewGuid().ToString()+'.ps1')
 $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
 try{$bytes=[Text.UTF8Encoding]::new($false).GetBytes($source);$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
 @{path=$file}|ConvertTo-Json -Compress
} -ArgumentList ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'guest-ui.ps1')))
if(@($guestUiReceipt).Count -ne 1){throw 'One original guest UI receipt required'}
$guestUiPath=$guestUiReceipt|ConvertFrom-Json
Closed $guestUiPath 'path'
if($guestUiPath.path -isnot [string]){throw 'Native original guest UI path required'}
$guestUiFile=[string]$guestUiPath.path
[Console]::Error.WriteLine('HyperVUiStage=guest-file-ready')
`;
/** The same admitted original VM/credential stream, with one fixed source helper. */
export function customerWindowsHyperVDevelopmentStreamAdmission():string {
 return admission.replace("if($r.action -cne 'ui')", "if($r.action -cne 'development-source')")
  .replace("(Join-Path $PSScriptRoot 'guest-ui.ps1')", "(Join-Path $PSScriptRoot 'guest-development-forward.ps1')");
}
const scope=String.raw` $proof=$reader.ReadLine();if(!$proof -or $proof.Length -gt 16384){throw 'Bounded original guest UI proof required'};$scope=@{proof=($proof|ConvertFrom-Json);guestUiFile=$guestUiFile}|ConvertTo-Json -Compress -Depth 8;[Console]::Error.WriteLine('HyperVUiStage=private-proof-ready')`;
export const customerWindowsHyperVUiProgram=String.raw`
$session=$null;$ps=$null;$credential=$null;$secret=$null
try{
${admission}
${windowsDirectPipeline(customerWindowsHyperVUiRemoteProgram,scope,'hyperv-ui-remote.ps1')}
}catch{[Console]::Error.WriteLine(('HyperVUiFailure='+$_.Exception.GetType().Name+':'+$_.InvocationInfo.ScriptLineNumber+':'+$_.Exception.HResult));exit 1}
finally{if($secret){$secret.Dispose()};$credential=$null;if($ps){$ps.Dispose()};if($session -and $guestUiFile){Invoke-Command -Session $session -ScriptBlock {param($file)Remove-Item -LiteralPath $file} -ArgumentList $guestUiFile -ErrorAction SilentlyContinue};if($session){Remove-PSSession -Session $session -ErrorAction SilentlyContinue}}
`;
