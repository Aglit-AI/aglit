/** Fixed private guest programs. No executable, profile or command is accepted
 * from a renderer or a public restore selector. */
const admission=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$e=$r.binding
if((@($e.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'currentSha256,deviceId,devicePublicKey,enrollmentRevision,guestHardwareId,guestSid,hostBinding,imageSha256,installationId,kind,originalHostDns,originalVmId,originalVmName,provisioningSha256,publicKeyFingerprint,registrySha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,vmId,vmName' -or $e.kind -cne 'aglit-managed-windows-vbox-enrollment-v1'){throw 'Closed native managed binding required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if((Get-CimInstance Win32_ComputerSystem).Model -cne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $e.guestHardwareId -or $sid.Value -cne $e.guestSid){throw 'Current native managed VBox required'}
function PrivateItem([string]$p,[bool]$directory){
 $s=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p
 if($s.PSIsContainer -ne $directory -or ($s.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or !$a.AreAccessRulesProtected){throw 'Private current guest resource required'}
 foreach($ace in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -ne 'Allow' -or $ace.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private current guest resource required'}}
 for($at=Split-Path -Parent $p;$at;$at=Split-Path -Parent $at){$parent=Get-Item -LiteralPath $at -Force;if(!$parent.PSIsContainer -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical guest ancestry required'}}
 return $s
}
function Directory([string]$p){
 if(!(Test-Path -LiteralPath $p)){
  $a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
  [void]([IO.DirectoryInfo]::new($p).Create($a))
 }
 [void](PrivateItem $p $true)
}
$nativeParent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$nativeProfile=Join-Path $nativeParent 'profile'
[void](PrivateItem $nativeParent $true);[void](PrivateItem $nativeProfile $true)
$ownerPath=Join-Path $nativeProfile 'native-local-owner.json';$ownerItem=PrivateItem $ownerPath $false
if($ownerItem.Length -lt 1 -or $ownerItem.Length -gt 4096){throw 'Bounded native owner required'}
$owner=Get-Content -LiteralPath $ownerPath -Raw|ConvertFrom-Json
if((@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId' -or $owner.kind -cne 'customer-windows-local-guest-owner-v1' -or $owner.vmId -cne $e.vmName){throw 'Current native owner required'}
foreach($name in @('installationId','hostBinding','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$name -cne $e.$name){throw 'Current native owner changed'}}
if($e.restoreOperationId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Original restore operation required'}
$stageParent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Managed Restore';Directory $stageParent
$stage=Join-Path $stageParent $e.restoreOperationId;Directory $stage
`;

export const prepareManagedWindowsVBoxPayload=admission+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'archive,binding,signer' -or $r.archive.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.archive.bytes -lt 1 -or $r.archive.bytes -gt 1TB -or $r.signer.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.signer.bytes -lt 1 -or $r.signer.bytes -gt 4MB){throw 'Closed managed payload staging required'}
$result=@{}
foreach($row in @(@{name='payload.zip';pin=$r.archive},@{name='aglit-codex-signed-proxy.js';pin=$r.signer})){
 $file=Join-Path $stage $row.name
 if(Test-Path -LiteralPath $file){$s=PrivateItem $file $false;if($s.Length -ne $row.pin.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $row.pin.sha256){throw 'Existing guest payload preserved'};$result[$row.name]='present'}else{$result[$row.name]='missing'}
}
[pscustomobject]@{directory=$stage;payload=$result['payload.zip'];signer=$result['aglit-codex-signed-proxy.js']}|ConvertTo-Json -Compress
`;

const restored=admission+String.raw`
$profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI';[void](PrivateItem $profile $true)
if(Test-Path -LiteralPath (Join-Path $profile '.aglit-employee-restore-pending.json')){throw 'Original employee restore remains pending'}
$completed=Join-Path $stage 'completed.json';$completedItem=PrivateItem $completed $false
if($completedItem.Length -lt 1 -or $completedItem.Length -gt 16384){throw 'Actual restore completion required'}
$proof=Get-Content -LiteralPath $completed -Raw|ConvertFrom-Json
if((@($proof.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'archiveSha256,bytes,completed,deviceId,files,identityFingerprint,inventorySha256,kind,operationId,rootAgentObserved,version,vmId' -or $proof.kind -cne 'aglit-managed-windows-employee-restore-result-v1' -or $proof.version -ne 1 -or $proof.completed -cne $true -or $proof.rootAgentObserved -cne $true -or $proof.operationId -cne $e.restoreOperationId -or $proof.deviceId -cne $e.deviceId -or $proof.vmId -cne $e.vmId -or $proof.identityFingerprint -cne $e.publicKeyFingerprint){throw 'Actual original employee restore completion required'}
`;
export const assertManagedWindowsVBoxRestored=restored+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'binding'){throw 'Closed original restore assertion required'}
[Console]::Write('restored')
`;

export const bootstrapManagedWindowsVBoxApplication=restored+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'baseline,binding,signer' -or $r.signer.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.signer.bytes -lt 1 -or $r.signer.bytes -gt 4MB){throw 'Closed managed bootstrap required'}
$key=Join-Path $profile 'app-rsa-key.pem';[void](PrivateItem $key $false)
$application=Join-Path $nativeParent 'application';[void](PrivateItem $application $true)
$baseline=$r.baseline
if($baseline.launcher -cne 'Aglit AI.exe' -or $baseline.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $baseline.baselineFingerprint -cnotmatch '^[a-f0-9]{64}$'){throw 'Actual admitted native baseline required'}
foreach($row in $baseline.files){
 $file=Join-Path $application ($row.path.Replace('/','\'));$s=PrivateItem $file $false
 if($s.Length -ne $row.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $row.sha256){throw 'Admitted baseline bytes changed'}
}
$exe=Join-Path $application 'Aglit AI.exe';$node=Join-Path $application 'resources\app.asar.unpacked\dist-electron\runtime\node.exe'
$signer=Join-Path $stage 'aglit-codex-signed-proxy.js';$s=PrivateItem $signer $false
if($s.Length -ne $r.signer.bytes -or (Get-FileHash -LiteralPath $signer -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.signer.sha256){throw 'Reviewed managed signer required'}
function WriteExact([string]$file,[string]$text){
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes($text)
 if(Test-Path -LiteralPath $file){$s=PrivateItem $file $false;if($s.Length -ne $bytes.Length -or [IO.File]::ReadAllText($file) -cne $text){throw 'Existing managed launcher preserved'};return}
 $a=[Security.AccessControl.FileSecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
 $stream=[IO.FileStream]::new($file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$a)
 try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
$signerLauncher=Join-Path $stage 'start-managed-signer.cmd'
$common=@('@echo off','set "AGLIT_LOCAL_GUEST="','set "AGLIT_USER_DATA_PATH='+$profile+'"','set "AGLIT_ELECTRON_USER_DATA_PATH='+$profile+'"','set "AGLIT_MANAGED_DEVICE=1"','set "AGLIT_REMOTE_ACCESS_DEVICE_ID='+$e.deviceId+'"','set "AGLIT_MANAGED_DEVICE_ID='+$e.deviceId+'"','set "AGLIT_MANAGED_DEVICE_PRIVATE_KEY_PATH='+$key+'"','set "AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE=managed-device"','set "AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID='+$e.deviceId+'"','set "AGLIT_CODEX_SIGNED_PROXY_ENV_FILE="','set "AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY="','set "MODEL_WORKER_BASE_URL=https://console.aglit.ai"','set "AGLIT_LOCAL_MODEL_PROXY_BASE_URL=http://127.0.0.1:49281"','set "AGLIT_CODEX_SIGNED_PROXY_BIN='+$signer+'"','set "AGLIT_PROXY_DUMMY_TOKEN=local-signed-proxy"')
WriteExact $signerLauncher (($common+@('"'+$node+'" "'+$signer+'"')) -join [Environment]::NewLine)
$launcher=Join-Path $stage 'start-managed-employee.cmd'
WriteExact $launcher (($common+@('set "NODE_ENV=production"','set "AGLIT_RUNTIME_MODE=production"','set "AGLIT_IS_PACKAGED=1"','set "AGLIT_SDK_IPC_DIR='+$profile+'\ipc"','set "AGLIT_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','set "AGLIT_API_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"','"'+$exe+'" --aglit-runtime-supervisor')) -join [Environment]::NewLine)
function Task([string]$name,[string]$script){
 $cmd=Join-Path $env:SystemRoot 'System32\cmd.exe';$argument='/d /c "'+$script+'"';$task=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
 if($task){if($task.Principal.UserId -cne $sid.Value -or $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or @($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -cne $cmd -or $task.Actions[0].Arguments -cne $argument){throw 'Existing managed startup task preserved'}}else{
  $action=New-ScheduledTaskAction -Execute $cmd -Argument $argument -WorkingDirectory $stage;$principal=New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType Interactive -RunLevel Limited
  $trigger=New-ScheduledTaskTrigger -AtLogOn -User $sid.Value;$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Trigger $trigger -Settings $settings|Out-Null
 }
 return $name
}
$signerTask=Task ('Aglit Managed Signer '+$e.installationId) $signerLauncher
$listener=@(Get-NetTCPConnection -LocalPort 49281 -State Listen -ErrorAction SilentlyContinue)
if($listener.Count -eq 0){Start-ScheduledTask -TaskName $signerTask}else{if($listener.Count -ne 1){throw 'Conflicting model signer preserved'}}
$deadline=[DateTime]::UtcNow.AddSeconds(45);$healthy=$false
do{try{$health=Invoke-RestMethod -Uri 'http://127.0.0.1:49281/health' -TimeoutSec 3;if($health.authenticatedPreflightVersion -eq 1 -and $health.authMode -ceq 'managed-device' -and $health.deviceId -ceq $e.deviceId -and $health.loadedSourceSha256 -ceq $r.signer.sha256){$probe=Invoke-WebRequest -UseBasicParsing -Method POST -Uri 'http://127.0.0.1:49281/backend-api/codex/preflight' -ContentType 'application/json' -Body '{}' -TimeoutSec 15;$healthy=$probe.StatusCode -eq 204 -and $probe.Headers['x-aglit-model-gateway-preflight'] -ceq 'ready'}}catch{};if(!$healthy){Start-Sleep -Milliseconds 500}}while(!$healthy -and [DateTime]::UtcNow -lt $deadline)
if(!$healthy){throw 'Original managed identity gateway authorization unavailable'}
$listener=@(Get-NetTCPConnection -LocalPort 49281 -State Listen -ErrorAction Stop)
if($listener.Count -ne 1){throw 'Conflicting model signer preserved'}
$process=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$listener[0].OwningProcess);$processOwner=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
if($process.ExecutablePath -ine $node -or $process.CommandLine -cne ('"'+$node+'" "'+$signer+'"') -or $processOwner.ReturnValue -ne 0 -or $processOwner.Sid -cne $sid.Value){throw 'Original native managed signer process required'}
$appTask=Task ('Aglit Managed Employee '+$e.installationId) $launcher
$existing=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {$_.ExecutablePath -ieq $exe})
$started=$false
if($existing.Count -eq 0){Start-ScheduledTask -TaskName $appTask;$started=$true}else{
 $supervisors=@($existing|Where-Object {$_.CommandLine -match '(?:^|\s)--aglit-runtime-supervisor(?:\s|$)'})
 if($supervisors.Count -ne 1){throw 'Existing guest application preserved'}
 $principal=Invoke-CimMethod -InputObject $supervisors[0] -MethodName GetOwnerSid;if($principal.ReturnValue -ne 0 -or $principal.Sid -cne $sid.Value){throw 'Existing guest application owner changed'}
}
[pscustomobject]@{kind='aglit-managed-windows-vbox-bootstrap-v1';deviceId=$e.deviceId;vmId=$e.vmId;sourceCommit=$baseline.sourceCommit;baselineFingerprint=$baseline.baselineFingerprint;started=$started;gatewayPreflight=$true}|ConvertTo-Json -Compress
`;
