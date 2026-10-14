import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
/** Fixed guest-only programs. Inputs arrive through private guestcontrol stdin. */
export const customerWindowsSharedAppBootstrap=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or $sid.Value -ne $r.owner.guestSid -or $hardware -ne $r.owner.guestHardwareId){throw 'Native enrolled VM required'}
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
$exe=Join-Path $application 'Aglit AI.exe';$resources=Join-Path $application 'resources'
$entry=Get-Content -LiteralPath (Join-Path $resources 'customer-host-entry.json') -Raw|ConvertFrom-Json
if($entry.kind -ne 'aglit-customer-host-entry' -or $entry.sourceCommit -ne $r.sourceCommit -or $entry.version -ne $r.version -or !$entry.protectedAccountsMounted -or $entry.managedIdentity -ne $false){throw 'Same shared application payload required'}
$expected=@($r.files)
if($expected.Count -lt 3 -or $expected.Count -gt 20000){throw 'Shared application manifest unavailable'}
foreach($item in $expected){
 if($item.name -match '^([A-Za-z]:|\\|/)' -or $item.name -match '(^|[/\\])\.\.([/\\]|$)' -or $item.sha256 -notmatch '^[a-f0-9]{64}$'){throw 'Application manifest scope changed'}
 $file=Join-Path $application $item.name
 $st=Get-Item -LiteralPath $file -Force
 if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.sha256){throw 'Shared application payload changed'}
}
$chrome=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Google\Chrome\Application\chrome.exe'
$chromeInstalled=$false
if(!(Test-Path -LiteralPath $chrome)){
 $installer=Join-Path $parent ('chrome-'+[guid]::NewGuid().ToString()+'.msi')
 try{
  Invoke-WebRequest -UseBasicParsing -Uri 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi' -OutFile $installer -MaximumRedirection 0 -TimeoutSec 240
  $st=Get-Item -LiteralPath $installer;if($st.Length -lt 1MB -or $st.Length -gt 512MB){throw 'Official Chrome download invalid'}
  $sig=Get-AuthenticodeSignature -LiteralPath $installer
  if($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch '(^|,\s*)O=Google LLC(,|$)'){throw 'Verified Google publisher required'}
  $process=Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\msiexec.exe') -ArgumentList @('/i',('"'+$installer+'"'),'/qn','/norestart') -PassThru -Wait
  if($process.ExitCode -notin @(0,3010)){throw 'Guest Chrome installation failed'}
  $chromeInstalled=$true
 }finally{if(Test-Path -LiteralPath $installer){Remove-Item -LiteralPath $installer -Force}}
}
$sig=Get-AuthenticodeSignature -LiteralPath $chrome
if($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch '(^|,\s*)O=Google LLC(,|$)'){throw 'Verified guest Chrome required'}
# Official Store application is a separate prerequisite from the bundled CLI.
# Attest the OS-registered Store package; an app-name claim/file is insufficient.
$vendor=@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue)
if($vendor.Count -ne 1 -or $vendor[0].SignatureKind -ne 'Store'){
 $taskName='Aglit Browser Setup '+$r.owner.installationId
 $storeUri='ms-windows-store://pdp/?ProductId=9PLM9XGG6VKS'
 $task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
 if($task){if($task.Principal.UserId -ne $sid.Value -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or @($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -ne (Join-Path $env:SystemRoot 'explorer.exe') -or $task.Actions[0].Arguments -ne $storeUri){throw 'Existing Store onboarding preserved'}}else{
  $action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'explorer.exe') -Argument $storeUri
  $principal=New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal|Out-Null
 }
 Start-ScheduledTask -TaskName $taskName
  [pscustomobject]@{state='waiting-for-codex-installation';sourceCommit=$entry.sourceCommit;version=$entry.version;nativeRuntimeHandoff='unverified'}|ConvertTo-Json -Compress
  exit 0
}
$vendorPackage=$vendor[0]
if($vendorPackage.Name -ne 'OpenAI.Codex' -or !$vendorPackage.PackageFamilyName -or !$vendorPackage.InstallLocation){throw 'Actual OpenAI Store package required'}
$vendorManifest=Get-AppxPackageManifest -Package $vendorPackage
$vendorApps=@($vendorManifest.Package.Applications.Application)
if(!$vendorApps.Count -or $vendorApps[0].Id -notmatch '^[A-Za-z0-9._-]{1,128}$'){throw 'Actual OpenAI application entry required'}
$vendorTaskName='Aglit Browser App '+$r.owner.installationId
$vendorTarget='shell:AppsFolder\'+$vendorPackage.PackageFamilyName+'!'+$vendorApps[0].Id
$vendorTask=Get-ScheduledTask -TaskName $vendorTaskName -ErrorAction SilentlyContinue
if($vendorTask){if($vendorTask.Principal.UserId -ne $sid.Value -or $vendorTask.Principal.LogonType -ne 'Interactive' -or $vendorTask.Principal.RunLevel -ne 'Limited' -or @($vendorTask.Actions).Count -ne 1 -or $vendorTask.Actions[0].Execute -ne (Join-Path $env:SystemRoot 'explorer.exe') -or $vendorTask.Actions[0].Arguments -ne $vendorTarget){throw 'Existing native app task preserved'}}else{
 $action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'explorer.exe') -Argument $vendorTarget
 $principal=New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType Interactive -RunLevel Limited
 Register-ScheduledTask -TaskName $vendorTaskName -Action $action -Principal $principal|Out-Null
}
Start-ScheduledTask -TaskName $vendorTaskName
# Only this exact new guest gets startup composition; no host policies or Screen Sharing.
$launcher=Join-Path $parent 'start-local-guest.cmd'
$lines=@('@echo off','set "AGLIT_LOCAL_GUEST=1"','set "AGLIT_USER_DATA_PATH='+$profile+'"','set "AGLIT_ELECTRON_USER_DATA_PATH='+$profile+'"','set "AGLIT_SDK_IPC_DIR='+$profile+'\ipc"','set "AGLIT_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','set "AGLIT_API_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','start "" "'+$exe+'"')
if(Test-Path -LiteralPath $launcher){
 $item=Get-Item -LiteralPath $launcher -Force
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.Length -gt 16384 -or (([IO.File]::ReadAllLines($launcher))-join '\n') -ne ($lines-join '\n')){throw 'Existing launcher preserved'}
}else{[IO.File]::WriteAllLines($launcher,$lines,[Text.Encoding]::ASCII)}
$startup=[Environment]::GetFolderPath('Startup')
$link=Join-Path $startup 'Aglit Mini Computer.lnk'
if(!(Test-Path -LiteralPath $link)){
 $shell=New-Object -ComObject WScript.Shell;$shortcut=$shell.CreateShortcut($link);$shortcut.TargetPath=Join-Path $env:SystemRoot 'System32\cmd.exe';$shortcut.Arguments='/d /c "'+$launcher+'"';$shortcut.WorkingDirectory=$parent;$shortcut.Save()
}
$existing=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {$_.ExecutablePath -eq $exe})
if($existing.Count -eq 0){
 # Guestcontrol runs as an elevated noninteractive service token. The app must
 # start in this account's real logged-in desktop, with its normal user token.
 $taskName='Aglit Mini Computer '+$r.owner.installationId
 $argument='/d /c "'+$launcher+'"'
 $task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
 if($task){
  if($task.Principal.UserId -ne $sid.Value -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or @($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -ne (Join-Path $env:SystemRoot 'System32\cmd.exe') -or $task.Actions[0].Arguments -ne $argument){throw 'Existing desktop task preserved'}
 }else{
  $action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\cmd.exe') -Argument $argument -WorkingDirectory $parent
  $principal=New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal|Out-Null
 }
 Start-ScheduledTask -TaskName $taskName
}
[pscustomobject]@{state='installed';sourceCommit=$entry.sourceCommit;version=$entry.version;chromeVersion=(Get-Item -LiteralPath $chrome).VersionInfo.ProductVersion;chromeInstalledByBootstrap=$chromeInstalled;vendorAppVersion=$vendorPackage.Version.ToString();vendorAppSignatureKind='Store';nativeRuntimeHandoff='unverified'}|ConvertTo-Json -Compress
`;

export const customerWindowsProviderCopy=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or $hardware -ne $r.owner.guestHardwareId -or $sid.Value -ne $r.owner.guestSid){throw 'Native enrolled VM required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
$profile=Join-Path $parent 'profile';$owner=Get-Content -LiteralPath (Join-Path $profile 'native-local-owner.json') -Raw|ConvertFrom-Json
foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$name -ne $r.owner.$name){throw 'Native enrolled VM changed'}}
if($r.provider -notin @('codex','claude','grok','gemini') -or $r.accountId -notmatch '^[a-f0-9-]{36}$'){throw 'Selected native provider required'}
$bytes=[Convert]::FromBase64String($r.credential)
try{
 if($bytes.Length -lt 1 -or $bytes.Length -gt 65536){throw 'Provider account unavailable'}
 [Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json|Out-Null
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
 $home=[Environment]::GetFolderPath('UserProfile');$config=if($r.provider -eq 'claude'){Join-Path $profile 'claude'}else{Join-Path $home ('.'+$r.provider)}
 if(Test-Path -LiteralPath $config){
  $st=Get-Item -LiteralPath $config -Force;$acl=Get-Acl -LiteralPath $config
  if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'Existing provider profile preserved'}
  VerifyPrivate $config $true 0
 }else{New-Item -ItemType Directory -Path $config|Out-Null;Private $config $true}
 $name=if($r.provider -eq 'claude'){'.credentials.json'}elseif($r.provider -eq 'gemini'){'oauth_creds.json'}else{'auth.json'}
 $file=Join-Path $config $name
 $receipts=Join-Path $profile 'provider-account-copies'
 if(!(Test-Path -LiteralPath $receipts)){New-Item -ItemType Directory -Path $receipts|Out-Null;Private $receipts $true}
 VerifyPrivate $receipts $true 0
 $receiptPath=Join-Path $receipts ($r.provider+'.json')
 $hash=[Security.Cryptography.SHA256]::Create();try{$digest=([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
 if(Test-Path -LiteralPath $file){
  if(!(Test-Path -LiteralPath $receiptPath)){throw 'Existing provider account preserved'}
  VerifyPrivate $file $false 65536 ($r.provider -eq 'claude');VerifyPrivate $receiptPath $false 4096
  $prior=Get-Content -LiteralPath $receiptPath -Raw|ConvertFrom-Json
  if($prior.accountId -ne $r.accountId -or $prior.installationId -ne $owner.installationId -or $prior.vmId -ne $owner.vmId -or $prior.guestSid -ne $sid.Value -or $prior.provider -ne $r.provider){throw 'Existing provider account preserved'}
  $keys=($prior.PSObject.Properties.Name|Sort-Object)-join ','
  if($r.provider -eq 'claude'){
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
  if($r.provider -eq 'claude'){$receipt=[pscustomobject]@{kind='customer-windows-claude-import-v1';installationId=$owner.installationId;vmId=$owner.vmId;guestSid=$sid.Value;provider='claude';accountId=$r.accountId;configSlot='profile-claude';initialSha256=$digest}}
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
if((Get-CimInstance Win32_ComputerSystem).Model -ne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ne $r.owner.guestHardwareId -or $sid.Value -ne $r.owner.guestSid){throw 'Original guest required'}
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
function InspectTree($directory){
 foreach($st in Get-ChildItem -LiteralPath $directory -Force){
  if($st.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Foreign software path preserved'}
  if($st.PSIsContainer){InspectTree $st.FullName}else{
   $name=$st.FullName.Substring($application.Length+1)
   if(!$expected.ContainsKey($name) -or (Get-FileHash -LiteralPath $st.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected[$name]){throw 'Modified software preserved'}
  }
 }
}
InspectTree $application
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
