import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
/** Read-only, original guest diagnostics. Never return credentials or their hashes. */
export const customerWindowsModelDiagnostics=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original model guest required'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$ownerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($ownerFile,$sid,$false)
$owner=Get-Content -LiteralPath $ownerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$key -cne $r.owner.$key){throw 'Original model enrollment changed'}}
$selectionFile=Join-Path $profile 'windows-model-selection.json';[AglitPrivateGuestFile]::Verify($selectionFile,$sid,$true)
$selection=Get-Content -LiteralPath $selectionFile -Raw|ConvertFrom-Json
$result=@{provider=$selection.provider;model=$selection.model;credentialMatchesReceipt=$null;brokerStatus=$null;modelStatus=$null;models=@()}
$result.ownerPathPermissions=@($parent=(Split-Path $profile -Parent);$parent,$profile,$ownerFile|ForEach-Object{$acl=Get-Acl -LiteralPath $_;@{leaf=Split-Path $_ -Leaf;ownerMatches=($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid);protected=$acl.AreAccessRulesProtected;foreignReadOnly=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.IdentityReference.Value -notin @($sid,'S-1-5-18')}|ForEach-Object{@{type=$_.AccessControlType.ToString();rights=[int64]$_.FileSystemRights}})}})
$result.archives=@(Get-ChildItem -LiteralPath (Split-Path $profile -Parent) -File -Filter 'native-baseline-*.zip'|Where-Object{$_.Name -cmatch '^native-baseline-[a-f0-9]{64}\.zip$' -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint)}|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First 4|ForEach-Object{@{bytes=$_.Length;modified=$_.LastWriteTimeUtc.ToString('o')}})
if($selection.provider -ceq 'codex'){
 $receiptFile=Join-Path $profile 'provider-account-copies\codex.json';[AglitPrivateGuestFile]::Verify($receiptFile,$sid,$true)
 $receipt=Get-Content -LiteralPath $receiptFile -Raw|ConvertFrom-Json
 $credential=Join-Path ([Environment]::GetFolderPath('UserProfile')) '.codex\auth.json';[AglitPrivateGuestFile]::Verify($credential,$sid,$true)
 $result.credentialMatchesReceipt=($receipt.sha256 -ceq (Get-FileHash -LiteralPath $credential -Algorithm SHA256).Hash.ToLowerInvariant())
 $result.importBinding=@{accountMatches=($receipt.accountId -ceq $selection.accountId);browserAccountMatches=($receipt.accountId -ceq $selection.browserAccountId);installationMatches=($receipt.installationId -ceq $owner.installationId);vmMatches=($receipt.vmId -ceq $owner.vmId);sidMatches=($receipt.guestSid -ceq $sid);kindMatches=($receipt.kind -ceq 'customer-windows-provider-copy-v1');providerMatches=($receipt.provider -ceq 'codex')}
 $credentialInfo=Get-Item -LiteralPath $credential -Force;if($credentialInfo.Length -lt 1 -or $credentialInfo.Length -gt 65536){throw 'Bounded credential shape observation required'}
 $credentialValue=Get-Content -LiteralPath $credential -Raw|ConvertFrom-Json
 $result.credentialShape=@{modeAbsent=($null -eq $credentialValue.auth_mode);chatgptMode=($credentialValue.auth_mode -ceq 'chatgpt');apiKeyAbsent=(!$credentialValue.OPENAI_API_KEY);accessToken=($credentialValue.tokens.access_token -is [string] -and $credentialValue.tokens.access_token.Length -gt 0 -and $credentialValue.tokens.access_token.Length -le 32768);refreshToken=($credentialValue.tokens.refresh_token -is [string] -and $credentialValue.tokens.refresh_token.Length -gt 0 -and $credentialValue.tokens.refresh_token.Length -le 32768);idToken=($credentialValue.tokens.id_token -is [string] -and $credentialValue.tokens.id_token.Length -gt 0 -and $credentialValue.tokens.id_token.Length -le 32768)}
 $result.credentialPermissions=@('.codex','.codex\auth.json'|ForEach-Object{$file=Join-Path ([Environment]::GetFolderPath('UserProfile')) $_;$acl=Get-Acl -LiteralPath $file;@{file=$_;ownerMatches=($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid);protected=$acl.AreAccessRulesProtected;narrow=(!@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.AccessControlType -ne 'Allow' -or $_.IdentityReference.Value -notin @($sid,'S-1-5-18')}).Count)}})
 $result.codexDirectoryRules=@((Get-Acl -LiteralPath (Split-Path $credential -Parent)).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|ForEach-Object{@{type=$_.AccessControlType.ToString();sid=$_.IdentityReference.Value;rights=[int64]$_.FileSystemRights;inherited=$_.IsInherited;inheritance=$_.InheritanceFlags.ToString();propagation=$_.PropagationFlags.ToString()}})
 $credentialValue=$null

 $signer=Join-Path $profile 'windows-model-signer\inference-rsa.dpapi'
 $result.signer=@{present=(Test-Path -LiteralPath $signer -PathType Leaf);userDecrypts=$false;electronPrefix=$false}
 if($result.signer.present){
  [AglitPrivateGuestFile]::Verify($signer,$sid,$true);$signerInfo=Get-Item -LiteralPath $signer -Force;if($signerInfo.Length -lt 1 -or $signerInfo.Length -gt 32768){throw 'Bounded native signer observation required'}
  Add-Type -AssemblyName System.Security
  $sealed=[IO.File]::ReadAllBytes($signer);$clear=$null
  try{
   $result.signer.electronPrefix=($sealed.Length -gt 3 -and [Text.Encoding]::ASCII.GetString($sealed,0,3) -ceq 'v10')
   $protected=if($result.signer.electronPrefix){[byte[]]$sealed[3..($sealed.Length-1)]}else{$sealed}
   try{$clear=[Security.Cryptography.ProtectedData]::Unprotect($protected,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);$result.signer.userDecrypts=($clear.Length -gt 0)}catch{$result.signer.userDecrypts=$false}
  }finally{if($clear){[Array]::Clear($clear,0,$clear.Length)};if($protected){[Array]::Clear($protected,0,$protected.Length)};[Array]::Clear($sealed,0,$sealed.Length)}
 }

}
$brokerFile=Join-Path $profile 'customer-model-transport.json';[AglitPrivateGuestFile]::Verify($brokerFile,$sid,$true)
$broker=Get-Content -LiteralPath $brokerFile -Raw|ConvertFrom-Json
if($broker.baseUrl -cne 'http://127.0.0.1:49281' -or $broker.token -cnotmatch '^[a-f0-9]{64}$'){throw 'Original model broker required'}
foreach($route in @('/health','/v1/models')){
 $request=[Net.HttpWebRequest]::Create($broker.baseUrl+$route);$request.Timeout=15000;$request.Headers['Authorization']='Bearer '+$broker.token
 $response=$null
 try{$response=$request.GetResponse()}catch [Net.WebException]{$response=$_.Exception.Response}
 if($response){try{
  if($route -ceq '/health'){$result.brokerStatus=[int]$response.StatusCode}else{
   $result.modelStatus=[int]$response.StatusCode
   if([int]$response.StatusCode -eq 200){$body=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;$result.models=@($body.data|Select-Object -First 8|ForEach-Object{$_.id})}
  }
 }finally{$response.Dispose()}}
}
$sdkFile=Join-Path $profile 'ipc\sdk-ipc.json';[AglitPrivateGuestFile]::Verify($sdkFile,$sid,$true)
$sdk=Get-Content -LiteralPath $sdkFile -Raw|ConvertFrom-Json
$result.sdkPermissions=@('ipc','ipc\sdk-ipc.json'|ForEach-Object{$file=Join-Path $profile $_;$acl=Get-Acl -LiteralPath $file;@{leaf=$_;ownerMatches=($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid);protected=$acl.AreAccessRulesProtected;narrow=(!@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.AccessControlType -ne 'Allow' -or $_.IdentityReference.Value -notin @($sid,'S-1-5-18')}).Count)}})
if($sdk.token -isnot [string] -or !$sdk.token -or $sdk.token.Length -gt 16384 -or $sdk.token -match '[\r\n]'){throw 'Original private diagnostic SDK required'}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/chats');$request.Timeout=10000;$request.Headers['x-aglit-sdk-authorization']=$sdk.token
try{$response=$request.GetResponse()}catch [Net.WebException]{$result.nativeApiUnavailable=$true;$result|ConvertTo-Json -Compress -Depth 5;exit}
try{$chats=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json}finally{$response.Dispose()}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/__aglit/deploy/status');$request.Timeout=10000;$request.Headers['x-aglit-sdk-authorization']=$sdk.token
$response=$request.GetResponse();try{$state=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;$result.runtime=@{selected=$state.supervisor.activeGenerationId;generations=@($state.supervisor.generations.PSObject.Properties.Value|Select-Object -Last 8|ForEach-Object{@{id=$_.id;pid=$_.pid;state=$_.status}})}}finally{$response.Dispose()}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/agents/'+$r.employeeId);$request.Timeout=10000;$request.Headers['x-aglit-sdk-authorization']=$sdk.token
$response=$request.GetResponse();try{$agentResult=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;$agent=$agentResult.agent;$result.agent=@{provider=$agent.providerSettings.chatProvider;model=$agent.providerSettings.chatModel;remoteMcpEnabled=$agent.remoteMcpEnabled;remotePublicChatEnabled=$agent.remotePublicChatEnabled}}finally{$response.Dispose()}
$active=@($chats.summaries|Where-Object{$_.employeeId -ceq $r.employeeId -and $_.status -ceq 'active'}|Select-Object -First 1)
$result.chatResponseKeys=@($chats.PSObject.Properties.Name);$result.summaryCount=@($chats.summaries).Count;$result.activeCount=$active.Count
$processes=@(Get-CimInstance Win32_Process);$result.missingProcessCreationTimes=@($processes|Where-Object{$null -eq $_.CreationDate}).Count
try{$null=@($processes|ForEach-Object{$_.CreationDate.ToUniversalTime().ToFileTimeUtc().ToString()});$result.processTimestampConversion=$true}catch{$result.processTimestampConversion=$false}
if($active.Count -eq 1 -and $active[0].id -cmatch '^[a-f0-9-]{36}$'){
 $registry=Join-Path $profile 'runtime\active-provider-invocations';$result.invocations=@()
 if(Test-Path -LiteralPath $registry -PathType Container){
  if((Get-Item -LiteralPath $registry).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original invocation directory required'}
  foreach($file in @(Get-ChildItem -LiteralPath $registry -Filter '*.json' -File|Select-Object -First 128)){
   [AglitPrivateGuestFile]::Verify($file.FullName,$sid,$true);$record=Get-Content -LiteralPath $file.FullName -Raw|ConvertFrom-Json
   if($record.sessionId -ceq $active[0].id -and $record.employeeId -ceq $r.employeeId){
    $ancestors=@();$current=$processes|Where-Object{$_.ProcessId -eq $record.pid}|Select-Object -First 1
    for($depth=0;$current -and $depth -lt 16;$depth++){$ancestors+=[int]$current.ProcessId;$parent=$current.ParentProcessId;$current=$processes|Where-Object{$_.ProcessId -eq $parent}|Select-Object -First 1}
    $result.invocations+=@{pid=$record.pid;ownerProcessPid=$record.ownerProcessPid;hasStartTime=($record.startTime -is [ValueType]);hasStreamId=($record.streamId -cmatch '^[A-Za-z0-9._-]{1,128}$');ancestors=$ancestors}
   }
  }
 }
 $request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/customer-guest/session-authority');$request.Timeout=10000;$request.Method='POST';$request.ContentType='application/json';$request.Headers['x-aglit-sdk-authorization']=$sdk.token
 $bytes=[Text.Encoding]::UTF8.GetBytes((@{sessionId=$active[0].id}|ConvertTo-Json -Compress));$request.ContentLength=$bytes.Length;$stream=$request.GetRequestStream();try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
 $response=$null;try{$response=$request.GetResponse()}catch [Net.WebException]{$response=$_.Exception.Response}
 if($response){try{$result.sessionAuthorityStatus=[int]$response.StatusCode;$body=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;if($body.error -cmatch '^[a-z_]{1,100}$'){$result.sessionAuthorityError=$body.error}}finally{$response.Dispose()}}
 $request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/customer-guest/session-job-state');$request.Timeout=10000;$request.Method='POST';$request.ContentType='application/json';$request.Headers['x-aglit-sdk-authorization']=$sdk.token
 $request.ContentLength=$bytes.Length;$stream=$request.GetRequestStream();try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
 $response=$null;try{$response=$request.GetResponse()}catch [Net.WebException]{$response=$_.Exception.Response}
 if($response){try{$result.sessionJobStatus=[int]$response.StatusCode;if([int]$response.StatusCode -eq 200){$scope=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;$result.sessionJob=@{keys=@($scope.PSObject.Properties.Name);state=$scope.state;kind=$scope.kind;sessionMatches=($scope.sessionId -ceq $active[0].id);installationMatches=($scope.local_installation_id -ceq $r.owner.installationId)}}}finally{$response.Dispose()}}
}
$result.requestFailures=@();$logs=@((Join-Path $profile 'desktop-startup.log'),(Join-Path $profile 'logs\main.log'))
$runtimeNode=Join-Path (Split-Path $profile -Parent) 'application\resources\app.asar.unpacked\dist-electron\runtime\node.exe'
if(Test-Path -LiteralPath $runtimeNode -PathType Leaf){
 try{
 $result.canaryAdmission='node-file'
 [AglitPrivateGuestFile]::Verify($runtimeNode,$sid,$true)
 $result.canaryAdmission='node-hash'
 if($r.nodeSha256 -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $runtimeNode -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.nodeSha256){throw 'Pinned native diagnostic runtime required'}
 $result.canaryAdmission='source'
 if($r.canaryProbe -is [string] -and $r.canaryProbe.Length -gt 0 -and $r.canaryProbe.Length -le 131072){
  $result.canaryAdmission='native-start'
  $canaryInfo=[Diagnostics.ProcessStartInfo]::new();$canaryInfo.FileName=$runtimeNode;$canaryInfo.Arguments='-';$canaryInfo.UseShellExecute=$false;$canaryInfo.CreateNoWindow=$true;$canaryInfo.RedirectStandardInput=$true;$canaryInfo.RedirectStandardOutput=$true;$canaryInfo.RedirectStandardError=$true;$canaryInfo.EnvironmentVariables['AGLIT_LOCAL_GUEST']='1'
  if($r.inspectObserver -eq $true){$canaryInfo.EnvironmentVariables['AGLIT_DIAGNOSTIC_INSPECTOR']='1'}
  $canary=[Diagnostics.Process]::Start($canaryInfo)
  try{
   $canaryOut=$canary.StandardOutput.ReadToEndAsync();$canaryErr=$canary.StandardError.ReadToEndAsync();$canary.StandardInput.Write($r.canaryProbe);$canary.StandardInput.Close()
   if(!$canary.WaitForExit(65000)){$canary.Kill();throw 'Bounded native canary diagnostic timed out'}
   $text=$canaryOut.GetAwaiter().GetResult();$null=$canaryErr.GetAwaiter().GetResult()
   $result.canaryOutput=@{exitCode=$canary.ExitCode;stdoutBytes=$text.Length};if($canary.ExitCode -eq 0 -and $text.Length -le 4096){$result.canary=$text|ConvertFrom-Json}
  }finally{$canary.Dispose()}
  if($r.inspectObserver -ne $true){
  # Match the real Desktop task's limited interactive token. PowerShell Direct
  # is elevated, so its view of system process creation times is different.
  $diagnosticRoot=Join-Path $profile ('native-diagnostic-'+[guid]::NewGuid().ToString());[void][IO.Directory]::CreateDirectory($diagnosticRoot)
  $directoryAcl=New-Object Security.AccessControl.DirectorySecurity;$directoryAcl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$directoryAcl.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,'S-1-5-18')){$directoryAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};Set-Acl -LiteralPath $diagnosticRoot -AclObject $directoryAcl
  $diagnosticSource=Join-Path $diagnosticRoot 'probe.cjs';$diagnosticLauncher=Join-Path $diagnosticRoot 'launch.ps1';$diagnosticOutput=Join-Path $diagnosticRoot 'result.json';$diagnosticDone=Join-Path $diagnosticRoot 'done.json'
  [IO.File]::WriteAllText($diagnosticSource,$r.canaryProbe,[Text.UTF8Encoding]::new($false))
  $launcher=@'
param([string]$Node,[string]$Source,[string]$Output,[string]$Done,[switch]$RepairSdkPublication)
$ErrorActionPreference='Stop'
$info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$Node;$info.Arguments='"'+$Source+'"';$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true;$info.EnvironmentVariables['AGLIT_LOCAL_GUEST']='1'
if($RepairSdkPublication){$info.EnvironmentVariables['AGLIT_DIAGNOSTIC_SDK_PUBLICATION']='1'}
$process=[Diagnostics.Process]::Start($info)
try{$out=$process.StandardOutput.ReadToEndAsync();$err=$process.StandardError.ReadToEndAsync();if(!$process.WaitForExit(35000)){$process.Kill();throw 'Native diagnostic expired'};$text=$out.GetAwaiter().GetResult();$null=$err.GetAwaiter().GetResult();if($text.Length -gt 4096){throw 'Bounded native diagnostic required'};[IO.File]::WriteAllText($Output,$text);$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent());[IO.File]::WriteAllText($Done,(@{exitCode=$process.ExitCode;elevated=$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)}|ConvertTo-Json -Compress))}finally{$process.Dispose()}
'@
  [IO.File]::WriteAllText($diagnosticLauncher,$launcher,[Text.UTF8Encoding]::new($true))
  $taskName='Aglit Development Diagnostic '+[guid]::NewGuid().ToString()
  $arguments='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$diagnosticLauncher+'" -Node "'+$runtimeNode+'" -Source "'+$diagnosticSource+'" -Output "'+$diagnosticOutput+'" -Done "'+$diagnosticDone+'"'
  if($r.repairSdkPublication -eq $true){$arguments+=' -RepairSdkPublication'}
  try{
   $action=New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument $arguments
   $principal=New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
   $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromMinutes(1))
   Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings|Out-Null
   Start-ScheduledTask -TaskName $taskName
   $deadline=[DateTime]::UtcNow.AddSeconds(45)
   while(!(Test-Path -LiteralPath $diagnosticDone) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 200}
   if(Test-Path -LiteralPath $diagnosticDone){[AglitPrivateGuestFile]::Verify($diagnosticDone,$sid,$true);[AglitPrivateGuestFile]::Verify($diagnosticOutput,$sid,$true);$done=Get-Content -LiteralPath $diagnosticDone -Raw|ConvertFrom-Json;$text=Get-Content -LiteralPath $diagnosticOutput -Raw;if($text.Length -le 4096){$result.limitedCanary=@{limited=(!$done.elevated);exitCode=$done.exitCode;probe=($text|ConvertFrom-Json)}}}else{$result.limitedCanary=@{timeout=$true}}
  }finally{
   $task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
   if($task){if($task.State -eq 'Running'){Stop-ScheduledTask -TaskName $taskName};Unregister-ScheduledTask -TaskName $taskName -Confirm:$false}
   foreach($file in @($diagnosticSource,$diagnosticLauncher,$diagnosticOutput,$diagnosticDone)){if(Test-Path -LiteralPath $file){$item=Get-Item -LiteralPath $file -Force;if(!$item.PSIsContainer -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){Remove-Item -LiteralPath $file -Force}}}
   if(!@(Get-ChildItem -LiteralPath $diagnosticRoot -Force).Count){[IO.Directory]::Delete($diagnosticRoot)}
  }
  }
 }
 $probe=@'
const path=require('node:path');const {DatabaseSync}=require('node:sqlite');const profile=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile');let db;try{db=new DatabaseSync(path.join(profile,'storage-v2.sqlite'),{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN');const q=db.prepare('SELECT value FROM storage_entries WHERE namespace=? AND key=? AND deleted=0 AND length(value)<=?');const receipt=JSON.parse(q.get('customer-local-guest-configuration-v1','agent',4096).value);const agents=JSON.parse(q.get('agents','list',4194304).value);const actual=agents.filter(a=>a.id===receipt.employeeId&&!a.deletedAt);console.log(JSON.stringify({receiptPresent:!!receipt,matchingAgents:actual.length,provider:actual[0]?.providerSettings?.chatProvider,model:actual[0]?.providerSettings?.chatModel,remoteMcpEnabled:actual[0]?.remoteMcpEnabled,remotePublicChatEnabled:actual[0]?.remotePublicChatEnabled}));db.exec('COMMIT')}catch{console.log(JSON.stringify({unavailable:true}))}finally{db?.close()}
'@
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$runtimeNode;$info.Arguments='-e "'+$probe.Replace('"','\"')+'"';$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $process=[Diagnostics.Process]::Start($info)
 try{if(!$process.WaitForExit(10000)){$process.Kill();throw 'Bounded model database diagnostic timed out'};$output=$process.StandardOutput.ReadToEnd();if($output.Length -le 4096 -and $process.ExitCode -eq 0){$result.databaseAgent=$output|ConvertFrom-Json}}finally{$process.Dispose()}
 }catch{$result.databaseAgent=@{unavailable=$true}}
}
$generationLogs=Join-Path $profile 'logs\deploy-generations'
if(Test-Path -LiteralPath $generationLogs -PathType Container){$logs+=@(Get-ChildItem -LiteralPath $generationLogs -File|Where-Object{$_.Name -cmatch '^[A-Za-z0-9_.-]{1,240}\.(out|err)\.log$'}|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First 4|ForEach-Object{$_.FullName})}
foreach($file in $logs){if(Test-Path -LiteralPath $file -PathType Leaf){
 [AglitPrivateGuestFile]::Verify($file,$sid,$true);$stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
 try{[void]$stream.Seek([Math]::Max(0,$stream.Length-262144),[IO.SeekOrigin]::Begin);$text=[IO.StreamReader]::new($stream).ReadToEnd();$result.requestFailures+=@([regex]::Matches($text,'(?:\[Customer(?:GuestModelService|WindowsModelWorker)\] Request unavailable at [a-z-]{1,40}|\[CustomerWindowsModelStartup\] [a-z-]{1,40})')|Select-Object -Last 4|ForEach-Object{$_.Value})}finally{$stream.Dispose()}
}}
$result|ConvertTo-Json -Compress -Depth 5
`;
