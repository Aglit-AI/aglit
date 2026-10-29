import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsHiddenGuestTaskPrelude} from './customer-windows-hidden-guest-task';
import {windowsSystemPromptInstallPrelude} from '../../host-setup-shared/src/contracts/windows-system-prompt-install';
const windowsGuestApplicationOwnerPrelude=customerWindowsHiddenGuestTaskPrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or $sid.Value -ne $r.owner.guestSid -or $hardware -ne $r.owner.guestHardwareId){throw 'Native enrolled VM required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
$profile=Join-Path $parent 'profile'
$application=Join-Path $parent 'application'
$marker=Get-Content -LiteralPath (Join-Path $profile 'native-local-owner.json') -Raw|ConvertFrom-Json
foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$name -ne $r.owner.$name){throw 'Guest enrollment changed'}}
foreach($p in @($parent,$profile,$application)){
 $item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
 if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected){throw 'Private guest application required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private guest application required'}}
}
function OwnsGuestInteractiveTask($task){
 $account=[string]$task.Principal.UserId
 try{$taskSid=if($account -match '^S-1-'){New-Object Security.Principal.SecurityIdentifier($account)}else{(New-Object Security.Principal.NTAccount($account)).Translate([Security.Principal.SecurityIdentifier])}}catch{return $false}
 return $taskSid.Value -ceq $sid.Value
}
`;
/** Fixed guest-only programs. Inputs arrive through private guestcontrol stdin. */
function windowsSharedAppBootstrapProgram(development:boolean):string { return customerWindowsPrivateFilePrelude+String.raw`
${windowsGuestApplicationOwnerPrelude}
${development?"$aglitBootstrapTimer=[Diagnostics.Stopwatch]::StartNew()":''}
$exe=Join-Path $application 'Aglit AI.exe';$resources=Join-Path $application 'resources'
# The guest is the separate immutable Electron baseline, never the thin host.
$build=Get-Content -LiteralPath (Join-Path $resources 'app.asar.unpacked\dist-electron\desktop-app\build-info.json') -Raw|ConvertFrom-Json
if($r.baseline.kind -cnotin @(${development?"'aglit-development-windows-guest-v1'":"'aglit-customer-windows-native-baseline-v1','aglit-customer-windows-native-archive-v2'"}) -or $r.baseline.launcher -cne 'Aglit AI.exe' -or $r.baseline.fastGitUpdates -isnot [bool] -or $r.baseline.fastGitUpdates -or $build.gitCommit -cne $r.sourceCommit -or $build.version -cne $r.version -or $build.dirty -isnot [bool] -or $build.dirty -or $build.fingerprint -cne $r.baseline.baselineFingerprint -or ($r.baseline.kind -ceq 'aglit-customer-windows-native-baseline-v1' -and ($build.runtimeReleaseKeyId -cne $r.baseline.runtimeReleaseKeyId -or $build.runtimeReleaseFeedUrl -cne $r.baseline.runtimeReleaseFeedUrl))){throw 'Actual separately admitted native baseline required'}
$expected=@($r.files)
if($expected.Count -lt 3 -or $expected.Count -gt 20000){throw 'Shared application manifest unavailable'}
$applicationHash=[Security.Cryptography.SHA256]::Create()
try{foreach($item in $expected){
 if($item.name -match '^([A-Za-z]:|\\|/)' -or $item.name -match '(^|[/\\])\.\.([/\\]|$)' -or $item.sha256 -notmatch '^[a-f0-9]{64}$'){throw 'Application manifest scope changed'}
 $file=Join-Path $application $item.name
 $attributes=[IO.File]::GetAttributes($file)
 if($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)){throw 'Shared application payload changed'}
 $stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{$digest=([BitConverter]::ToString($applicationHash.ComputeHash($stream))).Replace('-','').ToLowerInvariant();if($digest -cne $item.sha256){throw 'Shared application payload changed'}}finally{$stream.Dispose()}
}}finally{$applicationHash.Dispose()}
# The admitted Desktop owns the helper bytes and its versioned migration. Host
# supplies only the existing elevated original-guest provisioning transport.
$promptResources=Join-Path $resources 'windows-system-prompt'
if(Test-Path -LiteralPath $promptResources){
 ${windowsSystemPromptInstallPrelude}
 $promptExpectedExeSha=$null
 foreach($leaf in @('PromptBroker.exe','resource.json')){
  $entry=@($expected|Where-Object{$_.name.Replace('\','/') -ceq ('resources/windows-system-prompt/'+$leaf)})
  if($entry.Count -ne 1 -or (Get-FileHash -LiteralPath (Join-Path $promptResources $leaf) -Algorithm SHA256).Hash.ToLowerInvariant() -cne $entry[0].sha256){throw 'Prompt helper missing from admitted Desktop roster'}
  if($leaf -ceq 'PromptBroker.exe'){$promptExpectedExeSha=[string]$entry[0].sha256}
 }
 $promptManifest=Get-Content -LiteralPath (Join-Path $promptResources 'resource.json') -Raw|ConvertFrom-Json
 if((@($promptManifest.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'kind,sha256,sourceSha256,version' -or $promptManifest.kind -cne 'aglit-windows-system-prompt-resource-v1' -or $promptManifest.version -ne 1 -or $promptManifest.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $promptManifest.sourceSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Admitted Desktop prompt helper required'}
 $promptExe=Join-Path $promptResources 'PromptBroker.exe'
 if($promptManifest.sha256 -cne $promptExpectedExeSha){throw 'Admitted Desktop prompt helper changed'}
 $promptExit=Invoke-AglitPromptRuntimeInstall -Executable $promptExe -Profile $profile -Sha256 $promptExpectedExeSha
 if($promptExit -ne 0){[Console]::Error.WriteLine('AglitGuestSystemPrompt=unavailable:'+ $promptExit)}
}
${development?"[Console]::Error.WriteLine('AglitDevelopmentBootstrapStage=payload:'+ $aglitBootstrapTimer.ElapsedMilliseconds)":''}


# Only this exact new guest gets startup composition; no host policies or Screen Sharing.
$legacyLauncher=Join-Path $parent 'start-local-guest.cmd'
$previousLauncher=Join-Path $parent 'start-local-guest-v2.cmd'
$diagnosticLauncher=Join-Path $parent 'start-local-guest-v3.cmd'
$captureLauncher=Join-Path $parent 'start-local-guest-v4.cmd'
$composedLauncher=Join-Path $parent 'start-local-guest-v5.cmd'
$launcher=Join-Path $parent 'start-local-guest-v6.cmd'
# The separately admitted Desktop baseline may require the explicit supervisor entry.
$legacyLines=@('@echo off','set "AGLIT_LOCAL_GUEST=1"','set "AGLIT_USER_DATA_PATH='+$profile+'"','set "AGLIT_ELECTRON_USER_DATA_PATH='+$profile+'"','set "AGLIT_SDK_IPC_DIR='+$profile+'\ipc"','set "AGLIT_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','set "AGLIT_API_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','start "" "'+$exe+'" --aglit-runtime-supervisor')
$lines=@('@echo off','set "AGLIT_LOCAL_GUEST=1"',('set "AGLIT_USER_DATA_PATH='+$profile+'"'),('set "AGLIT_ELECTRON_USER_DATA_PATH='+$profile+'"'),('set "AGLIT_SDK_IPC_DIR='+$profile+'\ipc"'),('set "AGLIT_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"'),('set "AGLIT_API_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"'),('start "" "'+$exe+'" --aglit-runtime-supervisor'))
$previousLines=$lines
# Match managed Windows startup: invoke Electron directly so its real process
# lifetime and native errors stay attached to the scheduled task's log handles.
$lines=@($previousLines|Select-Object -SkipLast 1)+@('set "ELECTRON_ENABLE_LOGGING=1"','set "ELECTRON_ENABLE_STACK_DUMPING=1"','set "AGLIT_DISABLE_BACKGROUND_THROTTLING=1"',('"'+$exe+'" --aglit-runtime-supervisor --enable-logging'))
$diagnosticLines=$lines
# Hyper-V's basic display has no reliable DXGI duplication surface. Chromium's
# supported DirectXCapturer feature switch selects its built-in GDI capturer.
$lines=@($diagnosticLines|Select-Object -SkipLast 1)+@('"'+$exe+'" --aglit-runtime-supervisor --enable-logging --disable-features=DirectXCapturer')
$captureLines=$lines
# Pass the complete background/capture switch set together. The environment
# escape hatch otherwise replaces Chromium's existing disabled-feature list.
$lines=@($diagnosticLines|Select-Object -SkipLast 1|Where-Object {$_ -cne 'set "AGLIT_DISABLE_BACKGROUND_THROTTLING=1"'})+@('set "AGLIT_DISABLE_BACKGROUND_THROTTLING="','"'+$exe+'" --aglit-runtime-supervisor --enable-logging --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion,DirectXCapturer')
$composedLines=$lines
$lines=@($diagnosticLines|Select-Object -SkipLast 1|Where-Object {$_ -cne 'set "AGLIT_DISABLE_BACKGROUND_THROTTLING=1"'})+@('set "AGLIT_DISABLE_BACKGROUND_THROTTLING="',('"'+$exe+'" --aglit-runtime-supervisor --enable-logging --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion,DirectXCapturer'))
if(Test-Path -LiteralPath $composedLauncher){[AglitPrivateGuestFile]::Verify($composedLauncher,$sid.Value,$false);if(((Get-Content -LiteralPath $composedLauncher)-join '\n') -cne ($composedLines-join '\n')){throw 'Original composed launcher preserved'}}
if(Test-Path -LiteralPath $captureLauncher){[AglitPrivateGuestFile]::Verify($captureLauncher,$sid.Value,$false);if(((Get-Content -LiteralPath $captureLauncher)-join '\n') -cne ($captureLines-join '\n')){throw 'Original capture launcher preserved'}}
if(Test-Path -LiteralPath $diagnosticLauncher){[AglitPrivateGuestFile]::Verify($diagnosticLauncher,$sid.Value,$false);if(((Get-Content -LiteralPath $diagnosticLauncher)-join '\n') -cne ($diagnosticLines-join '\n')){throw 'Original diagnostic launcher preserved'}}
if(Test-Path -LiteralPath $previousLauncher){[AglitPrivateGuestFile]::Verify($previousLauncher,$sid.Value,$false);if(((Get-Content -LiteralPath $previousLauncher)-join '\n') -cne ($previousLines-join '\n')){throw 'Original previous launcher preserved'}}
if(Test-Path -LiteralPath $legacyLauncher){
 $legacy=Get-Item -LiteralPath $legacyLauncher -Force
 if($legacy.PSIsContainer -or ($legacy.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $legacy.Length -gt 16384 -or (([IO.File]::ReadAllLines($legacyLauncher))-join '\n') -cne ($legacyLines-join '\n')){throw 'Original legacy launcher preserved'}
}
if(Test-Path -LiteralPath $launcher){
 $item=Get-Item -LiteralPath $launcher -Force
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.Length -gt 16384 -or (([IO.File]::ReadAllLines($launcher))-join '\n') -ne ($lines-join '\n')){throw 'Existing launcher preserved'}
}else{
 [IO.File]::WriteAllLines($launcher,$lines,[Text.Encoding]::ASCII)
 $a=New-Object Security.AccessControl.FileSecurity;$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))};Set-Acl -LiteralPath $launcher -AclObject $a
}
[AglitPrivateGuestFile]::Verify($launcher,$sid.Value,$false)
$startup=[Environment]::GetFolderPath('Startup')
$link=Join-Path $startup 'Aglit Mini Computer.lnk'
$startupLog=Join-Path $profile 'desktop-startup.log'
$hiddenAction=GetHiddenGuestTaskAction $launcher $startupLog $parent
$startupAction=GetHiddenGuestStartupAction ('Aglit Mini Computer '+$r.owner.installationId)
# Windows launches unknown backup extensions in Startup too. Preserve our owned
# shortcut history in the private application directory, outside Startup.
$shortcutHistory=Join-Path $parent 'startup-shortcut-history'
if(!(Test-Path -LiteralPath $shortcutHistory)){
 New-Item -ItemType Directory -Path $shortcutHistory|Out-Null
 $historySecurity=New-Object Security.AccessControl.DirectorySecurity;$historySecurity.SetOwner($sid);$historySecurity.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$historySecurity.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};Set-Acl -LiteralPath $shortcutHistory -AclObject $historySecurity
}
$historyItem=Get-Item -LiteralPath $shortcutHistory -Force;$historyAcl=Get-Acl -LiteralPath $shortcutHistory
# An interrupted elevated bootstrap can leave its new, empty directory owned
# by Windows' default Administrators owner. Recover only that exact empty leaf.
if($historyItem.PSIsContainer -and !($historyItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $historyAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq 'S-1-5-32-544' -and !@(Get-ChildItem -LiteralPath $shortcutHistory -Force).Count){
 foreach($rule in $historyAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private startup history required'}}
 $historyAcl.SetOwner($sid);Set-Acl -LiteralPath $shortcutHistory -AclObject $historyAcl;$historyAcl=Get-Acl -LiteralPath $shortcutHistory
}
if(!$historyItem.PSIsContainer -or ($historyItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $historyAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original startup history required'}
foreach($rule in $historyAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private startup history required'}}
function PreserveStartupShortcut([string]$source,[string]$name){
 $item=Get-Item -LiteralPath $source -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Get-Acl -LiteralPath $source).GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin @($sid.Value,'S-1-5-32-544') -or [IO.Path]::GetDirectoryName($source) -ine $startup -or $name -cnotmatch '^Aglit Mini Computer\.lnk\.pre-v[2-7]-[a-f0-9-]{36}$'){throw 'Owned startup shortcut required'}
 $destination=Join-Path $shortcutHistory $name
 if(Test-Path -LiteralPath $destination){throw 'Previous startup history preserved'}
 Move-Item -LiteralPath $source -Destination $destination -ErrorAction Stop
}
foreach($backup in @(Get-ChildItem -LiteralPath $startup -File|Where-Object{$_.Name -cmatch '^Aglit Mini Computer\.lnk\.pre-v[2-7]-[a-f0-9-]{36}$'})){PreserveStartupShortcut $backup.FullName $backup.Name}
if(Test-Path -LiteralPath $link){
 $linkItem=Get-Item -LiteralPath $link -Force
 if($linkItem.PSIsContainer -or ($linkItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original startup shortcut preserved'}
 $shell=New-Object -ComObject WScript.Shell;$priorShortcut=$shell.CreateShortcut($link)
 $hiddenShortcut=$priorShortcut.TargetPath -ieq $startupAction.Execute -and $priorShortcut.Arguments -ceq $startupAction.Arguments
 $legacyShortcut=$priorShortcut.TargetPath -ieq (Join-Path $env:SystemRoot 'System32\cmd.exe') -and $priorShortcut.Arguments -cin @(('/d /c "'+$legacyLauncher+'"'),('/d /c "'+$previousLauncher+'"'),('/d /c "'+$diagnosticLauncher+'"'),('/d /c "'+$captureLauncher+'"'),('/d /c "'+$composedLauncher+'"'),('/d /c "'+$launcher+'"'))
 if($priorShortcut.WorkingDirectory -ine $parent -or !($hiddenShortcut -or $legacyShortcut)){throw 'Original startup shortcut preserved'}
 if(!$hiddenShortcut){PreserveStartupShortcut $link ('Aglit Mini Computer.lnk.pre-v7-'+[guid]::NewGuid().ToString())}
}
if(!(Test-Path -LiteralPath $link)){
 $shell=New-Object -ComObject WScript.Shell;$shortcut=$shell.CreateShortcut($link);$shortcut.TargetPath=$startupAction.Execute;$shortcut.Arguments=$startupAction.Arguments;$shortcut.WorkingDirectory=$parent;$shortcut.Save()
}
$shell=New-Object -ComObject WScript.Shell;$shortcut=$shell.CreateShortcut($link);$shortcut.WindowStyle=7;$shortcut.Save()
$startupLog=Join-Path $profile 'desktop-startup.log'
if(!(Test-Path -LiteralPath $startupLog)){
 [IO.File]::WriteAllBytes($startupLog,[byte[]]@());$logAcl=New-Object Security.AccessControl.FileSecurity;$logAcl.SetOwner($sid);$logAcl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$logAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))};Set-Acl -LiteralPath $startupLog -AclObject $logAcl
}
[AglitPrivateGuestFile]::Verify($startupLog,$sid.Value,$false)
$existing=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {$_.ExecutablePath -eq $exe})
 # Ensure the shortcut's task also exists when setup observes an already-running
 # original app. Updating its next action does not stop the current task/process.
 # Guestcontrol runs as an elevated noninteractive service token. The app must
 # start in this account's real logged-in desktop, with its normal user token.
 $taskName='Aglit Mini Computer '+$r.owner.installationId
 $legacyArgument='/d /c "'+$legacyLauncher+'"'
 $legacyDiagnosticArgument='/d /c ""'+$legacyLauncher+'" 1>>"'+$startupLog+'" 2>&1"'
 $previousArgument='/d /c ""'+$previousLauncher+'" 1>>"'+$startupLog+'" 2>&1"'
 $diagnosticArgument='/d /c ""'+$diagnosticLauncher+'" 1>>"'+$startupLog+'" 2>&1"'
 $captureArgument='/d /c ""'+$captureLauncher+'" 1>>"'+$startupLog+'" 2>&1"'
 $composedArgument='/d /c ""'+$composedLauncher+'" 1>>"'+$startupLog+'" 2>&1"'
 $argument='/d /c ""'+$launcher+'" 1>>"'+$startupLog+'" 2>&1"'
 $task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
 if($task){
  $hiddenTask=$task.Actions[0].Execute -ieq $hiddenAction.Execute -and $task.Actions[0].Arguments -ceq $hiddenAction.Arguments
  $legacyTask=$task.Actions[0].Execute -ieq (Join-Path $env:SystemRoot 'System32\cmd.exe') -and $task.Actions[0].Arguments -cin @($argument,$composedArgument,$captureArgument,$diagnosticArgument,$previousArgument,$legacyArgument,$legacyDiagnosticArgument)
  if(!(OwnsGuestInteractiveTask $task) -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or @($task.Actions).Count -ne 1 -or !($hiddenTask -or $legacyTask) -or $task.Actions[0].WorkingDirectory -cne $parent){throw 'Existing desktop task preserved'}
  if(!$hiddenTask){$action=New-ScheduledTaskAction -Execute $hiddenAction.Execute -Argument $hiddenAction.Arguments -WorkingDirectory $parent;Set-ScheduledTask -TaskName $taskName -Action $action|Out-Null}
 }else{
  $action=New-ScheduledTaskAction -Execute $hiddenAction.Execute -Argument $hiddenAction.Arguments -WorkingDirectory $parent
  $principal=New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal|Out-Null
 }
 if($existing.Count -eq 0){Start-ScheduledTask -TaskName $taskName}
${development?"[Console]::Error.WriteLine('AglitDevelopmentBootstrapStage=desktop-start:'+ $aglitBootstrapTimer.ElapsedMilliseconds)":''}
[pscustomobject]@{state='installed';sourceCommit=$r.sourceCommit;version=$r.version;nativeRuntimeHandoff='unverified'}|ConvertTo-Json -Compress
`; }
export const customerWindowsSharedAppBootstrap=windowsSharedAppBootstrapProgram(false);
export const customerWindowsDevelopmentAppBootstrap=()=>windowsSharedAppBootstrapProgram(true);


/** Read-only login observation. Never returns a token or adopts a foreign login. */
export const customerWindowsCodexLoginState=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId -or $sid.Value -ne $r.owner.guestSid){throw 'Original enrolled guest required'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$ownerFile=Join-Path $profile 'native-local-owner.json'
[AglitPrivateGuestFile]::Verify($ownerFile,$sid.Value,$false)
$owner=Get-Content -LiteralPath $ownerFile -Raw|ConvertFrom-Json
foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$name -ne $r.owner.$name){throw 'Original enrolled guest changed'}}
$receiptFile=Join-Path $profile 'provider-account-copies\codex.json'
$loginFile=Join-Path ([Environment]::GetFolderPath('UserProfile')) '.codex\auth.json'
if(!(Test-Path -LiteralPath $receiptFile) -and !(Test-Path -LiteralPath $loginFile)){[Console]::Write('missing');exit 0}
foreach($file in @($receiptFile,$loginFile)){
 [AglitPrivateGuestFile]::Verify($file,$sid.Value,$false)
 if((Get-Item -LiteralPath $file -Force).Length -gt 65536){throw 'Original private Codex login required'}
}
$receipt=Get-Content -LiteralPath $receiptFile -Raw|ConvertFrom-Json
$keys=($receipt.PSObject.Properties.Name|Sort-Object)-join ','
if($keys -ne 'accountId,guestSid,installationId,kind,provider,sha256,vmId' -or $receipt.kind -ne 'customer-windows-provider-copy-v1' -or $receipt.provider -ne 'codex' -or $receipt.installationId -ne $owner.installationId -or $receipt.vmId -ne $owner.vmId -or $receipt.guestSid -ne $sid.Value -or $receipt.accountId -notmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Original Codex copy required'}
$login=Get-Content -LiteralPath $loginFile -Raw|ConvertFrom-Json
if($login.auth_mode -ne 'chatgpt' -or $login.OPENAI_API_KEY -or !$login.tokens.access_token -or !$login.tokens.refresh_token -or !$login.tokens.id_token){throw 'Existing guest Codex login needs attention'}
# Vendor refreshes may change token bytes; never overwrite them with a host login.
[Console]::Write('connected')
`;

export const customerWindowsProviderCopy=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or $hardware -ne $r.owner.guestHardwareId -or $sid.Value -ne $r.owner.guestSid){throw 'Native enrolled VM required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
$profile=Join-Path $parent 'profile';$owner=Get-Content -LiteralPath (Join-Path $profile 'native-local-owner.json') -Raw|ConvertFrom-Json
foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$name -ne $r.owner.$name){throw 'Native enrolled VM changed'}}
if($r.provider -notin @('codex','claude','grok','muse') -or $r.accountId -notmatch '^[a-f0-9-]{36}$'){throw 'Selected native provider required'}
$bytes=[Convert]::FromBase64String($r.credential)
try{
 if($bytes.Length -lt 1 -or $bytes.Length -gt 65536){throw 'Provider account unavailable'}
 $auth=[Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json
 $library=$auth.kind -ceq 'aglit-oauth-library-credential-v1'
 if($library){
  $channel=@{grok='xai';claude='claude';muse='meta'}[$r.provider]
  if(!$channel -or (($auth.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'auth,kind,provider' -or $auth.provider -cne $r.provider -or $auth.auth.type -cne $channel){throw 'Selected OAuth envelope required'}
 }elseif($r.provider -eq 'muse'){throw 'Muse OAuth envelope required'}
 function Private($p,$directory){
  $st=Get-Item -LiteralPath $p -Force;if($st.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Private provider path required'}
  if($directory){$acl=New-Object Security.AccessControl.DirectorySecurity}else{$acl=New-Object Security.AccessControl.FileSecurity}
  $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){
   if($directory){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}else{$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
  }
  Set-Acl -LiteralPath $p -AclObject $acl
 }
 function VerifyPrivate($p,$directory,$maxLength,$allowInherited=$false){
  $st=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
  if($st.PSIsContainer -ne $directory -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or (!$directory -and $st.Length -gt $maxLength) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or (!$allowInherited -and !$acl.AreAccessRulesProtected)){throw 'Existing provider path preserved'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing provider path preserved'}}
  if(!$directory){[AglitPrivateGuestFile]::Verify($p,$sid.Value,[bool]$allowInherited)}
 }
 $guestHome=[Environment]::GetFolderPath('UserProfile');$config=if($library){Join-Path $profile ('oauth-'+$r.provider)}elseif($r.provider -eq 'claude' -and !$library){Join-Path $profile 'claude'}else{Join-Path $guestHome ('.'+$r.provider)}
 if(Test-Path -LiteralPath $config){
  $st=Get-Item -LiteralPath $config -Force;$acl=Get-Acl -LiteralPath $config
  if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'Existing provider profile preserved'}
  VerifyPrivate $config $true 0
 }else{New-Item -ItemType Directory -Path $config|Out-Null;Private $config $true}
 $name=if($r.provider -eq 'claude' -and !$library){'.credentials.json'}else{'auth.json'}
 $file=Join-Path $config $name
 $receipts=Join-Path $profile 'provider-account-copies'
 if(!(Test-Path -LiteralPath $receipts)){New-Item -ItemType Directory -Path $receipts|Out-Null;Private $receipts $true}
 VerifyPrivate $receipts $true 0
 $receiptPath=Join-Path $receipts ($r.provider+'.json')
 $hash=[Security.Cryptography.SHA256]::Create();try{$digest=([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
 if(Test-Path -LiteralPath $file){
  if(!(Test-Path -LiteralPath $receiptPath)){throw 'Existing provider account preserved'}
  VerifyPrivate $file $false 65536 ($r.provider -eq 'claude' -and !$library);VerifyPrivate $receiptPath $false 4096
  $prior=Get-Content -LiteralPath $receiptPath -Raw|ConvertFrom-Json
  if($prior.accountId -ne $r.accountId -or $prior.installationId -ne $owner.installationId -or $prior.vmId -ne $owner.vmId -or $prior.guestSid -ne $sid.Value -or $prior.provider -ne $r.provider){throw 'Existing provider account preserved'}
  $keys=($prior.PSObject.Properties.Name|Sort-Object)-join ','
  if($r.provider -eq 'claude' -and !$library){
   if($prior.kind -eq 'customer-windows-claude-import-v1'){
    if($keys -ne 'accountId,configSlot,guestSid,initialSha256,installationId,kind,provider,vmId' -or $prior.configSlot -ne 'profile-claude' -or $prior.initialSha256 -notmatch '^[a-f0-9]{64}$'){throw 'Original Claude import audit required'}
    # Vendor CLI owns subsequent refreshes; this audit is not a current token hash.
    # Native kernel file/parent custody above is required, never repair/adoption.
   }elseif($prior.kind -eq 'customer-windows-provider-copy-v1' -and $keys -eq 'accountId,guestSid,installationId,kind,provider,sha256,vmId' -and $prior.sha256 -match '^[a-f0-9]{64}$' -and (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prior.sha256){
    $audit=[pscustomobject]@{kind='customer-windows-claude-import-v1';installationId=$owner.installationId;vmId=$owner.vmId;guestSid=$sid.Value;provider='claude';accountId=$r.accountId;configSlot='profile-claude';initialSha256=$prior.sha256}
    [IO.File]::WriteAllText($receiptPath,($audit|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
   }else{throw 'Claude account requires explicit native repair'}
  }elseif($keys -ne 'accountId,guestSid,installationId,kind,provider,sha256,vmId' -or $prior.kind -ne 'customer-windows-provider-copy-v1' -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $prior.sha256){throw 'Existing provider account preserved'}
 }else{
  if(Test-Path -LiteralPath $receiptPath){throw 'Existing provider import audit preserved'}
  New-Item -ItemType File -Path $file|Out-Null;Private $file $false;[IO.File]::WriteAllBytes($file,$bytes)
  VerifyPrivate $file $false 65536
  if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $digest){throw 'Exact initial provider copy required'}
  $receipt=[pscustomobject]@{kind='customer-windows-provider-copy-v1';installationId=$owner.installationId;vmId=$owner.vmId;guestSid=$sid.Value;provider=$r.provider;accountId=$r.accountId;sha256=$digest}
  if($r.provider -eq 'claude' -and !$library){$receipt=[pscustomobject]@{kind='customer-windows-claude-import-v1';installationId=$owner.installationId;vmId=$owner.vmId;guestSid=$sid.Value;provider='claude';accountId=$r.accountId;configSlot='profile-claude';initialSha256=$digest}}
  New-Item -ItemType File -Path $receiptPath|Out-Null;Private $receiptPath $false;[IO.File]::WriteAllText($receiptPath,($receipt|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
 }
 [pscustomobject]@{provider=$r.provider;accountId=$r.accountId;state='copied'}|ConvertTo-Json -Compress
}finally{[Array]::Clear($bytes,0,$bytes.Length)}
`;

/** Resume only this exact guest's reserved source/hash software copy. */
export const customerWindowsApplicationCopyPlan=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId -or $sid.Value -ne $r.owner.guestSid){throw 'Original guest required'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$application=Join-Path (Split-Path -Parent $profile) 'application'
$recordFile=Join-Path $profile 'application-copy.json'
$record=[pscustomobject]@{kind='customer-windows-application-copy-v1';installationId=$r.owner.installationId;vmId=$r.owner.vmId;guestSid=$sid.Value;sourceCommit=$r.sourceCommit;version=$r.version;manifestSha256=$r.manifestSha256}
$json=$record|ConvertTo-Json -Compress
if(Test-Path -LiteralPath $recordFile){
 $st=Get-Item -LiteralPath $recordFile -Force;$acl=Get-Acl -LiteralPath $recordFile
 if(($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $st.Length -gt 4096 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected -or (Get-Content -LiteralPath $recordFile -Raw).Trim() -ne $json){throw 'Existing software copy preserved'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing software copy preserved'}}
}else{
 if(@(Get-ChildItem -LiteralPath $application -Force).Count){throw 'Foreign existing software preserved'}
 New-Item -ItemType File -Path $recordFile|Out-Null;$acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
 Set-Acl -LiteralPath $recordFile -AclObject $acl;[IO.File]::WriteAllText($recordFile,$json,[Text.UTF8Encoding]::new($false))
}
$expected=New-Object 'Collections.Generic.Dictionary[string,string]' ([StringComparer]::OrdinalIgnoreCase)
foreach($item in @($r.files)){
 if($item.name -match '^([A-Za-z]:|\\|/)' -or $item.name -match '(^|[/\\])\.\.([/\\]|$)' -or $item.sha256 -notmatch '^[a-f0-9]{64}$' -or $expected.ContainsKey($item.name)){throw 'Closed software manifest required'}
 $expected.Add($item.name,$item.sha256)
}
$script:resumeArchive=$null;$script:resumeZip=$null
function PreserveIncomplete($file,$name){
 if($r.archiveSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.archiveBytes -lt 65536){return $false}
 if(!$script:resumeZip){
  $archive=Join-Path (Split-Path -Parent $profile) ('native-baseline-'+$r.archiveSha256+'.zip')
  if(!(Test-Path -LiteralPath $archive -PathType Leaf)){return $false}
  $info=Get-Item -LiteralPath $archive -Force;$acl=Get-Acl -LiteralPath $archive
  if(($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $info.Length -ne $r.archiveBytes -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original resume archive required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private resume archive required'}}
  $script:resumeArchive=[IO.File]::Open($archive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  $hash=[Security.Cryptography.SHA256]::Create();try{$digest=([BitConverter]::ToString($hash.ComputeHash($script:resumeArchive))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
  if($digest -cne $r.archiveSha256){throw 'Pinned resume archive required'}
  $script:resumeArchive.Position=0;Add-Type -AssemblyName System.IO.Compression
  $script:resumeZip=[IO.Compression.ZipArchive]::new($script:resumeArchive,[IO.Compression.ZipArchiveMode]::Read,$true)
 }
 $entry=$script:resumeZip.GetEntry($name.Replace('\','/'))
 $windowsEntry=$script:resumeZip.GetEntry($name)
 if($entry -and $windowsEntry -and ![object]::ReferenceEquals($entry,$windowsEntry)){throw 'Unambiguous resume archive required'}
 if(!$entry){$entry=$windowsEntry}
 if(!$entry -or $file.Length -ge $entry.Length){return $false}
 $input=$entry.Open();$hash=[Security.Cryptography.SHA256]::Create()
 try{
  $left=[long]$file.Length;$buffer=New-Object byte[] 65536
  while($left -gt 0){$count=$input.Read($buffer,0,[int][Math]::Min($left,$buffer.Length));if($count -le 0){throw 'Complete resume archive required'};[void]$hash.TransformBlock($buffer,0,$count,$buffer,0);$left-=$count}
  [void]$hash.TransformFinalBlock([byte[]]@(),0,0);$prefix=([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant()
 }finally{$input.Dispose();$hash.Dispose()}
 if((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $prefix){return $false}
 # Preserve the proven partial outside immutable software; the normal extraction
 # path installs and verifies the complete pinned file on this same retry.
 [IO.File]::Move($file.FullName,(Join-Path $profile ('preserved-incomplete-software-'+[guid]::NewGuid().ToString()+'.part')))
 return $true
}
function InspectTree($directory){
 foreach($st in Get-ChildItem -LiteralPath $directory -Force){
  if($st.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Foreign software path preserved'}
  if($st.PSIsContainer){InspectTree $st.FullName}else{
   $name=$st.FullName.Substring($application.Length+1)
   if(!$expected.ContainsKey($name)){throw 'Modified software preserved'}
   if((Get-FileHash -LiteralPath $st.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected[$name] -and !(PreserveIncomplete $st $name)){throw 'Modified software preserved'}
  }
 }
}
try{InspectTree $application}finally{if($script:resumeZip){$script:resumeZip.Dispose()};if($script:resumeArchive){$script:resumeArchive.Dispose()}}
$fresh=@(Get-ChildItem -LiteralPath $application -Force).Count -eq 0
$missing=@()
if(!$fresh){
 foreach($name in $expected.Keys){
  $file=Join-Path $application $name
  if(Test-Path -LiteralPath $file){continue}
  $relative=Split-Path -Parent $name;$current=$application
  if($relative){foreach($part in $relative.Split('\')){if(!$part -or $part -in @('.','..')){throw 'Software directory scope changed'};$current=Join-Path $current $part;if(!(Test-Path -LiteralPath $current)){New-Item -ItemType Directory -Path $current|Out-Null};$st=Get-Item -LiteralPath $current -Force;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Foreign software directory preserved'}}}
  $missing+=$name
 }
}
[pscustomobject]@{fresh=$fresh;missing=$missing}|ConvertTo-Json -Compress -Depth 3
`;
