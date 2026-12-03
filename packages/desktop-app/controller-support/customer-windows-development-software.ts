import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
export const customerWindowsDevelopmentGuestOwner=String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$c=Get-CimInstance Win32_ComputerSystem
if($c.Model -cne 'Virtual Machine' -or $c.Manufacturer -cne 'Microsoft Corporation' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid.Value -cne $r.owner.guestSid){throw 'Original development guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile'
foreach($directory in @($parent,$profile)){$st=Get-Item -LiteralPath $directory -Force;$acl=Get-Acl -LiteralPath $directory;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Private development guest required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private development guest required'}}}
$markerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($markerFile,$sid.Value,$false);$marker=Get-Content -LiteralPath $markerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$key -cne $r.owner.$key){throw 'Original development enrollment changed'}}
`;
export const customerWindowsDevelopmentCopyIdentity=customerWindowsPrivateFilePrelude+customerWindowsDevelopmentGuestOwner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'nextSource,owner' -or $r.nextSource -cnotmatch '^[a-f0-9]{40}$'){throw 'Closed development copy inspection required'}
$file=Join-Path $profile 'application-copy.json'
if(!(Test-Path -LiteralPath $file)){
 $previous=@(Get-ChildItem -LiteralPath $profile -File -Filter ('application-copy-preserved-*-'+$r.nextSource+'.json')|Select-Object -First 2)
 if(!$previous.Count){[Console]::Write('null');exit};if($previous.Count -ne 1){throw 'Development refresh needs review'};$file=$previous[0].FullName
}
[AglitPrivateGuestFile]::Verify($file,$sid.Value,$false);$v=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
if((@($v.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'guestSid,installationId,kind,manifestSha256,sourceCommit,version,vmId' -or $v.kind -cne 'customer-windows-application-copy-v1' -or $v.installationId -cne $marker.installationId -or $v.vmId -cne $marker.vmId -or $v.guestSid -cne $sid.Value -or $v.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $v.manifestSha256 -cnotmatch '^[a-f0-9]{64}$' -or $v.version -cnotmatch '^\d+\.\d+\.\d+$'){throw 'Original development copy required'}
[Console]::Write((@{sourceCommit=$v.sourceCommit;version=$v.version;manifestSha256=$v.manifestSha256}|ConvertTo-Json -Compress))
`;
export const customerWindowsDevelopmentSoftwareRefresh=customerWindowsPrivateFilePrelude+customerWindowsDevelopmentGuestOwner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'next,owner,previous' -or (@($r.next.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'sourceCommit,version' -or $r.next.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $r.next.version -cnotmatch '^\d+\.\d+\.\d+$'){throw 'Closed development software refresh required'}
$p=$r.previous
$emptyReservation=$null -eq $p.files
if((@($p.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'files,kind,manifestSha256,sourceCommit,version' -or $p.kind -cne 'aglit-development-windows-guest-v1' -or $p.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $p.sourceCommit -ceq $r.next.sourceCommit -or $p.manifestSha256 -cnotmatch '^[a-f0-9]{64}$' -or $p.version -cnotmatch '^\d+\.\d+\.\d+$' -or (!$emptyReservation -and (@($p.files).Count -lt 13 -or @($p.files).Count -gt 20000))){throw 'Pinned previous development software required'}

$application=Join-Path $parent 'application';$preserved=Join-Path $parent ('application-preserved-'+$p.sourceCommit+'-'+$r.next.sourceCommit)
$record=Join-Path $profile 'application-copy.json';$oldRecord=Join-Path $profile ('application-copy-preserved-'+$p.sourceCommit+'-'+$r.next.sourceCommit+'.json')
$parentScope=[IO.Path]::GetFullPath($parent).TrimEnd('\')+'\';$profileScope=[IO.Path]::GetFullPath($profile).TrimEnd('\')+'\'
foreach($candidate in @($application,$preserved)){if(![IO.Path]::GetFullPath($candidate).StartsWith($parentScope,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetDirectoryName($candidate) -cne $parent){throw 'Original development software paths required'}}
if(![IO.Path]::GetFullPath($oldRecord).StartsWith($profileScope,[StringComparison]::OrdinalIgnoreCase)){throw 'Original development receipt path required'}
function VerifyRecord($file){[AglitPrivateGuestFile]::Verify($file,$sid.Value,$false);$v=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json;if((@($v.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'guestSid,installationId,kind,manifestSha256,sourceCommit,version,vmId' -or $v.kind -cne 'customer-windows-application-copy-v1' -or $v.installationId -cne $marker.installationId -or $v.vmId -cne $marker.vmId -or $v.guestSid -cne $sid.Value -or $v.sourceCommit -cne $p.sourceCommit -or $v.version -cne $p.version -or $v.manifestSha256 -cne $p.manifestSha256){throw 'Original development software reservation required'}}
function VerifySoftware($root){
 $st=Get-Item -LiteralPath $root -Force;$acl=Get-Acl -LiteralPath $root;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original development application required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private development application required'}}
 if($emptyReservation){
  if(@(Get-ChildItem -LiteralPath $root -Force|Select-Object -First 1).Count){throw 'Retained previous development build required for existing application files'}
  return
 }
 $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$total=0L
 foreach($row in @($p.files)){
  if((@($row.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256' -or $row.path -isnot [string] -or $row.path -match '[\\:\x00-\x1f\x7f<>"|?*]' -or !$seen.Add($row.path) -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $row.bytes -lt 0 -or $row.bytes -gt 8GB){throw 'Pinned development file required'}
  $at=$root;foreach($part in $row.path.Split('/')){if(!$part -or $part -in @('.','..') -or $part -match '[. ]$'){throw 'Canonical development file required'};$at=Join-Path $at $part;$st=Get-Item -LiteralPath $at -Force;if($st.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical development file required'}}
  $total+=[long]$row.bytes;if($total -gt 16GB -or $st.PSIsContainer -or $st.Length -ne $row.bytes -or (Get-FileHash -LiteralPath $at -Algorithm SHA256).Hash.ToLowerInvariant() -cne $row.sha256){throw 'Previous development software changed'}
 }
}
if(Test-Path -LiteralPath $record){VerifyRecord $record}else{VerifyRecord $oldRecord}
if(!(Test-Path -LiteralPath $preserved)){
 VerifySoftware $application

 $prefix=$application+'\';$processes=@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)})
 if($emptyReservation -and $processes.Count){throw 'Retained previous development build required for running application'}
 foreach($process in $processes){$owned=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid;if($owned.ReturnValue -ne 0 -or $owned.Sid -cne $sid.Value){throw 'Foreign application process preserved'}}
 foreach($process in $processes){
  $handle=$null
  try{
   try{$handle=[Diagnostics.Process]::GetProcessById($process.ProcessId);$null=$handle.Handle}catch [ArgumentException]{continue}
   $current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$process.ProcessId)
   if($handle.HasExited){continue}
   if(!$current -or $current.CreationDate -ne $process.CreationDate -or $current.ExecutablePath -cne $process.ExecutablePath){throw 'Development application process changed'}
   try{$owned=Invoke-CimMethod -InputObject $current -MethodName GetOwnerSid}catch{if($handle.HasExited){continue};throw}
   if($owned.ReturnValue -ne 0 -or $owned.Sid -cne $sid.Value){if($handle.HasExited){continue};throw 'Foreign application process preserved'}
   # Stopping the supervisor can close a child after the identity readback.
   # Accept only that held process's confirmed exit; preserve a live failure.
   try{$handle.Kill()}catch{if(!$handle.HasExited){throw 'Development application stop remains unconfirmed'}}
  }finally{if($handle){$handle.Dispose()}}
 }
 $deadline=[DateTime]::UtcNow.AddSeconds(10)
 while(@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)}).Count){if([DateTime]::UtcNow -ge $deadline){throw 'Development application shutdown remains unconfirmed'};Start-Sleep -Milliseconds 200}

 if($emptyReservation){VerifySoftware $application}
 [IO.Directory]::Move($application,$preserved)
}else{VerifySoftware $preserved}
if(!(Test-Path -LiteralPath $application)){
 [void][IO.Directory]::CreateDirectory($application);$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};Set-Acl -LiteralPath $application -AclObject $acl
}
if(@(Get-ChildItem -LiteralPath $application -Force|Select-Object -First 1).Count){throw 'Existing development application contents preserved'}
if(Test-Path -LiteralPath $record){if(Test-Path -LiteralPath $oldRecord){throw 'Original development receipt preserved'};[IO.File]::Move($record,$oldRecord)}
[Console]::Write('refreshed')
`;

export const customerWindowsDevelopmentStartupObservation=customerWindowsPrivateFilePrelude+customerWindowsDevelopmentGuestOwner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'owner'){throw 'Closed development startup observation required'}
$tasks=@();foreach($name in @(('Aglit Mini Computer '+$marker.installationId),('Aglit Browser App '+$marker.installationId))){$t=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue;if($t){$info=$t|Get-ScheduledTaskInfo;$tasks+=@{name=$name;result=$info.LastTaskResult;lastRun=$info.LastRunTime.ToUniversalTime().ToString('o');state=[string]$t.State;principal=[string]$t.Principal.UserId;runLevel=[string]$t.Principal.RunLevel;logon=[string]$t.Principal.LogonType}}}
$application=Join-Path $parent 'application';$processes=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($application+'\',[StringComparison]::OrdinalIgnoreCase)}|ForEach-Object {@{pid=$_.ProcessId;parent=$_.ParentProcessId;session=$_.SessionId;created=$_.CreationDate.ToUniversalTime().ToString('o')}})
$logs=@();foreach($file in @((Join-Path $profile 'desktop-startup.log'),(Join-Path $profile 'logs\main.log'),(Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI\bootstrap.log'),(Join-Path ([IO.Path]::GetTempPath()) 'aglit-early-main-error.log'))){
 if(!(Test-Path -LiteralPath $file)){continue};$st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){continue}
 $access=$true;foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18','S-1-5-32-544')){$access=$false}};if(!$access){continue}
 $stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite);try{$length=[int][Math]::Min(32768,$stream.Length);[void]$stream.Seek(-$length,[IO.SeekOrigin]::End);$bytes=New-Object byte[] $length;$read=$stream.Read($bytes,0,$length);$text=[Text.Encoding]::UTF8.GetString($bytes,0,$read)}finally{$stream.Dispose()}
 $lines=@($text -split '[\r\n]+'|Where-Object {$_}|Select-Object -Last 40)
 $safe=($lines -join "\n") -replace '(?i)Bearer\s+\S+','Bearer [redacted]' -replace '(?i)(access_token|refresh_token|id_token|password|authorization|api[_-]?key)\s*[:=]\s*[^ ,;]+','$1=[redacted]' -replace '\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b','[redacted-token]' -replace '\bsk-[A-Za-z0-9_-]{12,}\b','[redacted-key]'
 $logs+=@{leaf=[IO.Path]::GetFileName($file);modified=$st.LastWriteTimeUtc.ToString('o');bytes=$st.Length;errors=$safe.Substring(0,[Math]::Min(8192,$safe.Length))}
}
@{kind='aglit-development-windows-startup-v1';guestHardwareId=$marker.guestHardwareId;guestSid=$sid.Value;sdkFilePresent=(Test-Path -LiteralPath (Join-Path $profile 'ipc\sdk-ipc.json'));tasks=$tasks;processes=$processes;logs=$logs}|ConvertTo-Json -Compress -Depth 6
`;

export const customerWindowsDevelopmentVendorObservation=customerWindowsPrivateFilePrelude+customerWindowsDevelopmentGuestOwner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'owner'){throw 'Closed development vendor observation required'}
$packages=@()
foreach($p in @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue)){
 $item=@{name=$p.Name;version=$p.Version.ToString();status=[string]$p.Status;signatureKind=[string]$p.SignatureKind;publisherMatches=($p.Publisher -ceq 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B')}
 if($p.Status -eq 'Ok' -and $p.SignatureKind -eq 'Store' -and $item.publisherMatches){
  $resources=Join-Path $p.InstallLocation 'app\resources';$chrome=Join-Path $resources 'plugins\openai-bundled\plugins\chrome';$hashes=@{};$hashFacts=@{}
  foreach($row in @(@{name='browser';path=(Join-Path $resources 'cua_node\bin\node_modules\@oai\browser-desktop\scripts\browser-service.mjs')},@{name='host';path=(Join-Path $chrome 'extension-host\windows\x64\extension-host.exe')},@{name='installManifest';path=(Join-Path $chrome 'scripts\installManifest.mjs')},@{name='browserClient';path=(Join-Path $chrome 'scripts\browser-client.mjs')})){
   if(Test-Path -LiteralPath $row.path){$st=Get-Item -LiteralPath $row.path -Force;if(!$st.PSIsContainer -and !($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $st.Length -le 16MB){$hashes[$row.name]=(Get-FileHash -LiteralPath $row.path -Algorithm SHA256).Hash.ToLowerInvariant();$hashFacts[$row.name]=@{linkType=[string]$st.LinkType;links=@($st.Target).Count}}}
  }
  $plugins=@();foreach($name in @('unified-computer-use','chrome')){$file=Join-Path $resources ('plugins\openai-bundled\plugins\'+$name+'\.codex-plugin\plugin.json');if(Test-Path -LiteralPath $file){$st=Get-Item -LiteralPath $file -Force;if(!$st.PSIsContainer -and !($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $st.Length -le 65536){$m=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json;$plugins+=@{name=$m.name;version=$m.version}}}}

  $captureFile=Join-Path $resources 'cua_node\bin\node_modules\@oai\sky\dist\project\cua\sky_js\src\targets\windows\internal\computer_use_client_base.js'
  if(Test-Path -LiteralPath $captureFile -PathType Leaf){$captureItem=Get-Item -LiteralPath $captureFile -Force;if(!($captureItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $captureItem.Length -le 131072){$item.windowsCaptureImplementation=@{sha256=(Get-FileHash -LiteralPath $captureFile -Algorithm SHA256).Hash.ToLowerInvariant();source=([IO.File]::ReadAllText($captureFile))}}}
  $browserFile=Join-Path $resources 'cua_node\bin\node_modules\@oai\browser-desktop\scripts\browser-service.mjs'
  if(Test-Path -LiteralPath $browserFile -PathType Leaf){$bi=Get-Item -LiteralPath $browserFile -Force;if(!($bi.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $bi.Length -le 16MB){$bt=[IO.File]::ReadAllText($browserFile);$snippets=@{};foreach($needle in @('/aura/identity','async fetchBlocked(','requestHeadersVersion===1','Invalid request_headers policy.')){$at=$bt.IndexOf($needle,[StringComparison]::Ordinal);if($at -ge 0){$from=[Math]::Max(0,$at-120);$snippets[$needle]=$bt.Substring($from,[Math]::Min(950,$bt.Length-$from))}};$item.browserContract=@{sha256=(Get-FileHash -LiteralPath $browserFile -Algorithm SHA256).Hash.ToLowerInvariant();snippets=$snippets}}}
  $runtime=@();foreach($relative in @('cua_node\bin\node.exe','cua_node\bin\node_repl.exe','cua_node\bin\node_modules\@oai\cua-repl\bin\cua-repl.mjs','cua_node\bin\node_modules\@oai\sky\bin\windows\codex-computer-use.exe','codex.exe')){
   $file=Join-Path $resources $relative;if(Test-Path -LiteralPath $file){$st=Get-Item -LiteralPath $file -Force;$runtime+=@{file=$relative;bytes=$st.Length;directory=$st.PSIsContainer;reparse=[bool]($st.Attributes -band [IO.FileAttributes]::ReparsePoint);linkType=[string]$st.LinkType;links=@($st.Target).Count}}else{$runtime+=@{file=$relative;missing=$true}}
  };$item.runtime=$runtime
  $directories=@();foreach($relative in @('codex-home','codex-home\.codex','codex-home\.codex\.tmp','codex-home\.codex\.tmp\bundled-marketplaces','codex-home\.codex\plugins','codex-home\.codex\plugins\cache','codex-home\.codex\plugins\cache\openai-bundled','codex-home\.codex\plugins\cache\openai-bundled\unified-computer-use')){
   $dir=Join-Path $profile $relative;if(Test-Path -LiteralPath $dir){$acl=Get-Acl -LiteralPath $dir;$allowed=$true;foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){$allowed=$false}};$directories+=@{relative=$relative;ownerMatches=($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid.Value);privateAccess=$allowed;protected=$acl.AreAccessRulesProtected}}else{$directories+=@{relative=$relative;missing=$true}}
  };$item.directories=$directories
  $item.hashes=$hashes;$item.hashFacts=$hashFacts;$item.plugins=$plugins
 }
 $packages+=$item
}
@{kind='aglit-development-vendor-observation-v1';packages=$packages}|ConvertTo-Json -Compress -Depth 6
`;
