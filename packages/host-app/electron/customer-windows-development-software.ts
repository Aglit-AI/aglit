import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
const owner=String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$c=Get-CimInstance Win32_ComputerSystem
if($c.Model -cne 'Virtual Machine' -or $c.Manufacturer -cne 'Microsoft Corporation' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid.Value -cne $r.owner.guestSid){throw 'Original development guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile'
foreach($directory in @($parent,$profile)){$st=Get-Item -LiteralPath $directory -Force;$acl=Get-Acl -LiteralPath $directory;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Private development guest required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private development guest required'}}}
$markerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($markerFile,$sid.Value,$false);$marker=Get-Content -LiteralPath $markerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$key -cne $r.owner.$key){throw 'Original development enrollment changed'}}
`;
export const customerWindowsDevelopmentCopyIdentity=customerWindowsPrivateFilePrelude+owner+String.raw`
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
export const customerWindowsDevelopmentSoftwareRefresh=customerWindowsPrivateFilePrelude+owner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'next,owner,previous' -or (@($r.next.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'sourceCommit,version' -or $r.next.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $r.next.version -cnotmatch '^\d+\.\d+\.\d+$'){throw 'Closed development software refresh required'}
$p=$r.previous
if((@($p.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'files,kind,manifestSha256,sourceCommit,version' -or $p.kind -cne 'aglit-development-windows-guest-v1' -or $p.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $p.sourceCommit -ceq $r.next.sourceCommit -or $p.manifestSha256 -cnotmatch '^[a-f0-9]{64}$' -or $p.version -cnotmatch '^\d+\.\d+\.\d+$' -or @($p.files).Count -lt 13 -or @($p.files).Count -gt 20000){throw 'Pinned previous development software required'}
if(Test-Path -LiteralPath (Join-Path $profile 'ipc\sdk-ipc.json')){throw 'Development refresh requires an unconfigured Desktop'}
$application=Join-Path $parent 'application';$preserved=Join-Path $parent ('application-preserved-'+$p.sourceCommit+'-'+$r.next.sourceCommit)
$record=Join-Path $profile 'application-copy.json';$oldRecord=Join-Path $profile ('application-copy-preserved-'+$p.sourceCommit+'-'+$r.next.sourceCommit+'.json')
$parentScope=[IO.Path]::GetFullPath($parent).TrimEnd('\')+'\';$profileScope=[IO.Path]::GetFullPath($profile).TrimEnd('\')+'\'
foreach($candidate in @($application,$preserved)){if(![IO.Path]::GetFullPath($candidate).StartsWith($parentScope,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetDirectoryName($candidate) -cne $parent){throw 'Original development software paths required'}}
if(![IO.Path]::GetFullPath($oldRecord).StartsWith($profileScope,[StringComparison]::OrdinalIgnoreCase)){throw 'Original development receipt path required'}
function VerifyRecord($file){[AglitPrivateGuestFile]::Verify($file,$sid.Value,$false);$v=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json;if((@($v.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'guestSid,installationId,kind,manifestSha256,sourceCommit,version,vmId' -or $v.kind -cne 'customer-windows-application-copy-v1' -or $v.installationId -cne $marker.installationId -or $v.vmId -cne $marker.vmId -or $v.guestSid -cne $sid.Value -or $v.sourceCommit -cne $p.sourceCommit -or $v.version -cne $p.version -or $v.manifestSha256 -cne $p.manifestSha256){throw 'Original development software reservation required'}}
function VerifySoftware($root){
 $st=Get-Item -LiteralPath $root -Force;$acl=Get-Acl -LiteralPath $root;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original development application required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private development application required'}}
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
 if(Test-Path -LiteralPath (Join-Path $profile 'ipc\sdk-ipc.json')){throw 'Development refresh requires an unconfigured Desktop'}
 $prefix=$application+'\';$processes=@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)})
 foreach($process in $processes){$owned=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid;if($owned.ReturnValue -ne 0 -or $owned.Sid -cne $sid.Value){throw 'Foreign application process preserved'}}
 foreach($process in $processes){
  $handle=$null
  try{
   try{$handle=[Diagnostics.Process]::GetProcessById($process.ProcessId);$null=$handle.Handle}catch [ArgumentException]{continue}
   $current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$process.ProcessId)
   if(!$current -or $current.CreationDate -ne $process.CreationDate -or $current.ExecutablePath -cne $process.ExecutablePath){throw 'Development application process changed'}
   $owned=Invoke-CimMethod -InputObject $current -MethodName GetOwnerSid;if($owned.ReturnValue -ne 0 -or $owned.Sid -cne $sid.Value){throw 'Foreign application process preserved'}
   $handle.Kill()
  }finally{if($handle){$handle.Dispose()}}
 }
 $deadline=[DateTime]::UtcNow.AddSeconds(10)
 while(@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)}).Count){if([DateTime]::UtcNow -ge $deadline){throw 'Development application shutdown remains unconfirmed'};Start-Sleep -Milliseconds 200}
 if(Test-Path -LiteralPath (Join-Path $profile 'ipc\sdk-ipc.json')){throw 'Development refresh requires an unconfigured Desktop'}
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

export const customerWindowsDevelopmentStartupObservation=customerWindowsPrivateFilePrelude+owner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'owner'){throw 'Closed development startup observation required'}
$tasks=@();foreach($name in @(('Aglit Mini Computer '+$marker.installationId),('Aglit Browser App '+$marker.installationId))){$t=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue;if($t){$info=$t|Get-ScheduledTaskInfo;$tasks+=@{name=$name;result=$info.LastTaskResult;lastRun=$info.LastRunTime.ToUniversalTime().ToString('o');state=[string]$t.State;principal=[string]$t.Principal.UserId;runLevel=[string]$t.Principal.RunLevel;logon=[string]$t.Principal.LogonType}}}
$application=Join-Path $parent 'application';$processes=@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'"|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($application+'\',[StringComparison]::OrdinalIgnoreCase)}|ForEach-Object {@{pid=$_.ProcessId;parent=$_.ParentProcessId;session=$_.SessionId;created=$_.CreationDate.ToUniversalTime().ToString('o')}})
$logs=@();foreach($file in @((Join-Path $profile 'desktop-startup.log'),(Join-Path $profile 'logs\main.log'),(Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI\bootstrap.log'),(Join-Path ([IO.Path]::GetTempPath()) 'aglit-early-main-error.log'))){
 if(!(Test-Path -LiteralPath $file)){continue};$st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){continue}
 $access=$true;foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18','S-1-5-32-544')){$access=$false}};if(!$access){continue}
 $stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite);try{$length=[int][Math]::Min(32768,$stream.Length);[void]$stream.Seek(-$length,[IO.SeekOrigin]::End);$bytes=New-Object byte[] $length;$read=$stream.Read($bytes,0,$length);$text=[Text.Encoding]::UTF8.GetString($bytes,0,$read)}finally{$stream.Dispose()}
 $lines=@($text -split '[\r\n]+'|Where-Object {$_ -match '(?i)error|exception|failed|fatal|require_error|require failed'}|Select-Object -Last 24)
 $safe=($lines -join "\n") -replace '(?i)Bearer\s+\S+','Bearer [redacted]' -replace '(?i)(access_token|refresh_token|id_token|password|authorization|api[_-]?key)\s*[:=]\s*[^ ,;]+','$1=[redacted]' -replace '\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b','[redacted-token]' -replace '\bsk-[A-Za-z0-9_-]{12,}\b','[redacted-key]'
 $logs+=@{leaf=[IO.Path]::GetFileName($file);modified=$st.LastWriteTimeUtc.ToString('o');errors=$safe.Substring(0,[Math]::Min(8192,$safe.Length))}
}
@{kind='aglit-development-windows-startup-v1';guestHardwareId=$marker.guestHardwareId;guestSid=$sid.Value;sdkFilePresent=(Test-Path -LiteralPath (Join-Path $profile 'ipc\sdk-ipc.json'));tasks=$tasks;processes=$processes;logs=$logs}|ConvertTo-Json -Compress -Depth 6
`;
