import {startWindowsCustomerDevelopmentForward,closeWindowsCustomerDevelopmentForwards} from './customer-windows-development-forward';
import {getWindowsDevelopmentSourceCapability} from './customer-windows-development-capability';
import type {WindowsSourceDependencies,WindowsOriginalDevelopmentGuest} from './customer-windows-development-contract';
import {customerWindowsDevelopmentShellProgram} from './customer-windows-development-shell';
import {customerWindowsDevelopmentIncoming,customerWindowsDevelopmentStage,customerWindowsDevelopmentEnvelopeIncoming,customerWindowsDevelopmentStart,customerWindowsDevelopmentControlProgram,customerWindowsDevelopmentControlClient} from './customer-windows-development-generation';
import windowsDevelopmentSessionSchema from '../../host-setup-shared/src/contracts/customer-windows-development-session.schema.json';
import {validateCustomerMacFactorySourceValue} from './customer-mac-factory-contract';
const {parseDevelopmentGeneration}=require('../../host-setup-shared/src/contracts/customer-desktop-development.cjs');
import {customerWindowsDevelopmentRuntimeProgram,customerWindowsDevelopmentRuntimeActivation} from './customer-windows-development-runtime';
import type {CustomerWindowsRuntimeReload,CustomerWindowsRuntimeReloadResult} from '../../host-setup-shared/src/contracts/customer-windows-original-source-request';
import {customerWindowsNativeTabDiagnostic} from './customer-windows-native-tab-diagnostic';
import {customerWindowsNativeControlsDiagnostic} from './customer-windows-native-controls-diagnostic';
import {customerWindowsGuestUiRenewal} from './customer-windows-guest-ui-renewal';
import {customerWindowsDevelopmentSoftwareRetirement} from './customer-windows-development-software-retirement';
import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsGuestChatIdentity} from './customer-windows-guest-chat-identity';
import {customerWindowsHostTransport,customerWindowsHostTransportFile,customerWindowsHostTransportPlan} from './customer-windows-host-transport';
import {customerCliBootstrapResource} from './customer-cli-bootstrap';
import {customerWindowsCliBootstrapPlan,customerWindowsCliBootstrapInstall} from './customer-windows-cli-bootstrap';
import {recordCustomerWindowsReconnectFailure} from './customer-windows-reconnect-diagnostics';
import {customerWindowsDiskHeadroom} from './customer-windows-disk-headroom';
import {checkedWindowsDiskGeometry} from './customer-windows-disk-growth';
import {customerWindowsDevelopmentArchiveRetirement} from './customer-windows-development-archive-retirement';
import {customerWindowsDevelopmentObserver} from './customer-windows-development-observer';
import {customerWindowsModelDiagnostics} from './customer-windows-model-diagnostics';
import {customerWindowsDevelopmentCopyIdentity,customerWindowsDevelopmentSoftwareRefresh,customerWindowsDevelopmentStartupObservation,customerWindowsDevelopmentVendorObservation} from './customer-windows-development-software';
import {parseCustomerWindowsDevelopmentGuestBaseline,type CustomerWindowsDevelopmentGuestBaseline} from '../../host-setup-shared/src/contracts/customer-windows-guest-baseline-contract';
import { windowsRecordStorage, type CustomerWindowsStorage } from './customer-windows-record-storage';
import {parseCustomerWindowsPublicReleaseToolsProof,type CustomerPublicReleaseCheck} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import {windowsReleaseGuestProgram,WINDOWS_RELEASE_GUEST_NATIVE} from './customer-windows-release-guest';
import {managedWindowsReleaseGuestProgram} from './customer-windows-managed-release-guest';
import {parseManagedPublicReleaseToolsInput,completeManagedPublicReleaseToolsProof,managedPublicReleaseToolsProgram,type ManagedPublicReleaseToolsInput,type ManagedPublicReleaseToolsProof} from '../../host-setup-shared/src/contracts/managed-public-release-tools.cjs';
import fs from 'node:fs';
import {customerWindowsDefaultGuestCredential,validCustomerWindowsGuestCredential,validCustomerWindowsChosenPassword,type CustomerWindowsGuestUser} from './customer-windows-guest-credential-policy';
import {customerWindowsGuestProgram} from './customer-windows-guest-program';
import {installedCustomerWindowsGuestBaseline,customerWindowsInstallNativeBaseline,customerWindowsInstallDevelopmentBaseline,customerWindowsGuestArchivePath} from './customer-windows-guest-baseline-install';
import {customerWindowsGuestSignIn,type CustomerWindowsGuestSignInChoice} from './customer-windows-guest-sign-in';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import type {CustomerWindowsGuestLocalOwner} from '../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
import {customerWindowsCodexLoginState,customerWindowsSharedAppBootstrap,customerWindowsDevelopmentAppBootstrap,customerWindowsProviderCopy,customerWindowsApplicationCopyPlan} from './customer-windows-guest-bootstrap';
import type {CustomerWindowsAccountReference} from './customer-windows-accounts';
import {type CustomerWindowsCustody,runCustomerWindowsVerification,ensureCustomerWindowsPrivateDirectory} from './customer-windows-guest-custody';
import {readCustomerWindowsNativeReadiness} from './customer-windows-readiness';
import {CUSTOMER_DOWNLOAD_GUEST_OBSERVATION} from './customer-download-guest-observation';
import {openCustomerWindowsGuestUiLease} from './customer-windows-guest-ui-native';
import {openCustomerWindowsGuestUi} from './customer-windows-guest-ui';
import {assertCustomerManagedWindowsVBoxBinding,pinCustomerManagedWindowsVBoxBinding,type CustomerManagedWindowsVBoxBinding} from './customer-windows-managed-vbox';
import {pinManagedWindowsVBoxFiles,combineManagedWindowsVBoxPins,type ManagedWindowsVBoxPins} from './customer-windows-managed-vbox-bridge';
import {openManagedWindowsVBoxProductUi} from './customer-windows-managed-guest-ui';
import {managedWindowsVBoxViewerGrantProgram} from './customer-windows-managed-vbox-ui';
import {openCustomerManagedWindowsAssets} from './customer-windows-managed-assets';
import {prepareManagedWindowsVBoxPayload,sealManagedWindowsVBoxPayload,assertManagedWindowsVBoxRestored,bootstrapManagedWindowsVBoxApplication} from './customer-windows-managed-vbox-programs';
import {parseCustomerManagedWindowsVBoxEnrollment} from '../../host-setup-shared/src/contracts/customer-managed-windows-vbox';
import {parseCustomerManagedWindowsPayloadSealRequest} from '../../host-setup-shared/src/contracts/customer-managed-windows-payload-seal';
import {parseManagedWindowsDesktopReleaseChannel,parseManagedWindowsEmployeeRestorePlan,parseManagedWindowsEmployeeRestoreTools,parseManagedWindowsEmployeeRestoreResult,type ManagedWindowsDesktopReleaseChannel,
 managedWindowsEmployeeGuestRestoreProgram,managedWindowsEmployeeNodePath,managedWindowsEmployeeWorkerFiles} from '../../host-setup-shared/src/contracts/customer-managed-windows-employee-restore.cjs';
import {parseCustomerWindowsActivation,parseCustomerWindowsApplicationBootstrap,
 type CustomerWindowsActivationCheckpoint,type CustomerWindowsApplicationBootstrap} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';

// Bound only the admitted Desktop installation and Limited startup.
// Guest dependency setup and recovery run inside Desktop.
const customerWindowsApplicationBootstrapTimeoutMs=25*60*1000;
type ActivationCheckpoint=CustomerWindowsActivationCheckpoint;
type SecretRecord={kind:'customer-windows-provisioning-v1';sid:string;hostBinding:string;installationId:string;vmId:string;
  user:CustomerWindowsGuestUser;password:string;credentialPolicy?:'shared-admin-v1';state:'prepared'|'enrolled';enrollment?:CustomerWindowsGuestLocalOwner;signInMode?:'automatic'|'password';pendingPassword?:string;activationTracking?:1;activation?:ActivationCheckpoint};
const validGuestPassword=validCustomerWindowsChosenPassword;
const managedReleaseCollectors=new Set<string>();
export function assertCustomerManagedWindowsReleaseCollectorsClosed():void{if(managedReleaseCollectors.size)throw Error('Owned managed release collector closure remains unconfirmed');}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const guestIdentityScript=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$computer=Get-CimInstance Win32_ComputerSystem
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(!($computer.Model -ceq 'VirtualBox' -or ($computer.Model -ceq 'Virtual Machine' -and $computer.Manufacturer -ceq 'Microsoft Corporation')) -or $hardware -ne $r.hardwareId -or $sid -notmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'Original native Windows VM required'}
$os=Get-CimInstance Win32_OperatingSystem;$tpm=Get-CimInstance -Namespace root/cimv2/security/microsofttpm -ClassName Win32_Tpm
if($os.ProductType -ne 1 -or [int]$os.BuildNumber -lt 22000){throw 'Supported Windows 11 guest required'}
if(!$tpm){throw 'Guest TPM provider is not ready'}
if($tpm.SpecVersion -notmatch '^2\.0'){throw 'Guest TPM 2.0 required'}
if(!(Confirm-SecureBootUEFI)){throw 'Guest Secure Boot required'}
[pscustomobject]@{guestSid=$sid;guestHardwareId=$hardware;localAppData=[Environment]::GetFolderPath('LocalApplicationData');home=[Environment]::GetFolderPath('UserProfile')}|ConvertTo-Json -Compress
`;
const guestOwnerWriter=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or $hardware -ne $r.guestHardwareId -or $sid.Value -ne $r.guestSid){throw 'Original native Windows VM required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
$profile=Join-Path $parent 'profile'
function PrivateAcl($p,$isDirectory){
 $item=Get-Item -LiteralPath $p -Force
 if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native guest profile required'}
 if($isDirectory){$acl=New-Object Security.AccessControl.DirectorySecurity}else{$acl=New-Object Security.AccessControl.FileSecurity}
 $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($account in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){
  if($isDirectory){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
  else{$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($account,'FullControl','Allow')))}
 }
 Set-Acl -LiteralPath $p -AclObject $acl
}
foreach($p in @($parent,$profile)){
 if(Test-Path -LiteralPath $p){
  $item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
  if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected){throw 'Existing profile preserved'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing profile preserved'}}
 }else{New-Item -ItemType Directory -Path $p|Out-Null;PrivateAcl $p $true}
}
$file=Join-Path $profile 'native-local-owner.json'
$json=$r|ConvertTo-Json -Compress
if(Test-Path -LiteralPath $file){
 $item=Get-Item -LiteralPath $file -Force
 $acl=Get-Acl -LiteralPath $file
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.Length -gt 4096 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected -or (Get-Content -LiteralPath $file -Raw).Trim() -ne $json){throw 'Existing enrollment preserved'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing enrollment preserved'}}
}else{New-Item -ItemType File -Path $file|Out-Null;PrivateAcl $file $false;[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))}
[Console]::Write('enrolled')
`;
// Assertion never creates or repairs a missing enrollment/profile.
const guestOwnerAssertion=guestOwnerWriter
 .replace('New-Item -ItemType Directory -Path $p|Out-Null;PrivateAcl $p $true',"throw 'Existing native guest profile required'")
 .replace("New-Item -ItemType File -Path $file|Out-Null;PrivateAcl $file $false;[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))","throw 'Existing native guest enrollment required'");
// Same live OS/TPM/Secure Boot, SID, hardware and private enrollment checks in
// one guest invocation. No permission or identity result is cached.
const guestEnrollmentAssertion=guestIdentityScript
 .replace('$r.hardwareId','$r.guestHardwareId')
 .replace("[pscustomobject]@{guestSid=$sid;guestHardwareId=$hardware;localAppData=[Environment]::GetFolderPath('LocalApplicationData');home=[Environment]::GetFolderPath('UserProfile')}|ConvertTo-Json -Compress",'')+
 guestOwnerAssertion.replace('$r=[Console]::In.ReadToEnd()|ConvertFrom-Json','');
const guestProvisioningCleanup=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.guestHardwareId -or $sid -ne $r.guestSid){throw 'Original guest provisioning required'}
$winlogon=Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
if($winlogon.AutoAdminLogon -ne '0' -or $winlogon.DefaultPassword -or [int]$winlogon.AutoLogonCount -ne 0){throw 'Temporary automatic login not retired'}
# Remove only this generated answer at documented cached-answer locations.
# A foreign or changed cached answer is preserved and blocks completion.
foreach($relative in @('Panther\unattend.xml','Panther\Unattend\unattend.xml','System32\Sysprep\unattend.xml')){
 $file=Join-Path $env:SystemRoot $relative
 if(!(Test-Path -LiteralPath $file)){continue}
 $item=Get-Item -LiteralPath $file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 65536){throw 'Foreign cached answer preserved'}
 $text=[IO.File]::ReadAllText($file)
 $legacy=$text -match "Aglit's Windows guest answer template" -and $text -match 'Aglit Mini Computer'
 $native=$false
 if(!$legacy){
  $settings=New-Object Xml.XmlReaderSettings;$settings.DtdProcessing='Prohibit';$settings.XmlResolver=$null
  $reader=[Xml.XmlReader]::Create([IO.StringReader]::new($text),$settings)
  try{$xml=New-Object Xml.XmlDocument;$xml.XmlResolver=$null;$xml.Load($reader)}finally{$reader.Dispose()}
  $ns=New-Object Xml.XmlNamespaceManager($xml.NameTable);$ns.AddNamespace('u','urn:schemas-microsoft-com:unattend')
  $components=@($xml.SelectNodes('/u:unattend/u:settings/u:component',$ns))
  $computer=$xml.SelectSingleNode('/u:unattend/u:settings[@pass="specialize"]/u:component[@name="Microsoft-Windows-Shell-Setup"]/u:ComputerName',$ns)
  $shell=$xml.SelectSingleNode('/u:unattend/u:settings[@pass="oobeSystem"]/u:component[@name="Microsoft-Windows-Shell-Setup"]',$ns)
  if($shell){
   $accounts=@($shell.SelectNodes('u:UserAccounts/u:LocalAccounts/u:LocalAccount',$ns))
   $commands=@($shell.SelectNodes('u:FirstLogonCommands/u:SynchronousCommand/u:CommandLine',$ns)|ForEach-Object {$_.InnerText})
   $expected=@('reg.exe add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v AutoLogonCount /t REG_DWORD /d 0 /f','reg.exe add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v AutoAdminLogon /t REG_SZ /d 0 /f','reg.exe delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v DefaultPassword /f')
   # Recognize the first local-dev bootstrap's retired command as inert data.
   # It is compared by its reviewed digest and is never executed again.
   $oldCommand=$false
   if($commands.Count -eq 1 -and $r.developmentCleanupSha256 -ceq '91ab8f911343c4b829bc4b0363909b21f50f9099b8c34440997011b05e5d38cb'){
    $sha=[Security.Cryptography.SHA256]::Create()
    try{$oldCommand=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($commands[0])))).Replace('-','').ToLowerInvariant() -ceq $r.developmentCleanupSha256}finally{$sha.Dispose()}
   }
   $native=$components.Count -eq 3 -and $computer.InnerText -ceq ('aglit-'+$r.guestHardwareId.Substring(0,8)) -and $accounts.Count -eq 1 -and $accounts[0].Name -ceq $r.user -and $accounts[0].Group -ceq 'Administrators' -and $shell.AutoLogon.Username -ceq $r.user -and (($commands.Count -eq 3 -and ($commands -join [char]0) -ceq ($expected -join [char]0)) -or $oldCommand)
  }
 }
 if(!$legacy -and !$native){throw 'Foreign cached answer preserved'}
 Remove-Item -LiteralPath $file -Force
}
[Console]::Write('retired')
`;
const localSdkScript=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or $hardware -ne $r.owner.guestHardwareId -or $sid -ne $r.owner.guestSid){throw 'Native guest identity changed'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$marker=Get-Content -LiteralPath (Join-Path $profile 'native-local-owner.json') -Raw|ConvertFrom-Json
foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$name -ne $r.owner.$name){throw 'Native guest enrollment changed'}}
if($r.path -notin @('/customer-guest/configuration','/customer-guest/session-authority')){throw 'Native SDK operation unavailable'}
$file=Join-Path $profile 'ipc\sdk-ipc.json'
# Match managed startup: observe the actual local runtime before configuration.
$deadline=[DateTime]::UtcNow.AddSeconds(75);$ready=$false
while([DateTime]::UtcNow -lt $deadline){
 if(Test-Path -LiteralPath $file){
  try{$probe=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/health');$probe.AllowAutoRedirect=$false;$probe.Timeout=2000;$probe.ReadWriteTimeout=2000;$reply=$probe.GetResponse();try{$ready=[int]$reply.StatusCode -eq 200}finally{$reply.Dispose()}}catch{$ready=$false}
  if($ready){break}
 }
 Start-Sleep -Milliseconds 500
}
if(!$ready){
 $exe=Join-Path (Split-Path -Parent $profile) 'application\Aglit AI.exe'
 $cliRoot=Join-Path (Split-Path -Parent $profile) 'cli-installation';$cliReceipt=Join-Path $cliRoot 'installation.json'
 if(Test-Path -LiteralPath $cliReceipt){
  [AglitPrivateGuestFile]::Verify($cliReceipt,$sid,$true)
  if((Get-Item -LiteralPath $cliReceipt).Length -gt 65536){throw 'Bounded original CLI receipt required'}
  $selected=Get-Content -LiteralPath $cliReceipt -Raw|ConvertFrom-Json
  $ownerSha=(Get-FileHash -LiteralPath (Join-Path $profile 'native-local-owner.json') -Algorithm SHA256).Hash.ToLowerInvariant()
  if($selected.kind -cne 'aglit-computer-use-installation-v1' -or $selected.root -cne $cliRoot -or $selected.profile -cne $profile -or $selected.miniComputerBootstrapVersion -ne 1 -or $selected.miniComputerOwnerSha256 -cne $ownerSha -or $selected.executable -isnot [string] -or [IO.Path]::GetFullPath($selected.executable) -cne $selected.executable -or [IO.Path]::GetFileName($selected.executable) -cne 'Aglit AI.exe' -or !($selected.executable.StartsWith((Join-Path $cliRoot 'runtime')+'\',[StringComparison]::Ordinal) -or $selected.executable.StartsWith((Join-Path $cliRoot 'runtimes')+'\',[StringComparison]::Ordinal))){throw 'Original CLI runtime selection unavailable'}
  $exe=$selected.executable
 }
 $processes=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {$_.ExecutablePath -ceq $exe})
 if(!$processes.Count){throw 'Guest Desktop did not stay running'}
 if(!@($processes|Where-Object {$_.SessionId -gt 0}).Count){throw 'Guest Desktop needs its interactive session'}
 throw 'Guest Desktop SDK did not become ready'
}
$item=Get-Item -LiteralPath $file -Force
if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.Length -gt 16384){throw 'Private native SDK unavailable'}
$acl=Get-Acl -LiteralPath $file
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid){throw 'Private native SDK unavailable'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native SDK unavailable'}}
$cfg=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
if(!$cfg.token -or $cfg.token.Length -gt 16384){throw 'Private native SDK unavailable'}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117'+$r.path)
$request.Method='POST';$request.AllowAutoRedirect=$false;$request.Timeout=8000;$request.ReadWriteTimeout=8000
$request.ContentType='application/json';$request.Headers.Add('x-aglit-sdk-authorization',[string]$cfg.token)
$bytes=[Text.Encoding]::UTF8.GetBytes(($r.body|ConvertTo-Json -Depth 12 -Compress));$request.ContentLength=$bytes.Length
$stream=$request.GetRequestStream();try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose();[Array]::Clear($bytes,0,$bytes.Length)}
$response=$request.GetResponse();try{
 if([int]$response.StatusCode -ne 200){throw 'Native SDK operation failed'}
 $reader=[IO.StreamReader]::new($response.GetResponseStream());$buffer=New-Object char[] 8193;$read=$reader.ReadBlock($buffer,0,8193)
 if($read -gt 8192){throw 'Native SDK response too large'}
 [Console]::Write([string]::new($buffer,0,$read))
}finally{$response.Dispose()}
`;

/** Private guestcontrol authority; the factory exposes no password or arbitrary command IPC. */
export type CustomerWindowsDevelopmentApplication=(()=>Readonly<{baseline:CustomerWindowsDevelopmentGuestBaseline;archivePath:string}>)&{baselineForSource?:(sourceCommit:string)=>CustomerWindowsDevelopmentGuestBaseline|undefined;codexPackagePath?:()=>string|undefined;archiveRetirementCandidates?:()=>ReadonlyArray<{sourceCommit:string;sha256:string;bytes:number}>;canaryDiagnostic?:()=>string};
export class CustomerWindowsGuestRuntime {
 private readonly storage: ReturnType<typeof windowsRecordStorage>;
 constructor(private readonly deps:{custody:CustomerWindowsCustody;storage:CustomerWindowsStorage;assertRuntime():void;developmentApplication?:CustomerWindowsDevelopmentApplication;developmentSource?:WindowsSourceDependencies}){this.storage=windowsRecordStorage(deps.storage);}
 private async location(){this.deps.assertRuntime();if(!this.storage.isAvailable())throw new Error('Windows protected guest storage unavailable');return this.deps.custody.ownedPaths();}
 private async load():Promise<SecretRecord|null>{
  const paths=await this.location();const file=path.win32.join(paths.root,'guest-provisioning.dpapi');
  let stat:fs.Stats;try{stat=await fs.promises.lstat(file)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>16384||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw new Error('Private guest provisioning record required');
  const encrypted=await fs.promises.readFile(file);try{
   const v=JSON.parse(this.storage.decodeString(encrypted)) as SecretRecord;const owner=await (this.deps.custody.ownerMetadata?.()??this.deps.custody.ownerRecord());
   if(!v||v.kind!=='customer-windows-provisioning-v1'||v.sid!==owner.sid||v.hostBinding!==owner.hostBinding||v.installationId!==owner.installationId||v.vmId!==owner.vmId||!validCustomerWindowsGuestCredential(v)||!['prepared','enrolled'].includes(v.state))throw new Error('Original protected guest provisioning required');
   const allowed=new Set(['kind','sid','hostBinding','installationId','vmId','user','password','credentialPolicy','state','enrollment','signInMode','pendingPassword','activationTracking','activation']);
   if(Object.keys(v).some(key=>!allowed.has(key))||(v.signInMode!==undefined&&!['automatic','password'].includes(v.signInMode))||(v.pendingPassword!==undefined&&!validGuestPassword(v.pendingPassword)))throw new Error('Closed private provisioning record required');
   if(v.state==='enrolled'&&!v.enrollment)throw new Error('Actual native enrollment required');
   if(v.activationTracking!==undefined&&v.activationTracking!==1)throw new Error('Closed activation tracking required');
   if(v.activation!==undefined){if(!v.enrollment||v.state!=='enrolled')throw new Error('Closed native activation checkpoint required');v.activation=parseCustomerWindowsActivation(v.activation);}
   if(v.enrollment){const e=v.enrollment;if(Object.keys(e).sort().join(',')!=='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'||e.kind!=='customer-windows-local-guest-owner-v1'||e.installationId!==v.installationId||e.hostBinding!==v.hostBinding||e.vmId!=='aglit-'+v.vmId||e.guestHardwareId!==v.vmId||typeof e.guestSid!=='string'||!/^S-1-5-21-(\d+-){3}\d+$/.test(e.guestSid)||typeof e.enrollmentRevision!=='string'||!uuid.test(e.enrollmentRevision))throw new Error('Original native enrollment required');}
   return v;
  }finally{encrypted.fill(0);}
 }
 private async save(v:SecretRecord){const paths=await this.location();const encrypted=this.storage.encodeString(JSON.stringify(v));const temp=path.win32.join(paths.root,randomUUID()+'.dpapi.tmp');try{await fs.promises.writeFile(temp,encrypted,{flag:'wx'});await fs.promises.rename(temp,path.win32.join(paths.root,'guest-provisioning.dpapi'));}finally{encrypted.fill(0);}}
 private async admitManagedVBox(binding:CustomerManagedWindowsVBoxBinding){
  await assertCustomerManagedWindowsVBoxBinding(binding);
  const e=binding.enrollment,owner=await this.deps.custody.ownerRecord(),paths=await this.location();
  if(owner.sid!==e.runtimeSid||owner.hostBinding!==e.hostBinding||owner.installationId!==e.installationId||owner.vmId!==e.vmId||owner.imageSha256!==e.imageSha256)throw Error('Original Host-created managed VBox custody required');
  const native=await pinCustomerManagedWindowsVBoxBinding(binding);let held:ManagedWindowsVBoxPins=native;
  try{
  const files=await Promise.all([['current.json',e.currentSha256,4096],['guest-provisioning.dpapi',e.provisioningSha256,16384]].map(async([leaf,sha256,limit])=>{
   const file=path.win32.join(paths.root,String(leaf)),st=await fs.promises.lstat(file);
   if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>Number(limit)||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('Original managed VBox sealed custody required');
   return {path:file,bytes:st.size,sha256:String(sha256)};
  }));
   held=combineManagedWindowsVBoxPins(native,await pinManagedWindowsVBoxFiles(files));
   held.assertLive();await assertCustomerManagedWindowsVBoxBinding(binding);
   const v=await this.load(),n=v?.enrollment;
   if(!v||v.state!=='enrolled'||!n||v.sid!==e.runtimeSid||v.hostBinding!==e.hostBinding||v.installationId!==e.installationId||v.vmId!==e.vmId||v.credentialPolicy!=='shared-admin-v1'||v.pendingPassword||v.activation!==undefined||
    n.installationId!==e.installationId||n.hostBinding!==e.hostBinding||n.vmId!==e.vmName||n.guestSid!==e.guestSid||n.guestHardwareId!==e.guestHardwareId||n.enrollmentRevision!==e.enrollmentRevision)throw Error('Actual original sealed managed VBox owner required');
   await this.assertEnrolledVm(e.vmId);held.assertLive();
   return {record:v,held};
  }catch(error){await held.close();throw error;}
 }
 private async managedVBox<T>(binding:CustomerManagedWindowsVBoxBinding,action:(record:SecretRecord,held:ManagedWindowsVBoxPins)=>Promise<T>):Promise<T>{
  const admitted=await this.admitManagedVBox(binding);
  try{const result=await action(admitted.record,admitted.held);admitted.held.assertLive();await assertCustomerManagedWindowsVBoxBinding(binding);await this.assertEnrolledVm(binding.enrollment.vmId);admitted.held.assertLive();return result;}finally{await admitted.held.close();}
 }
 /** Native admission, safeStorage and actual current guest owner must all agree. */
 async assertManagedVBox(binding:CustomerManagedWindowsVBoxBinding):Promise<void>{await this.managedVBox(binding,async()=>{});}
 /** Fixed tools-only collector. The admitted binding supplies the native scope;
  * public selectors cannot choose code, paths, credentials or an agent. */
 async verifyManagedPublicReleaseTools(binding:CustomerManagedWindowsVBoxBinding,value:ManagedPublicReleaseToolsInput,signal:AbortSignal):Promise<ManagedPublicReleaseToolsProof>{
  const input=parseManagedPublicReleaseToolsInput(value),e=binding.enrollment;
  if(input.deviceId!==e.deviceId||input.fingerprint!==e.publicKeyFingerprint||input.expectedGuest?.sid!==e.guestSid||input.expectedGuest.hardwareId!==e.guestHardwareId)throw Error('Actual admitted managed release scope required');
  return this.managedVBox(binding,async(v,held)=>{
   const operationSignal=AbortSignal.any([signal,held.signal]);operationSignal.throwIfAborted();
   if(!v.enrollment)throw Error('Current native managed owner required');
   if(await this.runRecord(v,assertManagedWindowsVBoxRestored,{binding:e},operationSignal)!=='restored')throw Error('Original employee restore must complete before release verification');
   const node=installedCustomerWindowsGuestBaseline().files.find(row=>row.path==='resources/app.asar.unpacked/dist-electron/runtime/node.exe');
   if(!node)throw Error('Actual admitted managed guest Node required');
   const operationId=randomUUID(),program=managedPublicReleaseToolsProgram(input),scope={binding:e,owner:v.enrollment,operationId};
   managedReleaseCollectors.add(operationId);let closed=false;
   try{
    const output=await this.runRecord(v,managedWindowsReleaseGuestProgram,{action:'collect',...scope,node:{sha256:node.sha256,bytes:node.bytes},program,programSha256:createHash('sha256').update(program,'utf8').digest('hex')},operationSignal,1050000);
    // The fixed capsule returns only after Node exits and its kill-on-close job
    // closes. Keep an unresolved intent on any transport/custody failure.
    closed=true;operationSignal.throwIfAborted();held.assertLive();
    const proof=JSON.parse(output);if(!completeManagedPublicReleaseToolsProof(proof,'win32'))throw Error('Actual completed managed tool executions required');
    return proof;
   }finally{
    if(!closed){
     // Cancellation is an exact private operation, never a PID/command input.
     // Its durable marker fences a late launch and it joins the owned job.
     const result=await this.runRecord(v,managedWindowsReleaseGuestProgram,{action:'cancel',...scope},undefined,90000);
     if(result!=='closed')throw Error('Managed release collector closure unconfirmed');
     closed=true;
    }
    if(closed)managedReleaseCollectors.delete(operationId);
   }
  });
 }
 private async password<T>(v:SecretRecord,action:(file:string)=>Promise<T>):Promise<T>{
  const paths=await this.location();const file=path.win32.join(paths.root,'guest-password-'+randomUUID()+'.tmp');
  const bytes=Buffer.from(v.password+'\n');try{await fs.promises.writeFile(file,bytes,{flag:'wx'});return await action(file);}finally{bytes.fill(0);const stat=await fs.promises.lstat(file).catch(()=>null);if(stat?.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1)await fs.promises.unlink(file);}
 }
 async prepare(signal:AbortSignal):Promise<void>{
  if(await this.load())throw new Error('Existing guest provisioning preserved');
  const owner=await this.deps.custody.ownerRecord();const v:SecretRecord={kind:'customer-windows-provisioning-v1',sid:owner.sid,hostBinding:owner.hostBinding,installationId:owner.installationId,vmId:owner.vmId,...customerWindowsDefaultGuestCredential,state:'prepared',activationTracking:1};
  await this.save(v);await this.password(v,file=>this.deps.custody.prepareUnattended(file,v.user,signal));
 }
 /** Rebuild only the retained, stopped, not-yet-installed guest's answer media.
  * Native custody additionally rejects disks beyond the blank preparation size.
  */
 async resumeUnattendedPreparation(signal:AbortSignal):Promise<void>{
  signal.throwIfAborted();const v=await this.load();
  if(!v||v.state!=='prepared'||v.enrollment||v.activation||v.signInMode||v.pendingPassword)throw Error('Existing guest installation preserved');
  const owner=await this.deps.custody.ownerRecord();
  if(owner.vmId!==v.vmId||owner.installationId!==v.installationId||owner.sid!==v.sid||owner.hostBinding!==v.hostBinding)throw Error('Original prepared guest required');
  await this.password(v,file=>this.deps.custody.prepareUnattended(file,v.user,signal,true));
 }
 async diskGeometry(expand:boolean,signal?:AbortSignal,expected?:import('./customer-windows-disk-growth').WindowsDiskGeometry){
  const v=await this.load();if(!v?.enrollment)throw Error('Original enrolled Windows disk required');
  if(expected)checkedWindowsDiskGeometry(expected);
  const result=JSON.parse(await this.run(customerWindowsDiskHeadroom,{owner:v.enrollment,expand,...(expected?{expected}:{})},signal,45000));
  return checkedWindowsDiskGeometry(result.geometry);
 }
 private async run(source:string,data:object,signal?:AbortSignal,timeout=30000):Promise<string>{
  const v=await this.load();if(!v)throw new Error('Private guest provisioning unavailable');
  return this.runRecord(v,source,data,signal,timeout);
 }
 private async runRecord(v:SecretRecord,source:string,data:object,signal?:AbortSignal,timeout=30000):Promise<string>{
  if(this.deps.custody.runGuestProgram)return this.password(v,file=>this.deps.custody.runGuestProgram!(v.user,file,source,data,{guestHardwareId:v.vmId,guestSid:v.enrollment?.guestSid??null},timeout+5000,signal));
  const record=Buffer.from(JSON.stringify(data)),code=Buffer.from(source,'utf16le');
  if(record.length<2||record.length>4*1024**2||code.length<2||code.length>262144){record.fill(0);code.fill(0);throw new Error('Bounded private guest program required');}
  const input=Buffer.from(JSON.stringify({code:code.toString('base64'),data:record.toString('base64'),scope:{guestHardwareId:v.vmId,guestSid:v.enrollment?.guestSid??null}}));
  record.fill(0);code.fill(0);
  try{return await this.password(v,file=>this.deps.custody.guestControl(['run','--exe','C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe','--username',v.user,'--passwordfile',file,'--profile','--wait-stdout','--wait-stderr','--timeout',String(timeout),'--','-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(customerWindowsGuestProgram,'utf16le').toString('base64')],input,timeout+5000,signal));}
  finally{input.fill(0);}
 }

 async readDevelopmentRuntimeDiagnostics(identityOnly=false,inspectObserver=false,repairSdkPublication=false,inspectSdkDenials=false,detail:'complete'|'transfer'|'runtime-fast'|'native-controls'|'native-tabs'='complete'):Promise<object>{
  const transferOnly=detail==='transfer';
  this.deps.assertRuntime();if(!this.deps.developmentApplication||process.env.NODE_ENV!=='development')throw Error('Original development runtime required');
  const v=await this.load(),checkpoint=await this.activationCheckpoint();if(!v?.enrollment||!checkpoint?.employeeId)throw Error('Original configured guest required');
  const hostPower=await this.deps.custody.readControlState();
  if(hostPower!=='running')return {kind:'aglit-development-runtime-diagnostic-v1',hostPower};
  await this.assertEnrolledVm(v.vmId);
  if(detail==='runtime-fast')await this.recordDevelopmentVendorObservation(new AbortController().signal);
  if(detail==='native-tabs')return JSON.parse(await this.run(customerWindowsNativeTabDiagnostic,{owner:v.enrollment},undefined,60000));
  if(detail==='native-controls')return JSON.parse(await this.run(customerWindowsNativeControlsDiagnostic,{owner:v.enrollment},undefined,60000));
  if(inspectSdkDenials){
   const probe=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original enrolled guest required'}
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile\logs\deploy-generations';$codes=@();$read=0;$markers=0
$candidates=@(Get-ChildItem -LiteralPath $root -File|Where-Object {$_.Name -cmatch '^[A-Za-z0-9_.-]{1,240}\.(out|err)\.log$'}|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First 6)
$profile=Split-Path -Parent (Split-Path -Parent $root)
foreach($p in @((Join-Path $profile 'desktop-startup.log'),(Join-Path $profile 'logs\main.log'),(Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI\logs\main.log'))){if(Test-Path -LiteralPath $p -PathType Leaf){$candidates+=Get-Item -LiteralPath $p -Force}}
foreach($entry in $candidates){
 $acl=Get-Acl -LiteralPath $entry.FullName
 if(($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-32-544')){throw 'Original native log required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native log required'}}
 $f=[IO.File]::Open($entry.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
 try{[void]$f.Seek([Math]::Max(0,$f.Length-262144),[IO.SeekOrigin]::Begin);$text=[IO.StreamReader]::new($f).ReadToEnd();$read++;$markers+=[regex]::Matches($text,'Native console scope denied').Count;$codes+=@([regex]::Matches($text,'Native console scope denied[\s\S]{0,512}?["'']?reason["'']?\s*[:=]\s*["'']([a-z_]{1,80})["'']')|ForEach-Object {$_.Groups[1].Value})}finally{$f.Dispose()}
}

$receipts=@();$directories=@()
if($r.employeeId -cmatch '^[a-f0-9-]{36}$'){
 foreach($sessions in @((Join-Path $profile 'sessions'),(Join-Path $profile ('agents\'+$r.employeeId+'\sessions')))){
  $exists=Test-Path -LiteralPath $sessions -PathType Container;$directories+=@{kind=if($sessions -like '*agents*'){'agent'}else{'top'};exists=$exists};if(!$exists){continue}
  foreach($session in @(Get-ChildItem -LiteralPath $sessions -Directory|Where-Object {$_.Name -cmatch '^[a-f0-9-]{36}$'}|Sort-Object CreationTimeUtc -Descending|Select-Object -First 2)){
   $tools=Join-Path $session.FullName 'tool-use';$toolsExist=Test-Path -LiteralPath $tools -PathType Container;$directories+=@{session=$session.Name;toolsExist=$toolsExist;files=if($toolsExist){@(Get-ChildItem -LiteralPath $tools -File|Select-Object -First 20).Count}else{0}};if(!$toolsExist){continue}
   foreach($file in @(Get-ChildItem -LiteralPath $tools -File|Where-Object {$_.Name -cmatch '_[a-f0-9-]{36}\.json$'}|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First 6)){
    if(($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -gt 2097152){continue}
    $record=Get-Content -LiteralPath $file.FullName -Raw|ConvertFrom-Json
    $execution=[regex]::Match($file.Name,'_([a-f0-9-]{36})\.json$').Groups[1].Value
    $receipts+=@{session=$session.Name;execution=$execution;devicePresent=($null -ne $record.deviceId);agentMatches=($record.metadata.employeeId -ceq $r.employeeId);isExecutingType=($record.metadata.isExecuting -is [bool]);fileNameMatches=($record.metadata.toolUseFileName -ceq $file.Name);filePathMatches=($record.metadata.toolUseFilePath -ieq $file.FullName);responseExecutionMatches=(!$record.response._meta.executionId -or $record.response._meta.executionId -ceq $execution);workspacePresent=($null -ne $record.workspaceId -or $null -ne $record.metadata.workspaceId)}
   }
  }
 }
}
$chromePreferences=Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Google\Chrome\User Data\Default\Preferences') -PathType Leaf


$pathProbe=@();$target=Join-Path $profile ('agents\'+$r.employeeId+'\sessions\'+[guid]::NewGuid().ToString()+'\tool-use\2026-10-23T15-34-25Z_'+[guid]::NewGuid().ToString()+'.json');$nonce=[guid]::NewGuid().ToString()
foreach($sample in @(@{kind='target';path=$target},@{kind='current-stage';path=(Join-Path (Split-Path -Parent $target) ('.'+[IO.Path]::GetFileName($target)+'.'+$nonce+'.before.tmp'))},@{kind='compact-stage';path=(Join-Path (Split-Path -Parent $target) ('.json-0123456789ab.'+$nonce+'.before.tmp'))})){
 try{[void][IO.Path]::GetFullPath($sample.path);$pathProbe+=@{kind=$sample.kind;length=$sample.path.Length;accepted=$true}}catch{$pathProbe+=@{kind=$sample.kind;length=$sample.path.Length;accepted=$false;nativeClass=$_.Exception.GetType().Name;innerClass=$_.Exception.InnerException.GetType().Name}}
}

$nativeAssetFailures=@(Get-ChildItem -LiteralPath $profile -File -Filter 'native-assets-failure-*.json'|Where-Object{$_.Name -cmatch '^native-assets-failure-[a-f0-9-]{36}\.json$'}|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First 2|ForEach-Object{
 [AglitPrivateGuestFile]::Verify($_.FullName,$sid,$false);if($_.Length -gt 256){throw 'Bounded native asset failure required'};$v=Get-Content -LiteralPath $_.FullName -Raw|ConvertFrom-Json
 if($v.kind -cne 'aglit-native-assets-failure-v1' -or $v.stage -lt 0 -or $v.stage -gt 14 -or $v.guard -lt -1 -or $v.guard -gt 200){throw 'Closed native asset failure required'};@{stage=$v.stage;guard=$v.guard}
})
@{kind='aglit-development-sdk-denials-v1';nativeAssetFailures=$nativeAssetFailures;pathProbe=$pathProbe;chromePreferences=$chromePreferences;configuredAgent=$r.employeeId;directories=$directories;receipts=$receipts;filesRead=$read;markers=$markers;codes=@($codes|Select-Object -Unique)}|ConvertTo-Json -Compress -Depth 5
`;
   return JSON.parse(await this.run(probe,{owner:v.enrollment,employeeId:checkpoint.employeeId},undefined,45000));
  }
  if(identityOnly)return {kind:'aglit-development-chat-identity-v1',disk:JSON.parse(await this.run(customerWindowsDiskHeadroom,{owner:v.enrollment,expand:false},new AbortController().signal,45000)),models:JSON.parse(await this.run(customerWindowsModelDiagnostics,{owner:v.enrollment,employeeId:checkpoint.employeeId,nodeSha256:this.applicationSource().baseline.files.find(file=>file.path==='resources/app.asar.unpacked/dist-electron/runtime/node.exe')?.sha256,canaryProbe:this.deps.developmentApplication.canaryDiagnostic?.(),inspectObserver,repairSdkPublication},new AbortController().signal,120000)),chatIdentity:await this.readChatIdentity().catch(()=>({unavailable:true}))};
  const source=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $root 'profile';$sdkFile=Join-Path $profile 'ipc\\sdk-ipc.json'
$installation=@{applicationPresent=(Test-Path -LiteralPath (Join-Path $root 'application\Aglit AI.exe') -PathType Leaf);archiveBytes=0;expectedArchiveBytes=$r.expectedArchiveBytes;copySource=$null}
$installation.driveFreeBytes=([IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))).AvailableFreeSpace
if($r.expectedArchiveSha -cmatch '^[a-f0-9]{64}$'){$archive=Join-Path $root ('native-baseline-'+$r.expectedArchiveSha+'.zip');if(Test-Path -LiteralPath $archive -PathType Leaf){$archiveItem=Get-Item -LiteralPath $archive -Force;if(!($archiveItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){$installation.archiveBytes=$archiveItem.Length;$installation.archiveWrittenAt=$archiveItem.LastWriteTimeUtc.ToString('o')}}}
$copyFile=Join-Path $profile 'application-copy.json';if(Test-Path -LiteralPath $copyFile -PathType Leaf){[AglitPrivateGuestFile]::Verify($copyFile,$sid,$true);$copy=Get-Content -LiteralPath $copyFile -Raw|ConvertFrom-Json;if($copy.sourceCommit -cmatch '^[a-f0-9]{40}$'){$installation.copySource=$copy.sourceCommit}}
if($r.transferOnly){
 $prefix=(Join-Path $root 'application')+'\'
 $installation.runningProcesses=@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)}|Select-Object -First 16 Name,ProcessId,SessionId)
 $buildFile=Join-Path $root 'application\resources\app.asar.unpacked\dist-electron\desktop-app\build-info.json'
 if(Test-Path -LiteralPath $buildFile -PathType Leaf){
  $buildItem=Get-Item -LiteralPath $buildFile -Force
  if(!($buildItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $buildItem.Length -le 1MB){$build=Get-Content -LiteralPath $buildFile -Raw|ConvertFrom-Json;if($build.gitCommit -cmatch '^[a-f0-9]{40}$'){$installation.extractedBuildSource=$build.gitCommit}}
 }
 $task=Get-ScheduledTask -TaskName ('Aglit Mini Computer '+$r.installationId) -ErrorAction SilentlyContinue
 if($task){$taskInfo=$task|Get-ScheduledTaskInfo;$installation.startupTask=@{state=[string]$task.State;result=$taskInfo.LastTaskResult;lastRun=$taskInfo.LastRunTime.ToUniversalTime().ToString('o')}}
 @{kind='aglit-development-installation-progress-v1';installation=$installation}|ConvertTo-Json -Compress -Depth 4;exit
}
$applicationPrefix=(Join-Path $root 'application')+'\'
$installation.softwareDifferences=@();$installation.softwareInspected=($r.expectedFiles.Count -gt 0)
if($r.expectedFiles.Count -gt 0 -and $r.expectedFiles.Count -le 20000){
 $expected=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
 foreach($row in $r.expectedFiles){if($row.path -match '[\\:\x00-\x1f]' -or $row.path -match '(^|/)\.\.(/|$)' -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Pinned diagnostic software required'};$expected.Add($row.path.Replace('/','\'),$row.sha256)}
 function InspectSoftware([string]$directory){
  foreach($item in Get-ChildItem -LiteralPath $directory -Force){
   if($installation.softwareDifferences.Count -ge 4){return}
   if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){$installation.softwareDifferences+=@{kind='reparse'};continue}
   if($item.PSIsContainer){InspectSoftware $item.FullName;continue}
   $relative=$item.FullName.Substring($applicationPrefix.Length)
   if(!$expected.ContainsKey($relative)){$installation.softwareDifferences+=@{path=$relative;kind='unexpected'}}
   else{$actualHash=(Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant();if($actualHash -cne $expected[$relative]){$installation.softwareDifferences+=@{path=$relative;kind='modified';bytes=$item.Length;sha256=$actualHash}}}
  }
 }

 InspectSoftware ($applicationPrefix.TrimEnd('\'))
}
$installation.processes=@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($applicationPrefix,[StringComparison]::OrdinalIgnoreCase)}|Select-Object -First 16 ProcessId,ParentProcessId,Name,SessionId,@{Name='gdiCapture';Expression={$_.CommandLine -like '*--disable-features=CalculateNativeWinOcclusion,DirectXCapturer*'}})
if($r.installationId -cmatch '^[a-f0-9-]{36}$'){$task=Get-ScheduledTask -TaskName ('Aglit Mini Computer '+$r.installationId) -ErrorAction SilentlyContinue;if($task){$taskInfo=$task|Get-ScheduledTaskInfo;$installation.startupTask=@{state=[string]$task.State;result=$taskInfo.LastTaskResult;lastRun=$taskInfo.LastRunTime.ToUniversalTime().ToString('o')}}}
$startup=Join-Path $profile 'desktop-startup.log';$installation.startupErrors=@()
$installation.databaseFiles=@(foreach($name in @('storage-v2.sqlite','storage-v2.sqlite-wal','storage-v2.sqlite-shm')){$file=Join-Path $profile $name;if(Test-Path -LiteralPath $file -PathType Leaf){$acl=Get-Acl -LiteralPath $file;$narrow=$true;foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){$narrow=$false}};@{leaf=$name;ownerMatches=($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid);protected=$acl.AreAccessRulesProtected;narrow=$narrow}}})
$installation.brokerHealth=$null;$brokerFile=Join-Path $profile 'customer-model-transport.json'
if(Test-Path -LiteralPath $brokerFile -PathType Leaf){[AglitPrivateGuestFile]::Verify($brokerFile,$sid,$true);$broker=Get-Content -LiteralPath $brokerFile -Raw|ConvertFrom-Json;if($broker.baseUrl -cne 'http://127.0.0.1:49281' -or $broker.token -cnotmatch '^[a-f0-9]{64}$'){throw 'Original native broker required'};$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49281/health');$request.Timeout=55000;$request.Headers['Authorization']='Bearer '+$broker.token;$response=$null;try{$response=$request.GetResponse()}catch [Net.WebException]{$response=$_.Exception.Response};if($response){try{$body=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;$installation.brokerHealth=@{status=[int]$response.StatusCode;ok=($body.ok -eq $true);brokerReady=($body.brokerReady -eq $true);nativeBrowser=($body.nativeBrowser -eq $true)}}finally{$response.Dispose()}}}
$installation.applicationFaults=@(Get-WinEvent -FilterHashtable @{LogName='Application';Id=1000;StartTime=(Get-Date).AddHours(-1)} -ErrorAction SilentlyContinue|Where-Object {$_.Properties.Count -gt 7 -and $_.Properties[0].Value -ceq 'Aglit AI.exe'}|Select-Object -First 4|ForEach-Object {@{time=$_.TimeCreated.ToUniversalTime().ToString('o');module=[string]$_.Properties[3].Value;code=[string]$_.Properties[6].Value}})
if(Test-Path -LiteralPath $startup -PathType Leaf){$installation.startupLogBytes=(Get-Item -LiteralPath $startup).Length}
if(Test-Path -LiteralPath $startup -PathType Leaf){[AglitPrivateGuestFile]::Verify($startup,$sid,$true);$stream=[IO.File]::Open($startup,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete));try{[void]$stream.Seek([Math]::Max(0,$stream.Length-65536),[IO.SeekOrigin]::Begin);$text=[IO.StreamReader]::new($stream).ReadToEnd();$installation.startupErrors=@($text.Split([char]10)|Where-Object {$_ -match 'DeploySupervisor|Original.*unavailable|Error:|Exception|Failed to start'}|Select-Object -Last 12|ForEach-Object {$_.Substring(0,[Math]::Min(512,$_.Length))})}finally{$stream.Dispose()}}
$directories=@();$private=$true;$slot=0
foreach($p in @($root,$profile,(Split-Path $sdkFile))){$item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;$narrow=$true;foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){$narrow=$false}};$admitted=$item.PSIsContainer -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid -and $narrow;$private=$private -and $admitted;$directories+=@{slot=$slot;ownerMatches=($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid);protected=$acl.AreAccessRulesProtected;narrow=$narrow};$slot++}
if(!$private){@{kind='aglit-development-runtime-diagnostic-v1';installation=$installation;directories=$directories;sdkAdmitted=$false}|ConvertTo-Json -Compress -Depth 4;exit 0}
try{[AglitPrivateGuestFile]::Verify($sdkFile,$sid,$true)}catch{@{kind='aglit-development-runtime-diagnostic-v1';installation=$installation;directories=$directories;sdkAdmitted=$false}|ConvertTo-Json -Compress -Depth 4;exit 0}
$sdk=Get-Content -LiteralPath $sdkFile -Raw|ConvertFrom-Json
if($sdk.token -isnot [string] -or $sdk.token -cnotmatch '^[A-Za-z0-9._~-]{16,8190}$'){throw 'Original native SDK required'}
function Probe([string]$method,[string]$route,[string]$body){
 $started=[Diagnostics.Stopwatch]::StartNew();$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117'+$route);$request.Method=$method;$request.Timeout=45000;$request.ReadWriteTimeout=45000;$request.Headers['x-aglit-sdk-authorization']=$sdk.token
 if($body){$request.ContentType='application/json';$bytes=[Text.Encoding]::UTF8.GetBytes($body);$request.ContentLength=$bytes.Length;$stream=$request.GetRequestStream();try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}}
 $response=$null;$failure=$null
 try{$response=$request.GetResponse()}catch [Net.WebException]{$response=$_.Exception.Response;$failure=[string]$_.Exception.Status}
 if(!$response){return @{method=$method;status=0;elapsedMs=$started.ElapsedMilliseconds;failure=$failure}}
 try{$reader=[IO.StreamReader]::new($response.GetResponseStream());$text=$reader.ReadToEnd();$code=$null;try{$parsed=$text|ConvertFrom-Json;if($parsed.error -is [string] -and $parsed.error -cmatch '^[a-z][a-z0-9_]{0,100}$'){$code=$parsed.error};if($route -ceq '/__aglit/deploy/status'){$details=@{activeGenerationId=$parsed.supervisor.activeGenerationId;generations=@($parsed.supervisor.generations.PSObject.Properties.Value|Sort-Object startedAt|Select-Object -Last 6|ForEach-Object {@{id=$_.id;status=$_.status;pid=$_.pid;desktopCaptureReady=$_.desktopCaptureReady;mainOk=$_.lastHealth.mainOk;remoteOk=$_.lastHealth.remoteOk;localGuestSafe=$_.lastHealth.localGuestSafe;captureHealth=$_.lastHealth.desktopCaptureReady;hasError=[bool]$_.lastError}})}}}catch{};return @{method=$method;status=[int]$response.StatusCode;elapsedMs=$started.ElapsedMilliseconds;bytes=$text.Length;code=$code;details=$details}}finally{$response.Dispose()}
}
$listener=@(Get-NetTCPConnection -State Listen -LocalPort 49117 -ErrorAction SilentlyContinue).Count
$get=$null;$runtimeState=$null
if($listener){$get=Probe 'GET' '/agents' '';$runtimeState=Probe 'GET' '/__aglit/deploy/status' ''}
$captureNotes=@();$captureLogPresent=@();$captureLogSlot=0
$captureLogs=@((Join-Path $profile 'logs\main.log'),(Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI\logs\main.log'),$startup)
foreach($generation in @($runtimeState.details.generations)){
 if($generation.id -is [string] -and $generation.id -cmatch '^[A-Za-z0-9_-]{1,128}$'){$captureLogs+=Join-Path $profile ('deploy\electron-profiles\'+$generation.id+'\logs\main.log')}
}
foreach($mainLog in $captureLogs){
$present=Test-Path -LiteralPath $mainLog -PathType Leaf;$captureLogPresent+=$present
if($present){$item=Get-Item -LiteralPath $mainLog -Force;$owner=(Get-Acl -LiteralPath $mainLog).GetOwner([Security.Principal.SecurityIdentifier]).Value;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint -or $owner -cne $sid){throw 'Original guest application log required'};$logStream=[IO.File]::Open($mainLog,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete));try{[void]$logStream.Seek([Math]::Max(0,$logStream.Length-524288),[IO.SeekOrigin]::Begin);$tail=[IO.StreamReader]::new($logStream).ReadToEnd();$captureNotes=@($tail.Split([char]10)|Where-Object {$_ -match 'RemoteDesktopWebRtc|ManagedRuntime|MCP-only|createWindow|electron-log initialized|RuntimeMode'}|Select-Object -Last 20|ForEach-Object {$_.Substring(0,[Math]::Min(512,$_.Length))})}finally{$logStream.Dispose()}}}
$before=@(Get-Process node -ErrorAction SilentlyContinue|Select-Object -ExpandProperty Id)
# Diagnostics never create sessions or send messages.
$listener=@(Get-NetTCPConnection -State Listen -LocalPort 49117 -ErrorAction SilentlyContinue).Count
$generationLogs=Join-Path $profile 'logs\deploy-generations';$generationCounts=@{};$deniedStages=@();$logFilesRead=0
if(Test-Path -LiteralPath $generationLogs -PathType Container){
 foreach($entry in @(Get-ChildItem -LiteralPath $generationLogs -File | Where-Object {$_.Name -cmatch '^[A-Za-z0-9_.-]{1,240}\.(out|err)\.log$'} | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 6)){
  try{[AglitPrivateGuestFile]::Verify($entry.FullName,$sid,$true);$f=[IO.File]::Open($entry.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
   try{[void]$f.Seek([Math]::Max(0,$f.Length-262144),[IO.SeekOrigin]::Begin);$text=[IO.StreamReader]::new($f).ReadToEnd();$logFilesRead++
    foreach($pattern in @('NativeExecutionAdmission','MODULE_NOT_FOUND','Cannot find module','ERR_WORKER','TypeError','ReferenceError','SyntaxError','UnhandledPromiseRejection','EADDRINUSE','heap out of memory','API process exited','ECONNREFUSED')){$generationCounts[$pattern]=[int]$generationCounts[$pattern]+[regex]::Matches($text,[regex]::Escape($pattern)).Count}
    $deniedStages+=@([regex]::Matches($text,'\[NativeExecutionAdmission\] denied (settings|native-owner|configuration-receipt|final-native-owner|final-settings-epoch)')|ForEach-Object {$_.Groups[1].Value})
   }finally{$f.Dispose()}
  }catch{}
 }
}
$log=Join-Path $profile 'desktop-startup.log';$counts=@{}
if(Test-Path -LiteralPath $log){[AglitPrivateGuestFile]::Verify($log,$sid,$false);$f=[IO.File]::Open($log,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete));try{[void]$f.Seek([Math]::Max(0,$f.Length-2097152),[IO.SeekOrigin]::Begin);$reader=[IO.StreamReader]::new($f);$text=$reader.ReadToEnd();foreach($pattern in @('NativeExecutionAdmission','native_execution_unavailable','EADDRINUSE','ECONNRESET','ECONNREFUSED','heap out of memory','API process exited','UnhandledPromiseRejection')){$counts[$pattern]=[regex]::Matches($text,[regex]::Escape($pattern)).Count}}finally{$f.Dispose()}}
@{kind='aglit-development-runtime-diagnostic-v1';installation=$installation;directories=$directories;sdkAdmitted=$true;get=$get;captureNotes=$captureNotes;captureLogPresent=$captureLogPresent;runtimeState=$runtimeState;apiListeners=$listener;generationLogFilesRead=$logFilesRead;generationCounts=$generationCounts;deniedStages=@($deniedStages|Select-Object -Unique);nodeBefore=$before;nodeAfter=@(Get-Process node -ErrorAction SilentlyContinue|Select-Object -ExpandProperty Id);logCounts=$counts}|ConvertTo-Json -Compress -Depth 5
`;
  const baseline=this.applicationSource().baseline;
  const output=await this.run(source,{employeeId:checkpoint.employeeId,installationId:v.enrollment.installationId,expectedArchiveSha:baseline.sha256,expectedArchiveBytes:baseline.bytes,transferOnly,expectedFiles:detail==='complete'?baseline.files.map(({path,sha256})=>({path,sha256})):[]},undefined,140000);
  if(transferOnly){await this.assertEnrolledVm(v.vmId);return JSON.parse(output);}
  const startup=JSON.parse(await this.run(customerWindowsDevelopmentStartupObservation,{owner:v.enrollment},undefined,45000));
  if(startup.kind!=='aglit-development-windows-startup-v1'||startup.guestHardwareId!==v.enrollment.guestHardwareId||startup.guestSid!==v.enrollment.guestSid)throw Error('Original startup observation required');
  const chatIdentity=await this.readChatIdentity().catch(()=>null);
  await this.assertEnrolledVm(v.vmId);return {...JSON.parse(output),startup,chatIdentity};
 }

 async restartDevelopmentObserver():Promise<object>{
  this.deps.assertRuntime();if(!this.deps.developmentApplication||process.env.NODE_ENV!=='development')throw Error('Original development observer required');
  const v=await this.load();if(!v?.enrollment)throw Error('Original observer guest required');await this.assertEnrolledVm(v.vmId);
  const baseline=this.applicationSource().baseline,exe=baseline.files.find(file=>file.path==='Aglit AI.exe');if(!exe)throw Error('Pinned observer executable required');
  return JSON.parse(await this.run(customerWindowsDevelopmentObserver,{owner:v.enrollment,sourceCommit:baseline.sourceCommit,exeSha256:exe.sha256},undefined,90000));
 }

 private async readChatIdentity(){
  const v=await this.load();if(!v?.enrollment)throw Error('Original enrolled chat identity required');
  await this.assertEnrolledVm(v.vmId);
  await this.ensureHostTransport(v);
  const value=JSON.parse(await this.run(customerWindowsGuestChatIdentity,{owner:v.enrollment,nodeSha256:customerWindowsHostTransport.sha256},undefined,20000));
  if(!value||Object.keys(value).join(',')!=='deviceId'||! /^[a-f0-9]{16}$/.test(value.deviceId))throw Error('Original native chat identity unavailable');
  await this.assertEnrolledVm(v.vmId);
  const enrollmentSha256=createHash('sha256').update(JSON.stringify(v.enrollment)).digest('hex');
  // The fingerprint identifies this native enrollment. Authorization comes from
  // original physical-host/VM/SID custody and the held live relay, never the ID.
  const deviceFingerprint=createHash('sha256').update('aglit-customer-native-chat-v1\0'+enrollmentSha256).digest('hex');
  return Object.freeze({...value,deviceFingerprint,vmId:v.enrollment.vmId,hostBinding:v.enrollment.hostBinding,enrollmentSha256}) as Readonly<import('../../host-setup-shared/src/contracts/customer-host-bridge-audit').CustomerHostBridgeIdentity>;
 }

 private sourceLifetime=new AbortController();
 private sourcePreparation?:Promise<void>;
 private sourceForwardStarting?:Promise<Readonly<{assertCurrent():Promise<void>;close():Promise<void>}>>;
 private sourceForward?:Readonly<{assertCurrent():Promise<void>;close():Promise<void>}>;
 private sourceForwardSession?:string;
 private sourceForwardBinding?:Readonly<{owner:Readonly<CustomerWindowsGuestLocalOwner>;sourceSessionId:string}>;
 async closeDevelopmentSource():Promise<void>{
  this.sourceLifetime.abort();await this.sourcePreparation?.catch(()=>{});await this.sourceForwardStarting?.catch(()=>{});
  const current=this.sourceForward,binding=this.sourceForwardBinding;let failure:unknown;
  try{if(current)await current.close();}catch(error){failure=error;}
  // A failed start may have no returned handle. The retained original binding
  // joins only children already admitted by that exact source session.
  if(binding)await closeWindowsCustomerDevelopmentForwards(binding.owner,binding.sourceSessionId);
  else if(failure)throw failure;
  this.sourceForward=undefined;this.sourceForwardSession=undefined;this.sourceForwardBinding=undefined;this.sourceGuest=undefined;this.sourceLifetime=new AbortController();
 }
 private sourceGuest?:WindowsOriginalDevelopmentGuest;
 private async resumeDevelopmentSource():Promise<void>{
  if(!this.deps.developmentSource||!getWindowsDevelopmentSourceCapability())return;
  if(this.sourcePreparation){await this.sourcePreparation;return;}
  if(this.sourceGuest){await this.sourceGuest.assertLive();return;}
  if(!this.sourcePreparation)this.sourcePreparation=(async()=>{const signal=this.sourceLifetime.signal,staged=await this.stageSharedApplication(signal);await this.prepareDevelopmentSource(staged,signal);await this.deps.developmentSource!.waitForReady(staged.owner,signal)})().finally(()=>{this.sourcePreparation=undefined});
  await this.sourcePreparation;
 }
 async originalDevelopmentGuest():Promise<WindowsOriginalDevelopmentGuest|undefined>{if(!getWindowsDevelopmentSourceCapability()||!this.deps.developmentSource||!this.sourceGuest)return;await this.sourceGuest.assertLive();return this.sourceGuest;}
 private async prepareDevelopmentSource(staged:Awaited<ReturnType<CustomerWindowsGuestRuntime['stageSharedApplication']>>,signal:AbortSignal):Promise<void>{
  const capability=getWindowsDevelopmentSourceCapability(),source=this.deps.developmentSource;if(!capability||!source)throw Error('Native source development is unavailable');
  const v=await this.load();if(!v?.enrollment||JSON.stringify(v.enrollment)!==JSON.stringify(staged.owner))throw Error('Original source enrollment changed');
  const paths=await this.location(),recordFile=path.win32.join(paths.root,'source-development-session.dpapi');let selected:any;
  try{const st=await fs.promises.lstat(recordFile);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16384||(await fs.promises.realpath(recordFile)).toLowerCase()!==recordFile.toLowerCase())throw Error('Private original source record required');const bytes=await fs.promises.readFile(recordFile);try{selected=JSON.parse(this.storage.decodeString(bytes))}finally{bytes.fill(0)}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;selected={kind:'aglit-windows-host-source-session-v1',sourceSessionId:randomUUID(),owner:staged.owner};validateCustomerMacFactorySourceValue(selected,windowsDevelopmentSessionSchema);const bytes=this.storage.encodeString(JSON.stringify(selected));try{await fs.promises.writeFile(recordFile,bytes,{flag:'wx'})}finally{bytes.fill(0)}}
  validateCustomerMacFactorySourceValue(selected,windowsDevelopmentSessionSchema);if(JSON.stringify(selected.owner)!==JSON.stringify(staged.owner))throw Error('Original source session owner changed');
  const lifetimeSignal=this.sourceLifetime.signal,sourceSessionId=selected.sourceSessionId,expectedRecord=JSON.stringify(selected),owner=Object.freeze({...staged.owner});let shell:any;
  const assertLive=async()=>{signal.throwIfAborted();lifetimeSignal.throwIfAborted();this.deps.assertRuntime();if(getWindowsDevelopmentSourceCapability()!==capability)throw Error('Native source capability changed');await this.assertEnrolledVm(v.vmId);const current=await this.load();if(!current?.enrollment||JSON.stringify(current.enrollment)!==JSON.stringify(owner))throw Error('Original source guest changed');const bytes=await fs.promises.readFile(recordFile);try{if(JSON.stringify(JSON.parse(this.storage.decodeString(bytes)))!==expectedRecord)throw Error('Original source session changed')}finally{bytes.fill(0)}};
  const assertLease=()=>{signal.throwIfAborted();lifetimeSignal.throwIfAborted();this.deps.assertRuntime();if(getWindowsDevelopmentSourceCapability()!==capability||this.sourceGuest?.owner!==owner||this.sourceGuest?.sourceSessionId!==sourceSessionId)throw Error('Original source transport lease changed');};
  const copy=async(file:string,target:string,copySignal:AbortSignal)=>{await assertLive();await this.password(v,passwordFile=>this.deps.custody.guestControl(['copyto','--username',v.user,'--passwordfile',passwordFile,'--no-replace',file,target],undefined,180000,copySignal));await assertLive()};
  const ensureShell=async(copySignal:AbortSignal)=>{if(shell)return;await assertLive();await this.ensureHostTransport(v);const envelope=await source.envelope();if(envelope.kind!=='aglit-windows-dev-native-envelope-v1'||!path.win32.isAbsolute(envelope.archivePath)||!/^electron\.exe$/.test(envelope.executable)||!/^[a-f0-9]{64}$/.test(envelope.sha256))throw Error('Original registered Dev envelope required');const stat=await fs.promises.lstat(envelope.archivePath);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==envelope.bytes)throw Error('Native Dev envelope changed');const hash=createHash('sha256');for await(const bytes of fs.createReadStream(envelope.archivePath))hash.update(bytes);if(hash.digest('hex')!==envelope.sha256)throw Error('Native Dev envelope hash changed');const plan=JSON.parse(await this.runRecord(v,customerWindowsDevelopmentEnvelopeIncoming,{owner,sha256:envelope.sha256,bytes:envelope.bytes},copySignal,45000));if(!plan||Object.keys(plan).sort().join(',')!=='path,present'||typeof plan.present!=='boolean'||typeof plan.path!=='string'||!path.win32.isAbsolute(plan.path)||!plan.path.endsWith('\\Aglit Customer Guest\\profile\\development\\incoming-native-'+envelope.sha256+'.zip'))throw Error('Fixed native envelope destination required');if(!plan.present)await copy(envelope.archivePath,plan.path,copySignal);shell=JSON.parse(await this.runRecord(v,customerWindowsDevelopmentShellProgram,{owner,baseline:staged.baseline,loader:source.loader,electronVersion:envelope.electronVersion,nodeModuleVersion:envelope.nodeModuleVersion,envelope},copySignal,180000));if(shell.kind!=='aglit-windows-desktop-source-shell-ready-v1'||!/^[a-f0-9]{64}$/.test(shell.shellSha256)||!shell.shell||!path.win32.isAbsolute(shell.launcher))throw Error('Actual native Dev shell readiness is unavailable')};
  const ensureForward=async(forwardSignal:AbortSignal)=>{
   if(this.sourceForward){if(this.sourceForwardSession!==sourceSessionId)throw Error('Another original source forward is preserved');await assertLive();await this.sourceForward.assertCurrent();return;}
   if(this.sourceForwardStarting){await this.sourceForwardStarting;return;}
   if(!this.deps.custody.openDevelopmentRelay)throw Error('This original VM transport does not support source forwarding');
   const binding=this.sourceForwardBinding;
   if(binding&&(binding.sourceSessionId!==sourceSessionId||JSON.stringify(binding.owner)!==JSON.stringify(owner)))throw Error('Another original source forward binding is preserved');
   this.sourceForwardBinding??=Object.freeze({owner,sourceSessionId});
   const activeSignal=AbortSignal.any([forwardSignal,lifetimeSignal,signal]);
   const starting=(async()=>{
    await assertLive();if(binding)await closeWindowsCustomerDevelopmentForwards(binding.owner,binding.sourceSessionId);await this.ensureHostTransport(v);activeSignal.throwIfAborted();
    return this.password(v,async file=>startWindowsCustomerDevelopmentForward({relay:await this.deps.custody.openDevelopmentRelay!(v.user,file),owner,sourceSessionId,nodeSha256:customerWindowsHostTransport.sha256,signal:activeSignal,assertLive,assertLease}));
   })();
   this.sourceForwardStarting=starting;
   try{this.sourceForward=await starting;this.sourceForwardSession=sourceSessionId;}
   finally{if(this.sourceForwardStarting===starting)this.sourceForwardStarting=undefined;}
  };
  this.sourceGuest=Object.freeze({owner,sourceSessionId,assertLive,
   stageGeneration:async(value:unknown,copySignal:AbortSignal)=>{await ensureShell(copySignal);const generation=parseDevelopmentGeneration(value),packet=Buffer.from(JSON.stringify(generation)),artifactSha256=createHash('sha256').update(packet).digest('hex'),directory=path.win32.join(paths.root,'source-generations');await ensureCustomerWindowsPrivateDirectory(directory);const file=path.win32.join(directory,artifactSha256+'.json');try{await fs.promises.writeFile(file,packet,{flag:'wx'})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;const bytes=await fs.promises.readFile(file);if(!bytes.equals(packet))throw Error('Existing source packet differs')}
    const plan=JSON.parse(await this.runRecord(v,customerWindowsDevelopmentIncoming,{owner,sourceSessionId,artifactSha256},copySignal,45000));if(!plan||Object.keys(plan).sort().join(',')!=='path,present'||typeof plan.present!=='boolean'||typeof plan.path!=='string'||!path.win32.isAbsolute(plan.path)||!plan.path.endsWith('\\Aglit Customer Guest\\profile\\development\\'+sourceSessionId+'\\incoming\\'+artifactSha256+'.json'))throw Error('Fixed source generation destination required');if(!plan.present)await copy(file,plan.path,copySignal);
    const session={kind:'aglit-windows-desktop-source-session-v1',sourceSessionId,owner,shell:shell.shell},receipt={kind:'aglit-windows-desktop-source-admission-v1',sourceSessionId,owner,generationSha256:generation.generationSha256,sourceCommit:generation.manifest.sourceCommit,sourceSha256:generation.manifest.sourceSha256,shellSha256:shell.shellSha256};
    if(await this.runRecord(v,customerWindowsDevelopmentStage,{owner,sourceSessionId,artifactSha256,generationSha256:generation.generationSha256,manifestJson:JSON.stringify(generation.manifest),sessionJson:JSON.stringify(session),receiptJson:JSON.stringify(receipt)},copySignal,120000)!=='staged')throw Error('Original source generation staging is unconfirmed');await assertLive();},
   activateGeneration:async(generationSha256:string,activationSignal:AbortSignal)=>{await assertLive();await ensureForward(activationSignal);if(!shell||!/^[a-f0-9]{64}$/.test(generationSha256))throw Error('Stage the original source generation first');if(await this.runRecord(v,customerWindowsDevelopmentStart,{owner,sourceSessionId,generationSha256,launcher:shell.launcher},activationSignal,45000)!=='started')throw Error('Original source controller startup is unconfirmed');const request={kind:'aglit-development-generation-control-v1',id:randomUUID(),action:'replace',generationSha256};const result=JSON.parse(await this.runRecord(v,customerWindowsDevelopmentControlProgram,{owner,sourceSessionId,nodeSha256:customerWindowsHostTransport.sha256,program:Buffer.from(customerWindowsDevelopmentControlClient).toString('base64'),request},activationSignal,90000));if(result.kind!=='aglit-development-generation-result-v1'||result.id!==request.id||result.state!=='ready'||result.generationSha256!==generationSha256)throw Error('Original source readiness is unconfirmed');await assertLive();}
  });
 }
 /** Called only by the original LOCAL-TEST Host's native development receiver. */
 async reloadDevelopmentRuntime(input:CustomerWindowsRuntimeReload):Promise<CustomerWindowsRuntimeReloadResult>{
  this.deps.assertRuntime();
  const v=await this.load();if(!v?.enrollment)throw Error('Original enrolled development guest required');
  const before=await fs.promises.lstat(input.archivePath);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>128*1024**2)throw Error('Bounded signed runtime archive required');
  const bytes=await fs.promises.readFile(input.archivePath);
  if(createHash('sha256').update(bytes).digest('hex')!==input.archiveSha256)throw Error('Signed runtime archive changed');
  await this.ensureHostTransport(v);
  const requestId=input.requestId;
  const staged=JSON.parse(await this.runRecord(v,customerWindowsDevelopmentRuntimeProgram,{action:'stage',owner:v.enrollment,requestId},undefined,30000));
  await this.password(v,file=>this.deps.custody.guestControl(['copyto','--username',v.user,'--passwordfile',file,'--no-replace',input.archivePath,staged.archive],undefined,120000));
  const after=await fs.promises.lstat(input.archivePath);
  if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('Runtime transfer source changed');
  const result=JSON.parse(await this.runRecord(v,customerWindowsDevelopmentRuntimeProgram,{action:'activate',owner:v.enrollment,nodeSha256:customerWindowsHostTransport.sha256,program:Buffer.from(customerWindowsDevelopmentRuntimeActivation).toString('base64'),data:{archive:staged.archive,archiveSha256:input.archiveSha256,sourceCommit:input.sourceCommit,requestId}},undefined,790000));
  await this.assertEnrolledVm(v.vmId);
  if(result.generationId!=='dev-'+requestId||result.sourceCommit!==input.sourceCommit||!Number.isSafeInteger(result.supervisorPid)||result.supervisorPid<1||typeof result.incomingArchiveRetained!=='boolean')throw Error('Original development runtime result unavailable');
  return result;
 }

 private async ensureHostTransport(v:SecretRecord){
  if(!v.enrollment)throw Error('Original transport enrollment required');
  await this.assertEnrolledVm(v.vmId);
  const inspect=async()=>{
   const value=JSON.parse(await this.runRecord(v,customerWindowsHostTransportPlan,{owner:v.enrollment,...customerWindowsHostTransport},undefined,30000));
   if(!value||Object.keys(value).sort().join(',')!=='path,present'||typeof value.present!=='boolean'||typeof value.path!=='string'||
      !path.win32.isAbsolute(value.path)||!value.path.endsWith('\\Aglit Customer Guest\\host-transport-v1\\node.exe'))throw Error('Closed Host transport plan required');
   return value as {path:string;present:boolean};
  };
  const plan=await inspect();
  if(!plan.present){
   const source=await customerWindowsHostTransportFile();
   await this.password(v,file=>this.deps.custody.guestControl(['copyto','--username',v.user,'--passwordfile',file,'--no-replace',source.file,plan.path],undefined,120000));
   await source.verify();if(!(await inspect()).present)throw Error('Admitted Host transport copy unavailable');
  }
  await this.assertEnrolledVm(v.vmId);
 }

 /** Resume only this existing protected installation; never prepare credentials again. */
 async enrollWhenReady(signal:AbortSignal):Promise<Readonly<CustomerWindowsGuestLocalOwner>>{
  const original=await this.load();if(!original)throw Error('Original Windows installation required');
  if(this.deps.custody.startHeadless)await this.deps.custody.startHeadless(signal);
  else await this.deps.custody.open('headless');
  if(this.deps.custody.waitForGuestDesktop)await this.deps.custody.waitForGuestDesktop(signal);
  else await this.waitForEnrollment(signal);
  const current=await this.load();
  if(!current||current.vmId!==original.vmId||current.installationId!==original.installationId||current.hostBinding!==original.hostBinding)throw Error('Original Windows installation changed');
  if(current.state==='enrolled'&&current.enrollment){await this.assertEnrolledVm(current.vmId);return Object.freeze({...current.enrollment});}
  return this.enroll(signal);
 }
 async enroll(signal:AbortSignal):Promise<Readonly<CustomerWindowsGuestLocalOwner>>{
  const v=await this.load();if(!v)throw new Error('Private Windows installation must finish first');
  const result=JSON.parse(await this.run(guestIdentityScript,{hardwareId:v.vmId},signal)) as {guestSid:string;guestHardwareId:string;localAppData:string;home:string};
  if(!result||Object.keys(result).sort().join(',')!=='guestHardwareId,guestSid,home,localAppData'||result.guestHardwareId!==v.vmId||!/^S-1-5-21-(\d+-){3}\d+$/.test(result.guestSid)||!path.win32.isAbsolute(result.localAppData)||!path.win32.isAbsolute(result.home))throw new Error('Actual Windows guest proof unavailable');
  const owner:CustomerWindowsGuestLocalOwner=v.enrollment??{kind:'customer-windows-local-guest-owner-v1',installationId:v.installationId,hostBinding:v.hostBinding,vmId:'aglit-'+v.vmId,guestSid:result.guestSid,guestHardwareId:result.guestHardwareId,enrollmentRevision:randomUUID()};
  if(owner.guestSid!==result.guestSid||owner.guestHardwareId!==result.guestHardwareId)throw new Error('Native guest enrollment changed');
  // Persist the exact proposed revision before writing it, so an interrupted
  // cleanup retries this enrollment rather than proposing/adopting a new one.
  v.enrollment=owner;await this.save(v);
  if(process.env.NODE_ENV==='development')console.log('Host computer setup: guest identity verified');
  if(await this.run(guestOwnerWriter,owner,signal)!=='enrolled')throw new Error('Native Windows guest enrollment unavailable');
  if(process.env.NODE_ENV==='development')console.log('Host computer setup: retiring original answer');
  if(await this.run(guestProvisioningCleanup,{...owner,user:v.user,...(this.deps.developmentApplication?{developmentCleanupSha256:'91ab8f911343c4b829bc4b0363909b21f50f9099b8c34440997011b05e5d38cb'}:{})},signal)!=='retired')throw new Error('Private answer cleanup required');
  await this.deps.custody.retireAnswerMedia(signal);
  v.state='enrolled';v.enrollment=owner;await this.save(v);return Object.freeze({...owner});
 }
 /** Poll only the original guest integration; all native custody/identity errors
  * remain terminal. Cancellation leaves the native owner to stop its own VM.
  */
 async waitForEnrollment(signal:AbortSignal):Promise<Readonly<CustomerWindowsGuestLocalOwner>>{
  signal.throwIfAborted();const existing=await this.load();
  const deadline=Date.now()+60*60*1000;
  for(;;){
   signal.throwIfAborted();
   try{if(existing?.state==='enrolled'&&existing.enrollment){await this.assertEnrolledVm(existing.vmId);return Object.freeze({...existing.enrollment});}return await this.enroll(signal);}
   catch(error){signal.throwIfAborted();if(!(error instanceof Error)||error.message!=='Mini computer operation failed; existing machines preserved'||Date.now()>=deadline)throw error;}
   await new Promise<void>((resolve,reject)=>{
    const finish=()=>{signal.removeEventListener('abort',abort);resolve();};
    const timer=setTimeout(finish,15000);
    const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
   });
  }
 }
 async assertEnrolledVm(vmId:string):Promise<void>{
  const v=await this.load();if(!v||v.state!=='enrolled'||!v.enrollment||vmId!==v.vmId)throw new Error('Actual enrolled Windows VM required');
  if(this.deps.custody.runGuestProgram){
   // The combined live OS/TPM and private-enrollment observations retain the
   // former two 30-second checks' total budget. No identity proof is cached.
   if(await this.run(guestEnrollmentAssertion,v.enrollment,undefined,60000)!=='enrolled')throw Error('Existing private native guest enrollment required');return;
  }
  const result=JSON.parse(await this.run(guestIdentityScript,{hardwareId:v.vmId}));
  if(result.guestSid!==v.enrollment.guestSid||result.guestHardwareId!==v.enrollment.guestHardwareId)throw new Error('Native enrolled Windows guest changed');
  if(await this.run(guestOwnerAssertion,v.enrollment)!=='enrolled')throw new Error('Existing private native guest enrollment required');
 }
 async signInConfigured():Promise<boolean>{const v=await this.load();return !!v?.signInMode&&!v.pendingPassword;}
 async configureSignIn(choose:(vmId:string,signal:AbortSignal)=>Promise<CustomerWindowsGuestSignInChoice>,signal:AbortSignal):Promise<void>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Enrolled native guest required');
  if(v.signInMode&&!v.pendingPassword){await this.assertEnrolledVm(v.vmId);return;}
  // Recover only this native owner's saved transition, never a guessed account.
  let newPasswordActive=false;
  if(v.pendingPassword){
   try{const identity=JSON.parse(await this.runRecord({...v,password:v.pendingPassword},guestIdentityScript,{hardwareId:v.vmId},signal));if(identity.guestSid!==v.enrollment.guestSid||identity.guestHardwareId!==v.vmId)throw Error();newPasswordActive=true;}catch{await this.assertEnrolledVm(v.vmId);}
  }else await this.assertEnrolledVm(v.vmId);
  let choice:CustomerWindowsGuestSignInChoice|undefined;
  try{
   if(!v.pendingPassword){choice=await choose(v.vmId,signal);if(signal.aborted)throw new Error('Guest sign-in cancelled');if(choice.mode==='password'){const value=choice.password.toString('utf8');if(!validGuestPassword(value)||!Buffer.from(value).equals(choice.password))throw new Error('Native guest password required');v.pendingPassword=value;await this.save(v);}}
   const mode=v.pendingPassword?'password':choice?.mode;
   if(mode!=='automatic'&&mode!=='password')throw new Error('Explicit native guest sign-in choice required');
   const record=newPasswordActive?{...v,password:v.pendingPassword!}:v;
   if(await this.runRecord(record,guestOwnerAssertion,v.enrollment,signal)!=='enrolled')throw new Error('Existing exact native guest ownership required');
   if(signal.aborted)throw new Error('Guest sign-in cancelled');
   const output=await this.runRecord(record,customerWindowsGuestSignIn,{owner:v.enrollment,user:v.user,mode,password:v.password,oldPassword:v.password,newPassword:v.pendingPassword,changePassword:mode==='password'&&!newPasswordActive},signal);
   if(output!=='configured')throw new Error('Guest sign-in choice unavailable');
   if(v.pendingPassword)v.password=v.pendingPassword;
   delete v.pendingPassword;v.signInMode=mode;await this.save(v);await this.assertEnrolledVm(v.vmId);
  }finally{if(choice?.mode==='password')choice.password.fill(0);}
 }
 /** A restarted, newly enrolled Hyper-V guest can be at the sign-in screen.
  * Establish its already-approved automatic session before Limited interactive
  * Desktop tasks. Never reboot a computer with an activation checkpoint. */
 async ensureFirstDesktopSession(signal:AbortSignal):Promise<void>{
  const v=await this.load();if(!this.deps.custody.runGuestProgram||!v?.enrollment||v.signInMode!=='automatic'||v.activation)return;
  await this.assertEnrolledVm(v.vmId);
  const script=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$name=(Get-CimInstance Win32_ComputerSystem).UserName;if($name -ceq ($env:COMPUTERNAME+'\'+$r.user)){[Console]::Write('interactive')}elseif(!$name){[Console]::Write('signed-out')}else{throw 'Existing interactive guest account preserved'}`;
  if(await this.run(script,{user:v.user},signal)==='interactive')return;
  if(process.env.NODE_ENV==='development')console.log('Host computer setup: starting first automatic Desktop session');
  await this.deps.custody.stop();const stopping=Date.now()+75000;
  while((await this.deps.custody.inspect()).runtime!=='stopped'){
   signal.throwIfAborted();if(Date.now()>=stopping)throw Error('Original graceful guest shutdown remains unconfirmed');await new Promise(resolve=>setTimeout(resolve,1000));
  }
  await this.deps.custody.open('headless');await this.waitForEnrollment(signal);
  const deadline=Date.now()+90000;
  for(;;){signal.throwIfAborted();if(await this.run(script,{user:v.user},signal)==='interactive')return;if(Date.now()>=deadline)throw Error('Automatic guest Desktop session unavailable');await new Promise(resolve=>setTimeout(resolve,2000));}
 }
 /** Copy the exact immutable baseline without creating a launcher or starting an app. */
 private applicationSource(){
  this.deps.assertRuntime();
  if(this.deps.developmentApplication){
   // Native developer composition only; no renderer input or packaged opt-in.
   if(process.env.NODE_ENV!=='development'||require('electron').app.isPackaged)throw Error('Unpackaged development application required');
   const local=this.deps.developmentApplication();
   if(!path.win32.isAbsolute(local.archivePath))throw Error('Absolute local development archive required');
   return {baseline:parseCustomerWindowsDevelopmentGuestBaseline(local.baseline),archivePath:local.archivePath};
  }
  return {baseline:installedCustomerWindowsGuestBaseline(),archivePath:customerWindowsGuestArchivePath()};
 }
 async recordDevelopmentVendorObservation(signal:AbortSignal):Promise<void>{
  if(!this.deps.developmentApplication||process.env.NODE_ENV!=='development')throw Error('Original development runtime required');
  const v=await this.load();if(!v?.enrollment)throw Error('Original enrolled guest required');
  const output=await this.run(customerWindowsDevelopmentVendorObservation,{owner:v.enrollment},signal);
  const root=(await this.location()).root;await fs.promises.writeFile(path.win32.join(root,'development-vendor-observation-'+Date.now()+'.json'),output,{flag:'wx',mode:0o600});
 }
 async needsDevelopmentApplicationRefresh(signal:AbortSignal):Promise<boolean>{
  if(!this.deps.developmentApplication||process.env.NODE_ENV!=='development')throw Error('Original development application required');
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw Error('Original enrolled development guest required');
  await this.assertEnrolledVm(v.vmId);const next=this.applicationSource().baseline;
  const prior=JSON.parse(await this.run(customerWindowsDevelopmentCopyIdentity,{owner:v.enrollment,nextSource:next.sourceCommit},signal));
  if(prior&&prior.sourceCommit!==next.sourceCommit)return true;
  // A software copy is not a completed bootstrap. Retry its existing native
  // transaction after a dependency failure without replacing copied software.
  const file=path.win32.join((await this.location()).root,'development-application-bootstrap.json');
  const st=await fs.promises.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!st)return true;
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096)throw Error('Original development bootstrap receipt required');
  const receipt=JSON.parse(await fs.promises.readFile(file,'utf8'));
  if(!receipt||Object.keys(receipt).sort().join(',')!=='kind,result,sourceCommit,vmId'||receipt.kind!=='customer-windows-development-bootstrap-v1'||receipt.vmId!==v.vmId||!/^[a-f0-9]{40}$/.test(receipt.sourceCommit))throw Error('Original development bootstrap receipt required');
  return receipt.sourceCommit!==next.sourceCommit||receipt.result?.state!=='installed';
 }
 async retireDevelopmentSoftware(signal:AbortSignal,apply=false):Promise<object>{
  if(!this.deps.developmentApplication||process.env.NODE_ENV!=='development'||require('electron').app.isPackaged)throw Error('Unpackaged development software required');
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw Error('Original enrolled development guest required');await this.assertEnrolledVm(v.vmId);
  const source=this.applicationSource().baseline.sourceCommit;
  const inventory=JSON.parse(await this.run(customerWindowsDevelopmentSoftwareRetirement,{owner:v.enrollment,nextSource:source,apply:false,candidate:null,currentBuildInfo:null},signal,45000));
  if(inventory.kind!=='aglit-development-preserved-software-v1'||inventory.state!=='inventory'||!Array.isArray(inventory.pairs)||inventory.pairs.length>64)throw Error('Original preserved software inventory required');
  const currentBaseline=typeof inventory.currentSource==='string'?this.deps.developmentApplication.baselineForSource?.(inventory.currentSource):undefined;
  const currentBuildInfo=currentBaseline?.files.find(row=>row.path==='resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json');
  const results:object[]=[];
  for(const pair of inventory.pairs.filter((row:{protected:boolean})=>row.protected===false).reverse()){
   if(results.length>=2)break;
   if(!/^[a-f0-9]{40}$/.test(pair.sourceCommit)||!/^[a-f0-9]{40}$/.test(pair.nextSource))throw Error('Closed original software pair required');
   const baseline=this.deps.developmentApplication.baselineForSource?.(pair.sourceCommit);if(!baseline)continue;
   const files=baseline.files.map(row=>({name:row.path.replace(/\//g,'\\'),sha256:row.sha256})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
   const manifestSha256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
   let result;try{result=JSON.parse(await this.run(customerWindowsDevelopmentSoftwareRetirement,{owner:v.enrollment,nextSource:source,apply,currentBuildInfo:currentBuildInfo?{bytes:currentBuildInfo.bytes,sha256:currentBuildInfo.sha256}:null,candidate:{sourceCommit:pair.sourceCommit,nextSource:pair.nextSource,version:baseline.version,manifestSha256,files:baseline.files}},signal,180000));}catch(error){signal.throwIfAborted();results.push({sourceCommit:pair.sourceCommit,nextSource:pair.nextSource,state:apply?'unconfirmed':'preserved',reason:'native-custody-or-reference-unavailable',...(error instanceof Error&&/^Guest provisioning program failed [A-Za-z]+Exception:[0-9]+:guard-?[0-9]+$/.test(error.message)?{failure:error.message}:{})});continue;}
   if(result.kind!=='aglit-development-preserved-software-v1'||result.sourceCommit!==pair.sourceCommit||result.nextSource!==pair.nextSource||!['eligible','removed'].includes(result.state))throw Error('Native preserved software retirement proof required');
   results.push(result);
  }
  const result={kind:'aglit-development-preserved-software-retirement-v1',apply,currentSource:inventory.currentSource,selectedSource:source,results};
  const root=(await this.location()).root;await fs.promises.writeFile(path.win32.join(root,'development-preserved-software-retirement-'+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});return result;
 }
 private async stageSharedApplication(signal:AbortSignal){
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Enrolled native Windows guest required');await this.assertEnrolledVm(v.vmId);
  const source=this.applicationSource(),baseline=source.baseline;
  const trace=async(stage:string)=>{if(this.deps.developmentApplication&&process.env.NODE_ENV==='development')await fs.promises.writeFile(path.win32.join((await this.location()).root,'development-application-stage.json'),JSON.stringify({kind:'aglit-development-application-stage-v1',sourceCommit:baseline.sourceCommit,stage}),{mode:0o600});};
  await trace('disk-inspection');
  if(this.deps.developmentApplication&&process.env.NODE_ENV==='development')await this.retireDevelopmentSoftware(signal,true);
  const candidates=this.deps.developmentApplication?.archiveRetirementCandidates?.();
  if(candidates&&process.env.NODE_ENV==='development'){
   if(candidates.length>64)throw Error('Bounded development archive inventory required');
   const result={kind:'aglit-development-guest-archive-retirement-v1',removed:[] as object[],freeBefore:0,freeAfter:0};
   // A long-lived source checkout can contain more than one native request's
   // budget. Keep the guest's 32-entry contract and recheck enrollment per batch.
   for(let offset=0;offset<Math.max(1,candidates.length);offset+=32){
    const batch=JSON.parse(await this.run(customerWindowsDevelopmentArchiveRetirement,{owner:v.enrollment,nextSource:baseline.sourceCommit,candidates:candidates.slice(offset,offset+32)},signal,120000));
    if(batch.kind!==result.kind||!Array.isArray(batch.removed)||batch.removed.length>32||!Number.isSafeInteger(batch.freeBefore)||!Number.isSafeInteger(batch.freeAfter))throw Error('Native guest archive retirement proof required');
    if(offset===0)result.freeBefore=batch.freeBefore;result.freeAfter=batch.freeAfter;result.removed.push(...batch.removed);
   }
   const root=(await this.location()).root;await fs.promises.writeFile(path.win32.join(root,'development-guest-archive-retirement-'+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});
  }
  if(this.deps.custody.growDisk){
   const inspect=async(expand:boolean)=>{
    const value=JSON.parse(await this.run(customerWindowsDiskHeadroom,{owner:v.enrollment,expand},signal,45000));
    if(!value||Object.keys(value).sort().join(',')!=='expandable,freeBytes,geometry,layout,totalBytes'||!Number.isSafeInteger(value.freeBytes)||value.freeBytes<0||!Number.isSafeInteger(value.totalBytes)||value.totalBytes<=0||typeof value.expandable!=='boolean')throw Error('Original guest disk capacity required');
    checkedWindowsDiskGeometry(value.geometry);
    return value as {freeBytes:number;totalBytes:number;expandable:boolean};
   };
   const required=baseline.bytes+baseline.files.reduce((sum,file)=>sum+file.bytes,0)+2*1024**3;
   const before=await inspect(false);
   await trace('disk-inspected');
   if(before.freeBytes<required){
    if(!before.expandable)throw Error('Free space in the original mini computer before updating');
    const additional=Math.ceil((required-before.freeBytes)/(1024**3))*1024**3;
    if(additional>32*1024**3)throw Error('Mini computer update exceeds the native disk growth budget');
    await this.deps.custody.growDisk(additional,signal);
    await trace('virtual-disk-expanded');
    const after=await inspect(true);if(after.freeBytes<required)throw Error('Mini computer disk expansion remains unconfirmed');
    if(this.deps.developmentApplication&&process.env.NODE_ENV==='development')await fs.promises.writeFile(path.win32.join((await this.location()).root,'development-disk-headroom-'+Date.now()+'.json'),JSON.stringify({kind:'aglit-development-disk-headroom-v1',sourceCommit:baseline.sourceCommit,before:before.freeBytes,after:after.freeBytes,additionalBytes:additional}),{flag:'wx',mode:0o600});
   }
  }
  await trace('application-copy');
  if(baseline.kind==='aglit-development-windows-guest-v1'&&this.deps.developmentApplication?.baselineForSource){
   const prior=JSON.parse(await this.run(customerWindowsDevelopmentCopyIdentity,{owner:v.enrollment,nextSource:baseline.sourceCommit},signal));
   if(prior&&prior.sourceCommit!==baseline.sourceCommit){
    if(Object.keys(prior).sort().join(',')!=='manifestSha256,sourceCommit,version'||!/^[a-f0-9]{40}$/.test(prior.sourceCommit))throw Error('Existing configured development application preserved');
    const previous=this.deps.developmentApplication.baselineForSource(prior.sourceCommit);if(!previous)throw Error('Retained previous development build required');
    const previousFiles=previous.files.map(row=>({name:row.path.replace(/\//g,'\\'),sha256:row.sha256})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    const manifestSha256=createHash('sha256').update(JSON.stringify(previousFiles)).digest('hex');
    if(previous.version!==prior.version||manifestSha256!==prior.manifestSha256)throw Error('Previous development reservation changed');
    if(await this.run(customerWindowsDevelopmentSoftwareRefresh,{owner:v.enrollment,next:{sourceCommit:baseline.sourceCommit,version:baseline.version},previous:{kind:previous.kind,sourceCommit:previous.sourceCommit,version:previous.version,manifestSha256,files:previous.files}},signal,180000)!=='refreshed')throw Error('Development application refresh unavailable');
   }
  }
  const files=baseline.files.map(row=>({name:row.path.replace(/\//g,'\\'),sha256:row.sha256})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const prepare=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.guestHardwareId -or $sid.Value -ne $r.guestSid){throw 'Native VM required'};$p=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\application';if(!(Test-Path -LiteralPath $p)){New-Item -ItemType Directory -Path $p|Out-Null;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};Set-Acl -LiteralPath $p -AclObject $acl};$st=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected){throw 'Existing application preserved'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing application preserved'}};[Console]::Write($p)`;
  const target=await this.run(prepare,v.enrollment,signal);
  if(!path.win32.isAbsolute(target)||!target.endsWith('\\Aglit Customer Guest\\application'))throw new Error('Private guest application path unavailable');
  const sourceCommit=baseline.sourceCommit,version=baseline.version;
  const plan=JSON.parse(await this.run(customerWindowsApplicationCopyPlan,{owner:v.enrollment,sourceCommit,version,files,archiveSha256:baseline.sha256,archiveBytes:baseline.bytes,manifestSha256:createHash('sha256').update(JSON.stringify(files)).digest('hex')},signal,120000));
  if(!plan||Object.keys(plan).sort().join(',')!=='fresh,missing'||typeof plan.fresh!=='boolean'||!Array.isArray(plan.missing)||plan.missing.length>files.length||plan.missing.some((name:unknown)=>typeof name!=='string'||!files.some(item=>item.name===name)))throw new Error('Exact native baseline resume proof unavailable');
  // A private qualification/customer build may carry the immutable guest archive.
  // No repository token or host account material is required inside the guest.
  const bundled=source.archivePath;
  let archivePath:string|undefined;
  let bundledStat:fs.Stats|undefined;
  try{bundledStat=await fs.promises.lstat(bundled);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  if(bundledStat){
   const stamp=(st:fs.Stats)=>[st.dev,st.ino,st.nlink,st.size,st.mtimeMs,st.ctimeMs].join(':');
   const original=stamp(bundledStat);
   if(!bundledStat.isFile()||bundledStat.isSymbolicLink()||bundledStat.nlink!==1||bundledStat.size!==baseline.bytes||(await fs.promises.realpath(bundled)).toLowerCase()!==bundled.toLowerCase())throw new Error('Pinned bundled Windows archive required');
   const hash=createHash('sha256');for await(const bytes of fs.createReadStream(bundled))hash.update(bytes);
   if(hash.digest('hex')!==baseline.sha256||stamp(await fs.promises.lstat(bundled))!==original)throw new Error('Bundled Windows archive changed');
   archivePath=path.win32.join(path.win32.dirname(target),'native-baseline-'+baseline.sha256+'.zip');
   if(signal.aborted)throw new Error('Native archive transfer cancelled');
   const existing=await this.run(String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId -or $sid -ne $r.owner.guestSid){throw 'Original guest archive required'};$expected=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Aglit Customer Guest\native-baseline-'+$r.sha256+'.zip');if($r.path -cne $expected){throw 'Original private archive path required'};if(!(Test-Path -LiteralPath $expected)){[Console]::Write('missing');exit};$st=Get-Item -LiteralPath $expected -Force;$acl=Get-Acl -LiteralPath $expected;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Existing guest archive type differs'};if($st.Length -ne $r.bytes){throw 'Existing guest archive size differs'};$archiveOwner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;if($archiveOwner -cnotin @($sid,'S-1-5-32-544')){throw 'Existing guest archive owner differs'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Existing guest archive access differs'}};if((Get-FileHash -LiteralPath $expected -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.sha256){throw 'Existing guest archive checksum differs'};if($archiveOwner -cne $sid){$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));Set-Acl -LiteralPath $expected -AclObject $acl;if((Get-Acl -LiteralPath $expected).GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Guest archive ownership repair failed'}};[Console]::Write('present')`,{owner:v.enrollment,path:archivePath,sha256:baseline.sha256,bytes:baseline.bytes},signal,120000);
   if(existing!=='present'&&existing!=='missing')throw new Error('Exact private archive state required');
   const targetArchivePath=archivePath;
   if(existing==='missing')await this.password(v,file=>this.deps.custody.guestControl(['copyto','--username',v.user,'--passwordfile',file,'--no-replace',bundled,targetArchivePath],undefined,25*60*1000+5000,signal));
   // The guest independently verifies the exact descriptor digest after copy.
   if(stamp(await fs.promises.lstat(bundled))!==original)throw new Error('Bundled Windows archive changed during transfer');
  }
  if(await this.run(baseline.kind==='aglit-development-windows-guest-v1'?customerWindowsInstallDevelopmentBaseline():customerWindowsInstallNativeBaseline,{owner:v.enrollment,baseline,...(archivePath?{archivePath}:{})},signal,25*60*1000)!=='installed')throw new Error('Actual immutable Windows guest baseline unavailable');
  if(JSON.stringify(this.applicationSource().baseline)!==JSON.stringify(baseline))throw new Error('Installed Windows baseline pins changed');
  await this.assertEnrolledVm(v.vmId);return {vmId:v.vmId,owner:v.enrollment,baseline,sourceCommit,version,files};
 }
 async installSharedApplication(signal:AbortSignal):Promise<CustomerWindowsApplicationBootstrap>{
  if(!this.deps.developmentApplication&&!(this.deps.developmentSource&&getWindowsDevelopmentSourceCapability()))return this.installCliApplication(signal);
  const {vmId,owner,baseline,sourceCommit,version,files}=await this.stageSharedApplication(signal);
  if(this.deps.developmentSource&&getWindowsDevelopmentSourceCapability()){
    await this.prepareDevelopmentSource({vmId,owner,baseline,sourceCommit,version,files},signal);await this.deps.developmentSource.waitForReady(owner,signal);await this.assertEnrolledVm(vmId);return {state:'installed',sourceCommit,version,nativeRuntimeHandoff:'unverified'};
  }
  const receipt=parseCustomerWindowsApplicationBootstrap(JSON.parse(await this.run(baseline.kind==='aglit-development-windows-guest-v1'?customerWindowsDevelopmentAppBootstrap():customerWindowsSharedAppBootstrap,{owner,sourceCommit,version,files,baseline},signal,customerWindowsApplicationBootstrapTimeoutMs)),sourceCommit,version);
  await this.assertEnrolledVm(vmId);
  if(baseline.kind==='aglit-development-windows-guest-v1'&&receipt.state==='installed'){
   const root=(await this.location()).root,file=path.win32.join(root,'development-application-bootstrap.json'),temporary=path.win32.join(root,randomUUID()+'.tmp');
   await fs.promises.writeFile(temporary,JSON.stringify({kind:'customer-windows-development-bootstrap-v1',vmId,sourceCommit,result:receipt}),{flag:'wx',mode:0o600});await fs.promises.rename(temporary,file);
  }
  return receipt;
 }
 async installCliApplication(signal:AbortSignal):Promise<CustomerWindowsApplicationBootstrap>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw Error('Original enrolled Windows VM required');
  await this.assertEnrolledVm(v.vmId);await this.ensureHostTransport(v);
  const artifact=await customerCliBootstrapResource(),data={owner:v.enrollment,descriptor:artifact.cliBootstrap};
  const plan=JSON.parse(await this.runRecord(v,customerWindowsCliBootstrapPlan,data,signal,30000));
  if(!plan||Object.keys(plan).sort().join(',')!=='path,present'||typeof plan.present!=='boolean'||typeof plan.path!=='string'||
    !path.win32.isAbsolute(plan.path)||!plan.path.endsWith('\\host-transport-v1\\cli-bootstrap\\'+artifact.sha256+'.zip'))throw Error('Fixed original CLI bootstrap destination required');
  if(!plan.present)await this.password(v,file=>this.deps.custody.guestControl(['copyto','--username',v.user,'--passwordfile',file,'--no-replace',artifact.file,plan.path],undefined,120000,signal));
  const output=JSON.parse(await this.runRecord(v,customerWindowsCliBootstrapInstall,data,signal,31*60*1000));
  await this.assertEnrolledVm(v.vmId);
  if(output?.state!=='installed'||typeof output.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(output.sourceCommit)||typeof output.version!=='string'||!/^\d+\.\d+\.\d+$/.test(output.version))throw Error('Actual CLI Desktop installation required');
  return parseCustomerWindowsApplicationBootstrap(output,output.sourceCommit,output.version);
 }
 /** Managed employee composition stages the ordinary native baseline only. It
  * never creates customer account copies, configuration grants or checkpoints. */
 async stageManagedApplication(binding:CustomerManagedWindowsVBoxBinding,signal:AbortSignal){
  return this.managedVBox(binding,async(_v,held)=>{const staged=await this.stageSharedApplication(AbortSignal.any([signal,held.signal]));return Object.freeze({state:'staged' as const,sourceCommit:staged.sourceCommit,version:staged.version,baselineFingerprint:staged.baseline.baselineFingerprint});});
 }
 async restoreManagedEmployee(binding:CustomerManagedWindowsVBoxBinding,value:unknown,signal:AbortSignal){
  const plan=parseManagedWindowsEmployeeRestorePlan(value,parseCustomerManagedWindowsVBoxEnrollment);
  if((Object.keys(binding.enrollment) as (keyof typeof binding.enrollment)[]).some(name=>plan.binding[name]!==binding.enrollment[name])||plan.operationId!==binding.enrollment.restoreOperationId)throw Error('Original native-bound employee restore plan required');
  return this.managedVBox(binding,async(v,held)=>{
   signal=AbortSignal.any([signal,held.signal]);signal.throwIfAborted();
   const assets=openCustomerManagedWindowsAssets();
   try{
    assets.assertCurrent();
    // The native coordinator admits the protected plan. No caller supplies this
    // payload path, a destination, executable or guest source program.
    const programData=await runCustomerWindowsVerification("[Console]::Write([Environment]::GetFolderPath('CommonApplicationData'))");
    if(!path.win32.isAbsolute(programData)||path.win32.normalize(programData)!==programData)throw Error('Canonical native ProgramData required');
    const payload=path.win32.join(programData,'Aglit AI Host Controller','managed','employee-restores',plan.operationId,'payload.zip');
    const st=await fs.promises.lstat(payload);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size!==plan.archive.bytes||(await fs.promises.realpath(payload)).toLowerCase()!==payload.toLowerCase())throw Error('Original protected employee payload required');
    const pins=await pinManagedWindowsVBoxFiles([{path:payload,bytes:plan.archive.bytes,sha256:plan.archive.sha256},{path:assets.signerPath,bytes:assets.descriptor.signer.bytes,sha256:assets.descriptor.signer.sha256}]);
    try{
     const operationSignal=AbortSignal.any([signal,pins.signal]);operationSignal.throwIfAborted();
     const staged=JSON.parse(await this.run(prepareManagedWindowsVBoxPayload,{binding:binding.enrollment,archive:plan.archive,signer:assets.descriptor.signer},operationSignal,120000));
     if(!staged||Object.keys(staged).sort().join(',')!=='directory,payload,signer'||typeof staged.directory!=='string'||!path.win32.isAbsolute(staged.directory)||!staged.directory.endsWith('\\Aglit Managed Restore\\'+plan.operationId)||!['present','missing'].includes(staged.payload)||!['present','missing'].includes(staged.signer))throw Error('Fixed private guest restore stage required');
     for(const row of [{state:staged.payload,source:payload,name:'payload.zip',slot:'payload',pin:plan.archive},{state:staged.signer,source:assets.signerPath,name:'aglit-codex-signed-proxy.js',slot:'signer',pin:assets.descriptor.signer}]){
      if(row.state==='missing'){
       const seal=parseCustomerManagedWindowsPayloadSealRequest({binding:binding.enrollment,slot:row.slot,bytes:row.pin.bytes,sha256:row.pin.sha256});
       await this.password(v,file=>this.deps.custody.guestControl(['copyto','--username',v.user,'--passwordfile',file,'--no-replace',row.source,path.win32.join(staged.directory,row.name)],undefined,60*60*1000,operationSignal));
       pins.assertLive();assets.assertCurrent();
       // Only this successful copy of an initially missing fixed slot may be
       // sealed. Preparation still refuses preexisting unprotected partials.
       if(await this.runRecord(v,sealManagedWindowsVBoxPayload,seal,operationSignal,60*60*1000)!=='sealed')throw Error('Actual copied managed slot sealing required');
      }
      pins.assertLive();assets.assertCurrent();
     }
     const baseline=installedCustomerWindowsGuestBaseline(),names=[managedWindowsEmployeeNodePath,...managedWindowsEmployeeWorkerFiles];
     const files=names.map(name=>{const rows=baseline.files.filter(row=>row.path===name);if(rows.length!==1)throw Error('Complete canonical restore worker baseline required');return rows[0];});
     const tools=parseManagedWindowsEmployeeRestoreTools({nodeSha256:files[0].sha256,files});
     const output=await this.run(managedWindowsEmployeeGuestRestoreProgram,{binding:binding.enrollment,plan,tools},operationSignal,60*60*1000);
     const receipt=parseManagedWindowsEmployeeRestoreResult(JSON.parse(output),plan);
     pins.assertLive();assets.assertCurrent();return Object.freeze(receipt);
    }finally{await pins.close();}
   }finally{assets.close();}
  });
 }
 /** First managed bootstrap only. Existing VM/app/signer processes are preserved. */
 async startManagedApplication(binding:CustomerManagedWindowsVBoxBinding,signal:AbortSignal,desktopReleaseChannel:ManagedWindowsDesktopReleaseChannel){
  desktopReleaseChannel=parseManagedWindowsDesktopReleaseChannel(desktopReleaseChannel);
  return this.managedVBox(binding,async(v,held)=>{signal=AbortSignal.any([signal,held.signal]);signal.throwIfAborted();const assets=openCustomerManagedWindowsAssets();try{
   assets.assertCurrent();const baseline=installedCustomerWindowsGuestBaseline();
   if(await this.run(assertManagedWindowsVBoxRestored,{binding:binding.enrollment},signal)!=='restored')throw Error('Actual completed employee restore required');
   const request={binding:binding.enrollment,baseline,signer:assets.descriptor.signer,desktopReleaseChannel};
   if(await this.run(bootstrapManagedWindowsVBoxApplication,{...request,phase:'preference'},signal)!=='configured')throw Error('Actual managed Desktop public release preference required');
   // Reuse the native sign-in policy without rewriting the sealed provisioning
   // record or accepting a changed administrator ciphertext pin.
   if(await this.run(customerWindowsGuestSignIn,{owner:v.enrollment,user:v.user,mode:'automatic',password:v.password,oldPassword:v.password,changePassword:false},signal)!=='configured')throw Error('Actual managed guest sign-in policy required');
   const result=JSON.parse(await this.run(bootstrapManagedWindowsVBoxApplication,{...request,phase:'bootstrap'},signal,15*60*1000));
   if(!result||Object.keys(result).sort().join(',')!=='baselineFingerprint,deviceId,gatewayPreflight,kind,sourceCommit,started,vmId'||result.kind!=='aglit-managed-windows-vbox-bootstrap-v1'||result.deviceId!==binding.enrollment.deviceId||result.vmId!==binding.enrollment.vmId||result.sourceCommit!==baseline.sourceCommit||result.baselineFingerprint!==baseline.baselineFingerprint||typeof result.started!=='boolean'||result.gatewayPreflight!==true)throw Error('Actual ordinary managed bootstrap required');
   assets.assertCurrent();return Object.freeze(result);
  }finally{assets.close();}});
 }
 async openManagedProductUi(binding:CustomerManagedWindowsVBoxBinding,signal?:AbortSignal){
  signal?.throwIfAborted();
  const admitted=await this.admitManagedVBox(binding),v=admitted.record;
  let connection:Awaited<ReturnType<typeof openManagedWindowsVBoxProductUi>>|undefined;
  try{
   const uiSignal=signal?AbortSignal.any([signal,admitted.held.signal]):admitted.held.signal;uiSignal.throwIfAborted();
   const baseline=installedCustomerWindowsGuestBaseline(),node=baseline.files.find(row=>row.path==='resources/app.asar.unpacked/dist-electron/runtime/node.exe');
   if(!node||!v.enrollment)throw Error('Actual admitted managed guest Node required');
   connection=await this.password(v,file=>openManagedWindowsVBoxProductUi({custody:this.deps.custody,owner:v.enrollment!,enrollment:binding.enrollment,nodeSha256:node.sha256,passwordFile:file,user:v.user,signal:uiSignal,
    renewGrant:challenge=>this.managedVBox(binding,(current,held)=>this.runRecord(current,managedWindowsVBoxViewerGrantProgram,{owner:current.enrollment,scope:{guestSid:binding.enrollment.guestSid,guestHardwareId:binding.enrollment.guestHardwareId,guestNodePath:'native-local-application-node',guestNodeSha256:node.sha256,proof:{kind:'aglit-managed-windows-guest-ui-scope-v1',deviceId:binding.enrollment.deviceId,vmId:binding.enrollment.vmId,publicKeyFingerprint:binding.enrollment.publicKeyFingerprint,challenge}}},AbortSignal.any([uiSignal,held.signal]),30000)),
    releaseCustody:()=>admitted.held.close(),assertLive:async()=>{this.deps.assertRuntime();admitted.held.assertLive();await binding.assertLeaseLive();}}));
   uiSignal.throwIfAborted();admitted.held.assertLive();await assertCustomerManagedWindowsVBoxBinding(binding);await this.assertEnrolledVm(binding.enrollment.vmId);uiSignal.throwIfAborted();return connection;
  }catch(error){try{await connection?.detach();}finally{await admitted.held.close();}throw error;}
 }
 async hasCodexLogin(signal:AbortSignal):Promise<boolean>{
  signal.throwIfAborted();const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')return false;
  await this.assertEnrolledVm(v.vmId);
  const result=await this.run(customerWindowsCodexLoginState,{owner:v.enrollment},signal);
  await this.assertEnrolledVm(v.vmId);signal.throwIfAborted();
  if(result!=='connected'&&result!=='missing')throw Error('Native guest Codex observation unavailable');
  return result==='connected';
 }
 async copyProviderAccounts(references:readonly CustomerWindowsAccountReference[],credential:(reference:CustomerWindowsAccountReference)=>Promise<Buffer>,signal:AbortSignal):Promise<{provider:string;accountId:string;state:'copied'}[]>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled'||references.length>4)throw new Error('Native guest account transfer unavailable');
  const result:{provider:string;accountId:string;state:'copied'}[]=[];
  for(const reference of references){
   if(signal.aborted||reference.vmId!==v.vmId||!uuid.test(reference.accountId)||!['codex','claude','grok','muse'].includes(reference.provider))throw new Error('Selected enrolled guest account required');
   await this.assertEnrolledVm(v.vmId);const bytes=await credential(reference);
   try{if(bytes.length>65536)throw new Error('Provider account unavailable');const copied=JSON.parse(await this.run(customerWindowsProviderCopy,{owner:v.enrollment,provider:reference.provider,accountId:reference.accountId,credential:bytes.toString('base64')},signal));
    if(!copied||copied.provider!==reference.provider||copied.accountId!==reference.accountId||copied.state!=='copied')throw new Error('Actual provider copy unavailable');result.push(copied);
   }finally{bytes.fill(0);}
  }await this.assertEnrolledVm(v.vmId);return result;
 }
 async configureModelWorker(selection:{provider:'codex'|'grok'|'claude'|'muse'|'antigravity';accountId:string;model:string;browserAccountId?:string},signal:AbortSignal):Promise<void>{
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled'||!selection||Object.keys(selection).sort().join(',')!==(selection.browserAccountId?'accountId,browserAccountId,model,provider':'accountId,model,provider')||!['codex','grok','claude','muse'].includes(selection.provider)||!uuid.test(selection.accountId)||(selection.browserAccountId&&!uuid.test(selection.browserAccountId))||! /^[A-Za-z0-9._:/-]{1,128}$/.test(selection.model))throw new Error('Closed native guest model selection required');
  await this.assertEnrolledVm(v.vmId);
  const script=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId -or $sid.Value -ne $r.owner.guestSid){throw 'Original guest required'};$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile';$receipt=Get-Content -LiteralPath (Join-Path $profile ('provider-account-copies\'+$r.selection.provider+'.json')) -Raw|ConvertFrom-Json;if($receipt.installationId -ne $r.owner.installationId -or $receipt.vmId -ne $r.owner.vmId -or $receipt.guestSid -ne $sid.Value -or $receipt.provider -ne $r.selection.provider -or $receipt.accountId -ne $r.selection.accountId){throw 'Actual selected guest account required'};$value=[pscustomobject]@{kind='customer-windows-model-selection-v1';installationId=$r.owner.installationId;vmId=$r.owner.vmId;guestSid=$sid.Value;enrollmentRevision=$r.owner.enrollmentRevision;provider=$r.selection.provider;accountId=$r.selection.accountId;model=$r.selection.model};$rBrowser=$r.selection.browserAccountId;if($rBrowser){$browserReceipt=Get-Content -LiteralPath (Join-Path $profile 'provider-account-copies\\codex.json') -Raw|ConvertFrom-Json;if($browserReceipt.installationId -ne $r.owner.installationId -or $browserReceipt.vmId -ne $r.owner.vmId -or $browserReceipt.guestSid -ne $sid.Value -or $browserReceipt.provider -ne 'codex' -or $browserReceipt.accountId -ne $rBrowser){throw 'Actual selected browser account required'};Add-Member -InputObject $value -NotePropertyName browserAccountId -NotePropertyValue $rBrowser};$file=Join-Path $profile 'windows-model-selection.json';$json=$value|ConvertTo-Json -Compress;if(Test-Path -LiteralPath $file){$st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file;if(($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $st.Length -gt 4096 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected -or (Get-Content -LiteralPath $file -Raw).Trim() -ne $json){throw 'Existing model selection preserved'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing model selection preserved'}}}else{New-Item -ItemType File -Path $file|Out-Null;$acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))};Set-Acl -LiteralPath $file -AclObject $acl;[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))};[Console]::Write('selected')`;
  if(await this.run(script,{owner:v.enrollment,selection},signal)!=='selected')throw new Error('Native model selection unavailable');await this.assertEnrolledVm(v.vmId);
 }
 /** Local custody snapshot only. The existing product lease authenticates every transport request. */
 async readHostControlOwner(){
  const v=await this.load();
  if(!v?.enrollment||v.state!=='enrolled')throw Error('Existing native guest enrollment required');
  return Object.freeze({...v.enrollment});
 }
 async getConnection(){
  await this.resumeDevelopmentSource();
  const v=await this.load();if(!v||!v.enrollment||v.state!=='enrolled')throw new Error('Actual enrolled Windows VM required');await this.assertEnrolledVm(v.vmId);
  const enrollment=Object.freeze({...v.enrollment});
  return Object.freeze({enrollment,
   verifyPublicRelease:async(data:{selector:CustomerPublicReleaseCheck;requestId:string;buildFingerprint?:string;observe?:true;employeeId:string})=>{
    await this.assertEnrolledVm(v.vmId);await this.ensureHostTransport(v);
    const program=windowsReleaseGuestProgram();
    const output=await this.run(WINDOWS_RELEASE_GUEST_NATIVE,{owner:enrollment,nodeSha256:customerWindowsHostTransport.sha256,program:Buffer.from(program).toString('base64'),data:{...data,owner:enrollment}},undefined,440000);
    await this.assertEnrolledVm(v.vmId);return parseCustomerWindowsPublicReleaseToolsProof(JSON.parse(output));
   },
   readDownloadObservation:async(data:{provider:string;model:string;employeeName:string;systemPrompt:string;producerSourceCommit:string;since:number;viewer?:object;requireIdle?:true})=>{
    await this.assertEnrolledVm(v.vmId);await this.ensureHostTransport(v);
    const baseline=this.deps.developmentApplication?this.applicationSource().baseline:undefined;
    const program=String.raw`(async()=>{const fs=require('fs'),path=require('path');const root=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest/profile');`+CUSTOMER_DOWNLOAD_GUEST_OBSERVATION+String.raw`})();`;
    // Keep source and data on the original private stdin transport. The fixed
    // driver stays below Windows' native argument limit as this proof evolves.
    const driver=String.raw`let input='';process.stdin.on('data',b=>{input+=b;if(Buffer.byteLength(input)>131072)process.exit(1)});process.stdin.on('end',()=>{try{const r=JSON.parse(input);if(!r||Object.keys(r).sort().join(',')!=='data,program,sha256'||typeof r.program!=='string'||typeof r.sha256!=='string'||!/^[a-f0-9]{64}$/.test(r.sha256))throw Error();const source=Buffer.from(r.program,'base64');if(source.toString('base64')!==r.program||require('node:crypto').createHash('sha256').update(source).digest('hex')!==r.sha256)throw Error();const data=r.data;Promise.resolve(eval(source.toString('utf8'))).catch(()=>{process.exitCode=1})}catch{process.exitCode=1}});`;
    const script=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid -cne $r.owner.guestSid){throw 'Original guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile'
function Private($file){$s=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file;if(($s.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private native record required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native record required'}}}
Private $parent;Private $profile
foreach($file in @('native-local-owner.json','windows-model-selection.json','ipc\sdk-ipc.json',('provider-account-copies\'+$r.provider+'.json'))){$p=Join-Path $profile $file;Private (Split-Path $p);Private $p}
$node=Join-Path $parent 'host-transport-v1\node.exe';Private (Split-Path $node);[AglitPrivateGuestFile]::Verify($node,$sid,$true)
if($r.nodeSha256 -cne '${customerWindowsHostTransport.sha256}' -or (Get-Item -LiteralPath $node).Length -ne ${customerWindowsHostTransport.bytes} -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsHostTransport.sha256}'){throw 'Admitted native Host transport required'}
$start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$node;$start.Arguments='-e "eval(Buffer.from(''${Buffer.from(driver).toString('base64')}'',''base64'').toString())"';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
$start.EnvironmentVariables.Clear();foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE')){if([Environment]::GetEnvironmentVariable($name)){$start.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
$child=New-Object Diagnostics.Process;$child.StartInfo=$start
try{if(!$child.Start()){throw 'Original native observation child required'};$child.StandardInput.Write((@{program=$r.program;sha256=$r.programSha256;data=$r.data}|ConvertTo-Json -Depth 16 -Compress));$child.StandardInput.Close();$read=$child.StandardOutput.ReadToEndAsync();$errors=$child.StandardError.ReadToEndAsync();if(!$child.WaitForExit(45000)){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Native observation closure unconfirmed'};throw 'Native observation timed out'};if($child.ExitCode -ne 0 -or !$read.Wait(2000)-or $read.Result.Length -gt 16384 -or !$errors.Wait(2000)-or $errors.Result.Length -gt 0){throw 'Native observation unavailable'};[Console]::Write($read.Result)}finally{if($child.HasExited){$child.Dispose()}else{throw 'Original native observation child closure unconfirmed'}}
`;
    const hostReadStartedAt=Date.now();
    const output=await this.run(script,{owner:enrollment,provider:data.provider,nodeSha256:customerWindowsHostTransport.sha256,program:Buffer.from(program).toString('base64'),programSha256:createHash('sha256').update(program).digest('hex'),data:{...data,owner:enrollment,...(baseline?{baseline:{sourceCommit:baseline.sourceCommit,fingerprint:baseline.baselineFingerprint}}:{})}},undefined,60000);
    await this.assertEnrolledVm(v.vmId);return {...JSON.parse(output),hostReadStartedAt,hostReadCompletedAt:Date.now()};
   },
   openProductUi:async()=>{
    let reconnectPhase='enrollment';
    try{
    await this.assertEnrolledVm(v.vmId);
    reconnectPhase='transport';
    await this.ensureHostTransport(v);
    reconnectPhase='relay';
    const lease=await this.password(v,file=>openCustomerWindowsGuestUiLease({custody:this.deps.custody,owner:enrollment,
     nodeSha256:customerWindowsHostTransport.sha256,user:v.user,passwordFile:file,
     // The authenticated native process is permanently bound to the original
     // scope and SDK audience. Per-request checks must not spawn guestcontrol
     // processes for assets/streams; teardown and expiry revoke this lease.
     assertLive:async()=>{this.deps.assertRuntime();},
    }));
    lease.renewSdkToken=async()=>{
     await this.assertEnrolledVm(v.vmId);let token:Buffer|undefined;
     try{
      const raw=await this.runRecord(v,customerWindowsGuestUiRenewal,{owner:enrollment},AbortSignal.timeout(60000),30000);
      if(!/^[A-Za-z0-9._~-]{16,8190}$/.test(raw))throw Error('Fresh original guest authorization required');
      token=Buffer.from(raw);await this.assertEnrolledVm(v.vmId);return token;
     }catch(error){token?.fill(0);throw error;}
    };
    let observer:((value:object)=>void)|undefined,diagnostic:number|undefined;
    if(this.deps.developmentApplication&&process.env.NODE_ENV==='development'){try{const paths=await this.location();diagnostic=fs.openSync(path.win32.join(paths.root,'development-ui-transport-'+Date.now()+'.json'),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);let last=0;observer=value=>{if(diagnostic===undefined||Date.now()-last<500)return;last=Date.now();try{fs.ftruncateSync(diagnostic,0);fs.writeSync(diagnostic,JSON.stringify({kind:'aglit-development-ui-transport-v1',...value}),0,'utf8');}catch{}};}catch{}}
    const closeDiagnostic=()=>{if(diagnostic!==undefined){try{fs.closeSync(diagnostic);}catch{}diagnostic=undefined;}};
    try{
     reconnectPhase='identity';
     const nativeIdentity=await this.readChatIdentity();
     await lease.assertLive();
     reconnectPhase='proxy';
     const connection=await openCustomerWindowsGuestUi(lease,observer);connection.onInvalidated(closeDiagnostic);
     return {...connection,nativeIdentity};
    }catch(error){closeDiagnostic();await lease.close();throw error;}
    }catch(error){try{await recordCustomerWindowsReconnectFailure((await this.location()).root,reconnectPhase,error);}catch{}throw error;}
   },
   configureModelWorker:(selection:{provider:'codex'|'grok'|'claude'|'muse'|'antigravity';accountId:string;model:string;browserAccountId?:string},signal:AbortSignal)=>this.configureModelWorker(selection,signal),
   copyProviderAccounts:(references:readonly CustomerWindowsAccountReference[],credential:(reference:CustomerWindowsAccountReference)=>Promise<Buffer>,signal:AbortSignal)=>this.copyProviderAccounts(references,credential,signal),
   invokeLocalSdk:async(operation:'/customer-guest/configuration'|'/customer-guest/session-authority',body:object,signal?:AbortSignal)=>{
    if(!['/customer-guest/configuration','/customer-guest/session-authority'].includes(operation)||!body||Array.isArray(body))throw new Error('Fixed native SDK operation required');
    await this.assertEnrolledVm(v.vmId);let output:string;try{output=await this.run(localSdkScript,{owner:enrollment,path:operation,body},signal,95000);}catch(error){
     if(this.deps.developmentApplication&&process.env.NODE_ENV==='development'&&!require('electron').app.isPackaged&&!signal?.aborted){try{const diagnostic=await this.run(customerWindowsDevelopmentStartupObservation,{owner:enrollment},signal,45000);if(Buffer.byteLength(diagnostic)>65536)throw Error('Bounded startup observation required');const value=JSON.parse(diagnostic);if(value.kind!=='aglit-development-windows-startup-v1'||value.guestHardwareId!==enrollment.guestHardwareId||value.guestSid!==enrollment.guestSid)throw Error('Original startup observation required');const paths=await this.location();await fs.promises.writeFile(path.win32.join(paths.root,'development-desktop-startup-'+Date.now()+'.json'),diagnostic,{flag:'wx',mode:0o600});console.log('Development guest startup observation saved');}catch{console.warn('Development guest startup observation unavailable');}}
     throw error;
    }const result=JSON.parse(output);
    if(!result||typeof result!=='object'||Array.isArray(result)||result.local_installation_id!==enrollment.installationId)throw new Error('Native guest SDK ownership changed');
    await this.assertEnrolledVm(v.vmId);return result as Record<string,unknown>;
   },
  });
 }
 async readNativeReadiness(action:'start'|'status',signal:AbortSignal){
  if(!['start','status'].includes(action)||signal.aborted)throw new Error('Fixed native readiness action required');
  const connection=await this.getConnection();
  const response=await connection.invokeLocalSdk('/customer-guest/session-authority',{action},signal);
  if(signal.aborted)throw new Error('Native readiness cancelled');
  return readCustomerWindowsNativeReadiness(response,connection.enrollment.installationId);
 }
 /** Denial/retry metadata only; never a guest SDK, model or browser grant. */
 async activationCheckpoint():Promise<Readonly<ActivationCheckpoint>|undefined>{const v=await this.load();return v?.activation?Object.freeze({...v.activation}):v?.state==='enrolled'&&v.activationTracking!==1?Object.freeze({state:'error'}):undefined;}
 async hasRecordedUnfinishedActivationFailure():Promise<boolean>{const v=await this.load();return Boolean(v?.state==='enrolled'&&v.enrollment&&v.activationTracking===1&&v.activation?.state==='error'&&v.activation.employeeId===undefined);}
 async recordActivation(state:ActivationCheckpoint['state'],employeeId?:string){
  const checkpoint=parseCustomerWindowsActivation({state,...(employeeId!==undefined?{employeeId}:{})});
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Actual enrolled activation required');
  await this.assertEnrolledVm(v.vmId);
  v.activationTracking=1;v.activation=checkpoint;await this.save(v);
 }
 async markDescriptionPending(){
  const v=await this.load();if(!v?.enrollment||v.state!=='enrolled')throw new Error('Original enrolled guest required');
  const actual=await this.deps.custody.inspect();
  if(actual.vmId!==v.vmId||actual.runtime!=='stopped')throw new Error('Shut down the original mini computer first');
  // A denial-only pending state can be written while the guest is off. No live
  // guest/session grant or configured-agent claim is created by this operation.
  v.activationTracking=1;v.activation={state:'error'};await this.save(v);
 }
 async state():Promise<'unprepared'|'installing-windows'|'enrolled'>{const v=await this.load();return !v?'unprepared':v.state==='enrolled'?'enrolled':'installing-windows';}
}
