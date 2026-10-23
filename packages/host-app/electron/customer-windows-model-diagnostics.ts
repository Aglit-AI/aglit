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
$result.archives=@(Get-ChildItem -LiteralPath (Split-Path $profile -Parent) -File -Filter 'native-baseline-*.zip'|Where-Object{$_.Name -cmatch '^native-baseline-[a-f0-9]{64}\.zip$' -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint)}|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First 4|ForEach-Object{@{bytes=$_.Length;modified=$_.LastWriteTimeUtc.ToString('o')}})
if($selection.provider -ceq 'codex'){
 $receiptFile=Join-Path $profile 'provider-account-copies\codex.json';[AglitPrivateGuestFile]::Verify($receiptFile,$sid,$true)
 $receipt=Get-Content -LiteralPath $receiptFile -Raw|ConvertFrom-Json
 $credential=Join-Path ([Environment]::GetFolderPath('UserProfile')) '.codex\auth.json';[AglitPrivateGuestFile]::Verify($credential,$sid,$true)
 $result.credentialMatchesReceipt=($receipt.sha256 -ceq (Get-FileHash -LiteralPath $credential -Algorithm SHA256).Hash.ToLowerInvariant())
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
if($sdk.token -isnot [string] -or !$sdk.token -or $sdk.token.Length -gt 16384 -or $sdk.token -match '[\r\n]'){throw 'Original private diagnostic SDK required'}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/chats');$request.Timeout=10000;$request.Headers['x-aglit-sdk-authorization']=$sdk.token
try{$response=$request.GetResponse()}catch [Net.WebException]{$result.nativeApiUnavailable=$true;$result|ConvertTo-Json -Compress -Depth 5;exit}
try{$chats=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json}finally{$response.Dispose()}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/__aglit/deploy/status');$request.Timeout=10000;$request.Headers['x-aglit-sdk-authorization']=$sdk.token
$response=$request.GetResponse();try{$state=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;$result.runtime=@{selected=$state.supervisor.activeGenerationId;generations=@($state.supervisor.generations.PSObject.Properties.Value|Select-Object -Last 8|ForEach-Object{@{id=$_.id;pid=$_.pid;state=$_.status}})}}finally{$response.Dispose()}
$request=[Net.HttpWebRequest]::Create('http://127.0.0.1:49117/agents/'+$r.agentId);$request.Timeout=10000;$request.Headers['x-aglit-sdk-authorization']=$sdk.token
$response=$request.GetResponse();try{$agentResult=[IO.StreamReader]::new($response.GetResponseStream()).ReadToEnd()|ConvertFrom-Json;$agent=$agentResult.agent;$result.agent=@{provider=$agent.providerSettings.chatProvider;model=$agent.providerSettings.chatModel;remoteMcpEnabled=$agent.remoteMcpEnabled;remotePublicChatEnabled=$agent.remotePublicChatEnabled}}finally{$response.Dispose()}
$active=@($chats.summaries|Where-Object{$_.agentId -ceq $r.agentId -and $_.status -ceq 'active'}|Select-Object -First 1)
$result.chatResponseKeys=@($chats.PSObject.Properties.Name);$result.summaryCount=@($chats.summaries).Count;$result.activeCount=$active.Count
$processes=@(Get-CimInstance Win32_Process);$result.missingProcessCreationTimes=@($processes|Where-Object{$null -eq $_.CreationDate}).Count
try{$null=@($processes|ForEach-Object{$_.CreationDate.ToUniversalTime().ToFileTimeUtc().ToString()});$result.processTimestampConversion=$true}catch{$result.processTimestampConversion=$false}
if($active.Count -eq 1 -and $active[0].id -cmatch '^[a-f0-9-]{36}$'){
 $registry=Join-Path $profile 'runtime\active-provider-invocations';$result.invocations=@()
 if(Test-Path -LiteralPath $registry -PathType Container){
  if((Get-Item -LiteralPath $registry).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original invocation directory required'}
  foreach($file in @(Get-ChildItem -LiteralPath $registry -Filter '*.json' -File|Select-Object -First 128)){
   [AglitPrivateGuestFile]::Verify($file.FullName,$sid,$true);$record=Get-Content -LiteralPath $file.FullName -Raw|ConvertFrom-Json
   if($record.sessionId -ceq $active[0].id -and $record.agentId -ceq $r.agentId){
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
 [AglitPrivateGuestFile]::Verify($runtimeNode,$sid,$true)
 $probe=@'
const path=require('node:path');const {DatabaseSync}=require('node:sqlite');const profile=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile');let db;try{db=new DatabaseSync(path.join(profile,'storage-v2.sqlite'),{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN');const q=db.prepare('SELECT value FROM storage_entries WHERE namespace=? AND key=? AND deleted=0 AND length(value)<=?');const receipt=JSON.parse(q.get('customer-local-guest-configuration-v1','agent',4096).value);const agents=JSON.parse(q.get('agents','list',4194304).value);const actual=agents.filter(a=>a.id===receipt.agentId&&!a.deletedAt);console.log(JSON.stringify({receiptPresent:!!receipt,matchingAgents:actual.length,provider:actual[0]?.providerSettings?.chatProvider,model:actual[0]?.providerSettings?.chatModel,remoteMcpEnabled:actual[0]?.remoteMcpEnabled,remotePublicChatEnabled:actual[0]?.remotePublicChatEnabled}));db.exec('COMMIT')}catch{console.log(JSON.stringify({unavailable:true}))}finally{db?.close()}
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
 try{[void]$stream.Seek([Math]::Max(0,$stream.Length-262144),[IO.SeekOrigin]::Begin);$text=[IO.StreamReader]::new($stream).ReadToEnd();$result.requestFailures+=@([regex]::Matches($text,'\[Customer(?:GuestModelService|WindowsModelWorker)\] Request unavailable at [a-z-]{1,40}')|Select-Object -Last 4|ForEach-Object{$_.Value})}finally{$stream.Dispose()}
}}
$result|ConvertTo-Json -Compress -Depth 5
`;
