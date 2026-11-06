import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { container } from 'tsyringe';
import { PathManager } from '../../../utils/path-manager';
import { FileStorageManager } from '../file-storage-manager';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../../user/customer-guest-local-owner';
import { CustomerWindowsInferenceCustody } from '../../../../../electron/customer-windows-inference-custody';
import { assertCustomerNativeBrowserSession } from './customer-native-browser-client';
import { customerNativePublicAssetsSource, customerNativePublicAssetsGuardCount } from '../../../../../../host-setup-shared/src/contracts/customer-native-public-assets';
import { customerWindowsNativeAppConnection } from '../../../../../../host-app/electron/customer-windows-native-app-connection';
import { customerWindowsInitialCodexInstallSource } from './customer-windows-initial-codex';

const criticalFiles = Object.freeze([
  {path:'cua_node/bin/node_modules/@oai/browser-desktop/scripts/browser-service.mjs'},
  {path:'plugins/openai-bundled/plugins/chrome/extension-host/windows/x64/extension-host.exe'},
  {path:'plugins/openai-bundled/plugins/chrome/scripts/installManifest.mjs'},
  {path:'plugins/openai-bundled/plugins/chrome/scripts/browser-client.mjs'},
]);
const digest = (value:Buffer|string) => createHash('sha256').update(value).digest('hex');
const worker = customerNativePublicAssetsSource + String.raw`
let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',value=>{input+=value;if(input.length>16384)process.exit(1)});
process.stdin.on('end',()=>{try{
 const result=prepareCustomerNativePublicAssets(JSON.parse(input));
 if(result.prepared!==true||typeof result.pluginVersion!=='string'||!/^\d+\.\d+\.\d+$/.test(result.pluginVersion)||result.credentialFilesCreated!==false||result.nativeRuntimeHandoff!=='unverified'||typeof result.configurationSha256!=='string'||!/^[a-f0-9]{64}$/.test(result.configurationSha256))throw Error();
 process.stdout.write(JSON.stringify({state:'prepared',pluginVersion:result.pluginVersion,configurationSha256:result.configurationSha256}));
}catch{process.stdout.write(JSON.stringify({state:'failed',stage:customerNativePublicAssetsStage,guard:customerNativePublicAssetsGuard}));process.exitCode=1}});
`;
/** Source and hash are compiled together; neither tool input nor a receipt can
 * choose a program. A prepared receipt grants no native action or OS permission. */
export const customerWindowsNativePublicAssetWorkerSha256 = digest(worker);

const launchNativeApp = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'activationAllowed,manifestSha256,owner,packageFullName,pluginVersion,profile,vendorVersion' -or $r.activationAllowed -isnot [bool] -or $r.vendorVersion -cnotmatch '^\d+\.\d+\.\d+\.\d+$' -or $r.pluginVersion -cnotmatch '^\d+\.\d+\.\d+$' -or $r.manifestSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed native launch required'}
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class AglitNativeInteractiveOwner {
 [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
 [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
 [DllImport("kernel32.dll")] static extern bool ProcessIdToSessionId(uint pid,out uint session);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token,int kind,out uint value,uint length,out uint written);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 public static uint Session(){uint session;if(!ProcessIdToSessionId(GetCurrentProcessId(),out session)||session==0||session==0xffffffff||session!=WTSGetActiveConsoleSessionId())throw new Exception();IntPtr token;if(!OpenProcessToken(GetCurrentProcess(),8,out token))throw new Exception();try{uint elevated,written;if(!GetTokenInformation(token,20,out elevated,4,out written)||written!=4||elevated!=0)throw new Exception();}finally{CloseHandle(token);}return session;}
}
'@
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$session=[AglitNativeInteractiveOwner]::Session()
$profile=Join-Path (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest') 'profile'
function Assert-OriginalOwner {
 if($r.profile -cne $profile -or $r.owner.guestSid -cne $sid -or [AglitNativeInteractiveOwner]::Session() -ne $session -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original interactive native Guest required'}
 $file=Join-Path $profile 'native-local-owner.json'
 foreach($entry in @(@{path=$profile;directory=$true},@{path=$file;directory=$false})){
  $item=Get-Item -LiteralPath $entry.path -Force;$acl=Get-Acl -LiteralPath $entry.path
  if($item.PSIsContainer -ne $entry.directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Private original Guest required'}
  if(!$entry.directory -and ($item.Length -lt 1 -or $item.Length -gt 4096)){throw 'Bounded original Guest owner required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -cnotin @($sid,'S-1-5-18')){throw 'Original Guest grants preserved'}}
 }
 $marker=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
 if((@($marker.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'){throw 'Closed original Guest owner required'}
 foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$name -cne $r.owner.$name){throw 'Original Guest owner changed'}}
}
function Registered-Package {
 $packages=@(Get-AppxPackage -Name 'OpenAI.Codex')
 if($packages.Count -ne 1){throw 'Original signed Store package required'};$package=$packages[0]
 if($package.Status -ne 'Ok' -or $package.SignatureKind -ne 'Store' -or $package.Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $package.Version.ToString() -cne $r.vendorVersion -or $package.PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0' -or $package.PackageFullName -cne $r.packageFullName){throw 'Current signed Store package required'}
 $expected=Join-Path (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsApps') $package.PackageFullName
 if($package.InstallLocation -ine $expected){throw 'Canonical signed Store root required'}
 $manifest=Join-Path $expected 'AppxManifest.xml';$item=Get-Item -LiteralPath $manifest -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 1048576 -or (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.manifestSha256){throw 'Current native application manifest changed'}
 return $package
}
Assert-OriginalOwner
$package=Registered-Package
$manifest=Get-AppxPackageManifest -Package $package
$apps=@($manifest.Package.Applications.Application|Where-Object {$_.Id -ceq 'App'})
if($apps.Count -ne 1 -or $apps[0].Executable -inotmatch '^app[\\/]ChatGPT\.exe$' -or $apps[0].EntryPoint -cne 'Windows.FullTrustApplication'){throw 'Reviewed native application entry required'}
$target='shell:AppsFolder\'+$package.PackageFamilyName+'!'+$apps[0].Id
$name='Aglit Browser App '+$r.owner.installationId
$vendorMcp=Join-Path ([Environment]::GetFolderPath('UserProfile')) ('.codex\plugins\cache\openai-bundled\unified-computer-use\'+$r.pluginVersion+'\.mcp.json')
` + customerWindowsNativeAppConnection + String.raw`
$initialLive=Test-AglitNativeComputerConnection $vendorMcp $package.InstallLocation $sid
$image=Join-Path $package.InstallLocation ([string]$apps[0].Executable)
$present=0
foreach($process in @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'")){
 if([string]::IsNullOrWhiteSpace([string]$process.ExecutablePath)){throw 'Existing native application observation unavailable'}
 if($process.ExecutablePath -ieq $image){$processOwner=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid;if($processOwner.ReturnValue -ne 0 -or $processOwner.Sid -cne $sid -or $process.SessionId -ne $session){throw 'Existing native app owner preserved'};$present++}
}
$activated=$false
function Get-OwnedAppTask {
 $task=Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
 if(!$task){return $null}
 $account=[string]$task.Principal.UserId
 $taskSid=if($account -match '^S-1-'){(New-Object Security.Principal.SecurityIdentifier($account)).Value}else{(New-Object Security.Principal.NTAccount($account)).Translate([Security.Principal.SecurityIdentifier]).Value}
 if($taskSid -cne $sid -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or ![string]::IsNullOrEmpty([string]$task.Principal.GroupId) -or @($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -ine (Join-Path $env:SystemRoot 'explorer.exe') -or $task.Actions[0].Arguments -cne $target -or ![string]::IsNullOrEmpty([string]$task.Actions[0].WorkingDirectory) -or @($task.Triggers|Where-Object {$_}).Count -ne 0){throw 'Existing native app task preserved'}
 return $task
}
if(!$initialLive -and $r.activationAllowed){
 Assert-OriginalOwner;$current=Registered-Package
 if($current.InstallLocation -cne $package.InstallLocation){throw 'Native package changed'}
 $task=Get-OwnedAppTask
 if(!$task){
  $action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'explorer.exe') -Argument $target
  $principal=New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Principal $principal|Out-Null
 }
 Assert-OriginalOwner
 $task=Get-OwnedAppTask
 if(!$task){throw 'Owned native application task unavailable'}
 if($task.State -ne 'Running'){Start-ScheduledTask -TaskName $name -TaskPath '\';$activated=$true}
}
$ready=$initialLive;$deadline=[DateTime]::UtcNow.AddSeconds($(if($r.activationAllowed){45}else{0}))
while(!$ready -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 500;$ready=Test-AglitNativeComputerConnection $vendorMcp $package.InstallLocation $sid}
Assert-OriginalOwner;$current=Registered-Package
if($current.InstallLocation -cne $package.InstallLocation){throw 'Native package changed'}
[pscustomobject]@{state=$(if($ready){'live'}else{'unavailable'});initialConnection=$(if($initialLive){'live'}else{'not-live'});initialApp=$(if($present){'present'}else{'absent'});activationRequested=$activated;interactiveSession=[int]$session;packageFullName=$package.PackageFullName}|ConvertTo-Json -Compress
`;
export const customerWindowsNativeAppLaunchSha256=digest(launchNativeApp);
const initialMarker='\nfunction Registered-Package';
if(launchNativeApp.split(initialMarker).length!==2)throw Error('Fixed native initial-owner prelude required');
const initialInstallProgram=launchNativeApp.slice(0,launchNativeApp.indexOf(initialMarker)).replace(
 "'activationAllowed,manifestSha256,owner,packageFullName,pluginVersion,profile,vendorVersion' -or $r.activationAllowed -isnot [bool] -or $r.vendorVersion -cnotmatch '^\\d+\\.\\d+\\.\\d+\\.\\d+$' -or $r.pluginVersion -cnotmatch '^\\d+\\.\\d+\\.\\d+$' -or $r.manifestSha256 -cnotmatch '^[a-f0-9]{64}$'",
 ()=>"'operationId,owner,profile' -or $r.operationId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'")+String.raw`
Assert-OriginalOwner
if(@(Get-AppxPackage -Name 'OpenAI.Codex').Count){[Console]::Write('{"state":"existing"}');exit}
$parent=Join-Path (Join-Path $profile 'native-public-assets-v1') $r.operationId
$item=Get-Item -LiteralPath $parent -Force;$acl=Get-Acl -LiteralPath $parent
if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Original private initial setup required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -cnotin @($sid,'S-1-5-18')){throw 'Original initial setup grants preserved'}}
`+customerWindowsInitialCodexInstallSource+String.raw`
Assert-OriginalOwner
if($vendorPackage.PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0'){throw 'Official current-user package required'}
[Console]::Write('{"state":"registered"}')
`;
export const customerWindowsInitialCodexInstallSha256=digest(initialInstallProgram);

const vendorProbe = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$packages=@(Get-AppxPackage -Name 'OpenAI.Codex')
if($packages.Count -eq 0){[Console]::Write('{"state":"missing"}');exit}
if($packages.Count -ne 1 -or $packages[0].Status -ne 'Ok' -or $packages[0].SignatureKind -ne 'Store' -or $packages[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $packages[0].Version.ToString() -cnotmatch '^\d+\.\d+\.\d+\.\d+$' -or $packages[0].PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0'){
 [Console]::Write('{"state":"unsupported"}');exit
}
$package=$packages[0];$expected=Join-Path (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsApps') $package.PackageFullName
if($package.InstallLocation -ine $expected){throw 'Canonical registered native Store root required'}
$resources=Join-Path $expected 'app\resources'
 $files=@()
foreach($row in $r.files){
 $file=Join-Path $resources ($row.path.Replace('/','\'));$item=Get-Item -LiteralPath $file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 16777216){[Console]::Write('{"state":"unsupported"}');exit}
 $files+= [pscustomobject]@{path=$row.path;bytes=[long]$item.Length;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
}
$pluginVersion=$null
foreach($name in @('unified-computer-use','chrome')){
 $file=Join-Path $resources ('plugins\openai-bundled\plugins\'+$name+'\.codex-plugin\plugin.json')
 $item=Get-Item -LiteralPath $file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 65536){throw 'Bounded native plugin manifest required'}
 $manifest=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
 if($manifest.name -cne $name -or $manifest.version -cnotmatch '^\d+\.\d+\.\d+$' -or ($pluginVersion -and $manifest.version -cne $pluginVersion)){[Console]::Write('{"state":"unsupported"}');exit};$pluginVersion=[string]$manifest.version
}
$file=Join-Path $expected 'AppxManifest.xml';$item=Get-Item -LiteralPath $file -Force
if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 1048576){throw 'Bounded current Store manifest required'}
[pscustomobject]@{state='registered';resources=$resources;packageFullName=$package.PackageFullName;version=$package.Version.ToString();pluginVersion=$pluginVersion;manifestSha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant();files=$files}|ConvertTo-Json -Depth 5 -Compress
`;

// The child cannot receive its input until it belongs to this finite Job.
// Closing this runner on cancellation closes the Job and only its new subtree.
// Additive diagnostic-only v4 receipt fields; never used to admit native work.
const nativeAssetsRunnerFailureCategories = ['runner-input','worker-bytes','job-create','node-start','job-assign','worker-input','worker-wait','worker-deadline','worker-output','worker-exit'] as const;
type NativeAssetsFailureCategory = typeof nativeAssetsRunnerFailureCategories[number] | 'outer-deadline' | 'outer-helper' | 'outer-output' | 'cancelled' | 'asset-guard' | 'validation';
type NativeAssetsFailure = Readonly<{ version:1; phase:'pre-worker'|'worker-runner'|'post-worker'; category:NativeAssetsFailureCategory; elapsedMs:number; runnerElapsedMs?:number; workerExitCode?:number }>;
class NativeAssetsRunnerError extends Error {
  constructor(readonly category:NativeAssetsFailureCategory,readonly elapsedMs?:number,readonly workerExitCode?:number){super('Native public asset runner unavailable');}
}

const runWorker = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$clock=[Diagnostics.Stopwatch]::StartNew();$failure='runner-input';$workerExitCode=$null
try {
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class NativeAssetsJob {
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long a,b;public uint flags;public UIntPtr c,d;public uint e;public UIntPtr f;public uint g,h;}
 [StructLayout(LayoutKind.Sequential)] struct Io {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] struct Extended {public Basic basic;public Io io;public UIntPtr a,b,c,d;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,IntPtr value,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr value);
 public static IntPtr Create(){IntPtr job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw new Exception();var value=new Extended();value.basic.flags=0x2000;int size=Marshal.SizeOf(typeof(Extended));IntPtr memory=Marshal.AllocHGlobal(size);try{Marshal.StructureToPtr(value,memory,false);if(!SetInformationJobObject(job,9,memory,(uint)size)){CloseHandle(job);throw new Exception();}return job;}finally{Marshal.FreeHGlobal(memory);}}
}
'@
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'file,input,node,nodeBytes,nodeSha256,sha256'){throw 'Closed native asset worker required'}
$failure='worker-bytes'
foreach($entry in @(@{file=$r.file;sha=$r.sha256;bytes=0},@{file=$r.node;sha=$r.nodeSha256;bytes=$r.nodeBytes})){
 $item=Get-Item -LiteralPath $entry.file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($entry.bytes -and $item.Length -ne $entry.bytes) -or (Get-FileHash -LiteralPath $entry.file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $entry.sha){throw 'Fixed native asset worker bytes required'}
}
$failure='job-create'
$job=[NativeAssetsJob]::Create();$process=[Diagnostics.Process]::new();$started=$false
try{
 $failure='node-start'
 $process.StartInfo.FileName=$r.node;$process.StartInfo.Arguments='"'+$r.file+'"';$process.StartInfo.UseShellExecute=$false;$process.StartInfo.CreateNoWindow=$true
 $process.StartInfo.WorkingDirectory=[IO.Path]::GetDirectoryName($r.file)
 $process.StartInfo.RedirectStandardInput=$true;$process.StartInfo.RedirectStandardOutput=$true;$process.StartInfo.RedirectStandardError=$true
 if(!$process.Start()){throw 'Native asset worker unavailable'};$started=$true
 $failure='job-assign'
 if(![NativeAssetsJob]::AssignProcessToJobObject($job,$process.Handle)){throw 'Owned native worker Job required'}
 $failure='worker-input'
 $output=$process.StandardOutput.ReadToEndAsync();$errors=$process.StandardError.ReadToEndAsync()
 $process.StandardInput.Write($r.input);$process.StandardInput.Close()
 $failure='worker-wait'
 if(!$process.WaitForExit(35000)){$failure='worker-deadline';throw 'Native asset worker deadline'}
 $workerExitCode=[int]$process.ExitCode
 $failure='worker-output'
 $text=$output.GetAwaiter().GetResult();[void]$errors.GetAwaiter().GetResult()
 try {
  if([string]::IsNullOrWhiteSpace($text) -or $text.Length -gt 4096){throw 'Closed native worker output required'}
  $null=ConvertFrom-Json -InputObject $text -ErrorAction Stop
 } catch {if($workerExitCode -ne 0){$failure='worker-exit'};throw}
}finally{
 [void][NativeAssetsJob]::CloseHandle($job)
 if($started -and !$process.HasExited){try{$process.Kill();$process.WaitForExit(5000)|Out-Null}catch{}}
 $process.Dispose()
}
[Console]::Write($text)
} catch {
 $diagnostic=@{state='runner-failed';category=$failure;elapsedMs=[Math]::Min(40000,[Math]::Max(0,$clock.ElapsedMilliseconds))}
 if($null -ne $workerExitCode){$diagnostic.workerExitCode=[int]$workerExitCode}
 [Console]::Write(($diagnostic|ConvertTo-Json -Compress))
}
`;

export type CustomerWindowsNativeAssetsReceipt = Readonly<{
  kind:'aglit-customer-windows-native-assets-receipt-v4';operationId:string;employeeId:string;sessionId:string;
  ownerSha256:string;workerSha256:string;launchHelperSha256:string;initialInstallerSha256:string;
  vendor?:Readonly<{version:string;pluginVersion:string;packageFullName:string;manifestSha256:string;componentsSha256:string}>;
  initialInstall:'not-needed'|'requested'|'registered'|'existing-registration';
  state:'prepared'|'unsupported'|'failed';toolVerification:'not-performed';nativeRuntimeHandoff:'unverified'|'live-verified';
  recordedAt:string;stage?:number;guard?:number;nativeApp?:NativeAppConnection;
  configurationSha256?:string;failure?:NativeAssetsFailure;
}>;
type NativeAppConnection=Readonly<{state:'live'|'unavailable';initialConnection:'live'|'not-live';initialApp:'present'|'absent';activationRequested:boolean;interactiveSession:number;packageFullName:string}>;
export class CustomerWindowsNativeAssetMigrationError extends Error {
  constructor(readonly reason:'unsupported-vendor'|'owner-or-session-unavailable'|'worker-failed'|'native-app-unavailable'|'compatibility-required',readonly receipt?:CustomerWindowsNativeAssetsReceipt){
    super(reason==='unsupported-vendor'?'A valid current-user official Codex Store registration is unavailable.':
      reason==='compatibility-required'?'The current official Codex native component contract requires compatibility review. Existing configuration was preserved.':
      reason==='native-app-unavailable'?'The original signed Codex app did not provide its verified native connection before the deadline.':
      reason==='worker-failed'?'Native public asset preparation failed; existing permissions and unknown configuration were preserved.':'Original native Guest session authority is unavailable.');
  }
}
type Vendor = {state:'registered';resources:string;packageFullName:string;version:string;pluginVersion:string;manifestSha256:string;files:Array<{path:string;bytes:number;sha256:string}>};
let pending: {key:string;promise:Promise<CustomerWindowsNativeAssetsReceipt>} | undefined;

function powerShell(script:string,input:unknown,signal:AbortSignal,maximumMs:number):Promise<string>{
  const root=process.env.SystemRoot;
  if(!root||!path.win32.isAbsolute(root)||/[\r\n]/.test(root))throw Error('Native Windows system required');
  const env:NodeJS.ProcessEnv={SystemRoot:root,windir:root,PATH:path.win32.join(root,'System32'),
    USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA,APPDATA:process.env.APPDATA,
    AGLIT_LOCAL_GUEST:'1',AGLIT_USER_DATA_PATH:PathManager.getUserDataPath()};
  return new Promise((resolve,reject)=>{
    const child=spawn(path.win32.join(root,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='',length=0,failure:NativeAssetsFailureCategory|undefined;
    const stop=(category:NativeAssetsFailureCategory)=>{failure??=category;child.kill();};
    const cancel=()=>stop('cancelled');
    const timer=setTimeout(()=>stop('outer-deadline'),maximumMs);signal.addEventListener('abort',cancel,{once:true});
    child.stdout.on('data',value=>{length+=value.length;if(length>8192)stop('outer-output');else output+=value.toString();});child.stderr.resume();
    child.once('error',()=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);reject(new NativeAssetsRunnerError('outer-helper'));});
    child.once('close',code=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);if(code===0&&!failure&&!signal.aborted)resolve(output.trim());else reject(new NativeAssetsRunnerError(failure??(signal.aborted?'cancelled':'outer-helper')));});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(input));if(signal.aborted)cancel();
  });
}

/** Registry authorization must precede this call. IDs select an already-owned
 * configured agent/session; native SID/hardware/profile and SDK prove custody. */
async function ensureOriginalScope(scope:{employeeId:string;sessionId:string;signal?:AbortSignal}):Promise<CustomerWindowsNativeAssetsReceipt>{
  if(!scope||typeof scope!=='object'||Array.isArray(scope)||process.platform!=='win32'||process.arch!=='x64'||process.env.AGLIT_LOCAL_GUEST!=='1'||
    Object.keys(scope).some(key=>!['employeeId','sessionId','signal'].includes(key))||
    !/^[A-Za-z0-9_-]{1,128}$/.test(scope.employeeId)||!/^[A-Za-z0-9_-]{1,128}$/.test(scope.sessionId))
    throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
  const profile=PathManager.getUserDataPath(),owner=readCustomerGuestLocalOwner(profile);
  if(owner?.kind!=='customer-windows-local-guest-owner-v1')throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
  const custody=new CustomerWindowsInferenceCustody(profile,owner),ownerSha256=digest(JSON.stringify(owner));
  // Enclose missing-app download/registration as well as launch and asset work.
  // A caller's earlier cancellation always wins.
  const deadline=AbortSignal.timeout(20*60*1000);
  const signal=scope.signal?AbortSignal.any([scope.signal,deadline]):deadline;
  const assertScope=async()=>{
    signal.throwIfAborted();custody.assertOwner();custody.prove(profile,true);
    const receipt=await container.resolve(FileStorageManager).get<unknown>('customer-local-guest-configuration-v1','agent');
    if(!matchesCustomerGuestLocalConfigurationReceipt(receipt,owner)||receipt.employeeId!==scope.employeeId)throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
    const session=employeeStoragePath(profile,scope.employeeId,'sessions',scope.sessionId);PathManager.assertRuntimeOwnedSessionPath(session);
    await assertCustomerNativeBrowserSession(profile,scope.sessionId,signal);custody.assertOwner();signal.throwIfAborted();
  };
  await assertScope();
  const key=JSON.stringify([profile,ownerSha256,scope.employeeId,scope.sessionId]);
  if(pending){if(pending.key!==key)throw Error('Native public asset preparation is busy');const result=await pending.promise;await assertScope();return result;}
  const operation=Promise.resolve().then(async()=>{
    await assertScope();
    const directory=custody.directory(custody.directory(profile,'native-public-assets-v1'),randomUUID());
    const operationId=path.win32.basename(directory),receiptPath=path.win32.join(directory,'receipt.json');
    const startedAt=performance.now();
    let failurePhase:NativeAssetsFailure['phase']='pre-worker';
    const failureFacts=(category:NativeAssetsFailureCategory,runnerElapsedMs?:number,workerExitCode?:number):NativeAssetsFailure=>Object.freeze({version:1,phase:failurePhase,category,elapsedMs:Math.max(0,Math.min(20*60*1000,Math.round(performance.now()-startedAt))),...(runnerElapsedMs!==undefined?{runnerElapsedMs}:{}),...(workerExitCode!==undefined?{workerExitCode}:{})});
    let nativeApp:NativeAppConnection|undefined;
    let nativeConnectionVerified=false;
    let configurationSha256:string|undefined;
    let registered:Vendor|undefined,initialInstall:CustomerWindowsNativeAssetsReceipt['initialInstall']='not-needed';
    const record=(state:CustomerWindowsNativeAssetsReceipt['state'],facts:{stage?:number;guard?:number;failure?:NativeAssetsFailure}={})=>{
      const value:CustomerWindowsNativeAssetsReceipt=Object.freeze({kind:'aglit-customer-windows-native-assets-receipt-v4',operationId,
        employeeId:scope.employeeId,sessionId:scope.sessionId,ownerSha256,workerSha256:customerWindowsNativePublicAssetWorkerSha256,
        launchHelperSha256:customerWindowsNativeAppLaunchSha256,initialInstallerSha256:customerWindowsInitialCodexInstallSha256,initialInstall,
        ...(registered?{vendor:Object.freeze({version:registered.version,pluginVersion:registered.pluginVersion,packageFullName:registered.packageFullName,manifestSha256:registered.manifestSha256,componentsSha256:digest(JSON.stringify(registered.files))})}:{}),
        state,toolVerification:'not-performed',nativeRuntimeHandoff:nativeConnectionVerified?'live-verified':'unverified',
        recordedAt:new Date().toISOString(),...(nativeApp?{nativeApp}:{}),...(configurationSha256?{configurationSha256}:{}),...facts});
      custody.writeNew(receiptPath,Buffer.from(JSON.stringify(value)));return value;
    };
    const vendor=async():Promise<Vendor|'missing'|null>=>{
      await assertScope();const value=JSON.parse(await powerShell(vendorProbe,{files:criticalFiles},signal,15000));await assertScope();
      if(value&&Object.keys(value).join(',')==='state'&&value.state==='unsupported')return null;
      if(value&&Object.keys(value).join(',')==='state'&&value.state==='missing')return 'missing';
      if(!value||Object.keys(value).sort().join(',')!=='files,manifestSha256,packageFullName,pluginVersion,resources,state,version'||value.state!=='registered'||typeof value.version!=='string'||value.version.length>64||!/^\d+\.\d+\.\d+\.\d+$/.test(value.version)||
        value.packageFullName!=='OpenAI.Codex_'+value.version+'_x64__2p2nqsd0c76g0'||typeof value.resources!=='string'||!path.win32.isAbsolute(value.resources)||!value.resources.endsWith('\\WindowsApps\\'+value.packageFullName+'\\app\\resources')||
        typeof value.pluginVersion!=='string'||value.pluginVersion.length>64||!/^\d+\.\d+\.\d+$/.test(value.pluginVersion)||typeof value.manifestSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.manifestSha256)||
        !Array.isArray(value.files)||value.files.length!==criticalFiles.length||value.files.some((row:unknown,index:number)=>!row||typeof row!=='object'||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||
          (row as Vendor['files'][0]).path!==criticalFiles[index].path||!Number.isSafeInteger((row as Vendor['files'][0]).bytes)||(row as Vendor['files'][0]).bytes<1||(row as Vendor['files'][0]).bytes>16*1024*1024||typeof (row as Vendor['files'][0]).sha256!=='string'||!/^[a-f0-9]{64}$/.test((row as Vendor['files'][0]).sha256)))throw Error('Closed current official native assets required');
      return value;
    };
    try{
    let discovered=await vendor();
    if(discovered==='missing'){
      const initialFile=path.win32.join(directory,'initial-codex.ps1');custody.writeNew(initialFile,Buffer.from(initialInstallProgram));
      if(digest(custody.read(initialFile,256*1024))!==customerWindowsInitialCodexInstallSha256)throw Error('Fixed initial setup source required');
      await assertScope();initialInstall='requested';
      const output=JSON.parse(await powerShell(initialInstallProgram,{owner,profile,operationId},signal,14*60*1000));
      await assertScope();if(!output||Object.keys(output).join(',')!=='state'||!['registered','existing'].includes(output.state))throw Error('Closed current-user registration proof required');
      initialInstall=output.state==='registered'?'registered':'existing-registration';
      if(digest(custody.read(initialFile,256*1024))!==customerWindowsInitialCodexInstallSha256)throw Error('Initial setup source changed');
      discovered=await vendor();
    }
    if(!discovered||discovered==='missing')throw new CustomerWindowsNativeAssetMigrationError('unsupported-vendor',record('unsupported'));
    const before=discovered;registered=before;
    const launchFile=path.win32.join(directory,'launch-native-app.ps1');custody.writeNew(launchFile,Buffer.from(launchNativeApp));
    if(digest(custody.read(launchFile,256*1024))!==customerWindowsNativeAppLaunchSha256)throw Error('Fixed native launch source required');
    await assertScope();
    const launchInput={owner,profile,packageFullName:before.packageFullName,vendorVersion:before.version,pluginVersion:before.pluginVersion,manifestSha256:before.manifestSha256};
    const connection=JSON.parse(await powerShell(launchNativeApp,{activationAllowed:true,...launchInput},signal,65000));
    await assertScope();
    if(!connection||Object.keys(connection).sort().join(',')!=='activationRequested,initialApp,initialConnection,interactiveSession,packageFullName,state'||
      !['live','unavailable'].includes(connection.state)||!['live','not-live'].includes(connection.initialConnection)||!['present','absent'].includes(connection.initialApp)||
      typeof connection.activationRequested!=='boolean'||!Number.isSafeInteger(connection.interactiveSession)||connection.interactiveSession<1||connection.interactiveSession>=0xffffffff||
      connection.packageFullName!==before.packageFullName||connection.initialConnection==='live'&&connection.activationRequested)throw Error('Closed native connection witness required');
    const admittedConnection:NativeAppConnection=Object.freeze(connection);nativeApp=admittedConnection;
    if(digest(custody.read(launchFile,256*1024))!==customerWindowsNativeAppLaunchSha256||JSON.stringify(before)!==JSON.stringify(await vendor()))throw Error('Native launch witness changed');
    if(admittedConnection.state!=='live')throw new CustomerWindowsNativeAssetMigrationError('native-app-unavailable',record('failed'));
    const node=PathManager.getNodeExecutablePath();
    if(node!==PathManager.getRuntimePath('dist-electron','runtime','node.exe'))throw Error('Original bundled Node required');
    const nativeNode=()=>{
      const item=fs.lstatSync(node);
      if(!item.isFile()||item.isSymbolicLink()||item.nlink!==1||item.size<65536||item.size>256*1024**2||fs.realpathSync(node).toLowerCase()!==node.toLowerCase())throw Error('Original bundled Node occurrence required');
      return item;
    };
    const nodeHash=async()=>{
      const before=nativeNode(),handle=await fs.promises.open(node,'r'),hash=createHash('sha256'),buffer=Buffer.alloc(65536);
      const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
      try{
        if(stamp(before)!==stamp(await handle.stat()))throw Error('Bundled Node occurrence changed');
        let offset=0;for(;;){const part=await handle.read(buffer,0,buffer.length,offset);if(!part.bytesRead)break;hash.update(buffer.subarray(0,part.bytesRead));offset+=part.bytesRead;if(offset>before.size)throw Error('Bounded bundled Node required');}
        if(offset!==before.size||stamp(before)!==stamp(await handle.stat())||stamp(before)!==stamp(nativeNode()))throw Error('Bundled Node changed');
        return hash.digest('hex');
      }finally{await handle.close();}
    };
    const nodeBytes=nativeNode().size,nodeSha256=await nodeHash();
    const file=path.win32.join(directory,'worker.cjs');custody.writeNew(file,Buffer.from(worker));
    if(digest(custody.read(file,1024*1024))!==customerWindowsNativePublicAssetWorkerSha256)throw Error('Compiled native worker required');
    await assertScope();const witness=await vendor();if(JSON.stringify(before)!==JSON.stringify(witness))throw Error('Native Store registration changed');
    failurePhase='worker-runner';
    const runnerText=await powerShell(runWorker,{file,sha256:customerWindowsNativePublicAssetWorkerSha256,node,nodeBytes,nodeSha256,
      input:JSON.stringify({profile,resources:before.resources,vendorVersion:before.version})},signal,40000);
    let output:any;
    try{output=JSON.parse(runnerText);}catch{throw new NativeAssetsRunnerError('worker-output');}
    if(output?.state==='runner-failed'){
      if(!['category,elapsedMs,state','category,elapsedMs,state,workerExitCode'].includes(Object.keys(output).sort().join(','))||
        !nativeAssetsRunnerFailureCategories.includes(output.category)||!Number.isSafeInteger(output.elapsedMs)||output.elapsedMs<0||output.elapsedMs>40000||
        (Object.hasOwn(output,'workerExitCode')&&(!Number.isSafeInteger(output.workerExitCode)||output.workerExitCode<-2147483648||output.workerExitCode>2147483647)))
        throw new NativeAssetsRunnerError('worker-output');
      throw new NativeAssetsRunnerError(output.category,output.elapsedMs,output.workerExitCode);
    }
    failurePhase='post-worker';
    await assertScope();if(JSON.stringify(before)!==JSON.stringify(await vendor()))throw Error('Native Store registration changed');
    if(output&&Object.keys(output).sort().join(',')==='guard,stage,state'&&output.state==='failed'&&Number.isSafeInteger(output.stage)&&output.stage>=0&&output.stage<=20&&
      Number.isSafeInteger(output.guard)&&output.guard>=-1&&output.guard<customerNativePublicAssetsGuardCount)
      throw new CustomerWindowsNativeAssetMigrationError([3,10,12,13].includes(output.stage)?'compatibility-required':'worker-failed',record('failed',{stage:output.stage,guard:output.guard,failure:failureFacts('asset-guard')}));
    if(!output||Object.keys(output).sort().join(',')!=='configurationSha256,pluginVersion,state'||output.state!=='prepared'||output.pluginVersion!==before.pluginVersion||typeof output.configurationSha256!=='string'||!/^[a-f0-9]{64}$/.test(output.configurationSha256))throw new NativeAssetsRunnerError('worker-output');
    configurationSha256=output.configurationSha256;
    if(nativeNode().size!==nodeBytes||await nodeHash()!==nodeSha256)throw Error('Bundled Node changed');
    if(digest(custody.read(file,1024*1024))!==customerWindowsNativePublicAssetWorkerSha256)throw Error('Compiled native worker changed');
    if(digest(custody.read(launchFile,256*1024))!==customerWindowsNativeAppLaunchSha256)throw Error('Compiled native launch source changed');
    await assertScope();
    const finalConnection=JSON.parse(await powerShell(launchNativeApp,{activationAllowed:false,...launchInput},signal,20000));
    await assertScope();
    if(!finalConnection||Object.keys(finalConnection).sort().join(',')!=='activationRequested,initialApp,initialConnection,interactiveSession,packageFullName,state'||
      finalConnection.state!=='live'||finalConnection.initialConnection!=='live'||!['present','absent'].includes(finalConnection.initialApp)||finalConnection.activationRequested!==false||
      finalConnection.interactiveSession!==admittedConnection.interactiveSession||finalConnection.packageFullName!==admittedConnection.packageFullName)throw new CustomerWindowsNativeAssetMigrationError('native-app-unavailable',record('failed'));
    nativeConnectionVerified=true;
    await assertScope();return record('prepared');
    }catch(error){
      if(error instanceof CustomerWindowsNativeAssetMigrationError)throw error;
      // Rejected ownership must not authorize even a diagnostic write. Preserve
      // partial public software work for the reviewed idempotent next attempt.
      let receipt:CustomerWindowsNativeAssetsReceipt|undefined;
      try{await assertScope();receipt=record('failed',{failure:failureFacts(error instanceof NativeAssetsRunnerError?error.category:'validation',error instanceof NativeAssetsRunnerError?error.elapsedMs:undefined,error instanceof NativeAssetsRunnerError?error.workerExitCode:undefined)});}catch{/* No private/raw failure data is emitted. */}
      throw new CustomerWindowsNativeAssetMigrationError('worker-failed',receipt);
    }
  });
  pending={key,promise:operation};
  try{return await operation;}finally{if(pending?.promise===operation)pending=undefined;}
}

export async function ensureCustomerWindowsNativePublicAssets(scope:Parameters<typeof ensureOriginalScope>[0]):Promise<CustomerWindowsNativeAssetsReceipt>{
  try{return await ensureOriginalScope(scope);}
  catch(error){
    if(error instanceof CustomerWindowsNativeAssetMigrationError)throw error;
    // Paths, raw native output and configuration never become registry error text.
    throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
  }
}
