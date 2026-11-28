import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsHiddenGuestTaskPrelude} from './customer-windows-hidden-guest-task';

/** Temporarily add a loopback debugger to this development VM's existing native
 * task. Restore the exact launcher bytes before returning; never edit app code. */
export const customerWindowsDevelopmentObserver=customerWindowsPrivateFilePrelude+customerWindowsHiddenGuestTaskPrelude+String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if((Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid -cne $r.owner.guestSid){throw 'Original development observer guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile';$application=Join-Path $parent 'application'
$markerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($markerFile,$sid,$false);$marker=Get-Content -LiteralPath $markerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$key -cne $r.owner.$key){throw 'Original observer enrollment changed'}}
$copyFile=Join-Path $profile 'application-copy.json';[AglitPrivateGuestFile]::Verify($copyFile,$sid,$false);$copy=Get-Content -LiteralPath $copyFile -Raw|ConvertFrom-Json
if($copy.sourceCommit -cne $r.sourceCommit -or $copy.installationId -cne $marker.installationId -or $copy.guestSid -cne $sid){throw 'Original installed observer application required'}
foreach($directory in @($parent,$profile,$application)){$item=Get-Item -LiteralPath $directory -Force;$acl=Get-Acl -LiteralPath $directory;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Private original observer application required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private observer application access required'}}}
# The public executable can retain the installer's native owner. Its admission
# is the exact baseline digest inside the original protected application root.
$exe=Join-Path $application 'Aglit AI.exe';$exeItem=Get-Item -LiteralPath $exe -Force
if($exeItem.PSIsContainer -or ($exeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $exeItem.LinkType -eq 'HardLink'){throw 'Canonical observer executable required'}
if($r.exeSha256 -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.exeSha256){throw 'Pinned original observer executable required'}
if(@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 9229 -State Listen -ErrorAction SilentlyContinue).Count){throw 'Existing guest debugger preserved'}
$launcher=Join-Path $parent 'start-local-guest-v6.cmd';[AglitPrivateGuestFile]::Verify($launcher,$sid,$false)
$expected='"'+$exe+'" --aglit-runtime-supervisor --enable-logging --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion,DirectXCapturer'
$held=[IO.File]::Open($launcher,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::Read)
try{
 if($held.Length -lt 1 -or $held.Length -gt 16384){throw 'Bounded original observer launcher required'}
 $original=New-Object byte[] $held.Length;[void]$held.Read($original,0,$original.Length);$text=[Text.Encoding]::ASCII.GetString($original)
 if(($text.Split([char]10)|Where-Object{$_.TrimEnd([char]13) -ceq $expected}).Count -ne 1){throw 'Original observer launcher required'}
 $taskName='Aglit Mini Computer '+$marker.installationId;$task=Get-ScheduledTask -TaskName $taskName
 $account=[string]$task.Principal.UserId;$taskSid=if($account -match '^S-1-'){$account}else{([Security.Principal.NTAccount]::new($account)).Translate([Security.Principal.SecurityIdentifier]).Value}
 $hiddenAction=GetHiddenGuestTaskAction $launcher (Join-Path $profile 'desktop-startup.log') $parent
 $hiddenTask=$task.Actions[0].Execute -ieq $hiddenAction.Execute -and $task.Actions[0].Arguments -ceq $hiddenAction.Arguments
 $legacyArgument='/d /c ""'+$launcher+'" 1>>"'+(Join-Path $profile 'desktop-startup.log')+'" 2>&1"'
 $legacyTask=$task.Actions[0].Execute -ieq (Join-Path $env:SystemRoot 'System32\cmd.exe') -and $task.Actions[0].Arguments -ceq $legacyArgument
 if($taskSid -cne $sid -or $task.Principal.RunLevel -ne 'Limited' -or $task.Principal.LogonType -ne 'Interactive' -or @($task.Actions).Count -ne 1 -or !($hiddenTask -or $legacyTask) -or $task.Actions[0].WorkingDirectory -cne $parent){throw 'Original observer task required'}
 if($task.State -eq 'Running'){Stop-ScheduledTask -TaskName $taskName}
 # The original GUI may have relaunched away from the scheduler's job. Stop
 # only held processes with the original private application path and SID.
 foreach($process in @(Get-CimInstance Win32_Process|Where-Object{$_.ExecutablePath -and $_.ExecutablePath.StartsWith($application+'\',[StringComparison]::OrdinalIgnoreCase)})){
  $handle=$null;try{
   try{$handle=[Diagnostics.Process]::GetProcessById($process.ProcessId);$null=$handle.Handle}catch [ArgumentException]{continue}
   if($handle.HasExited){continue};$current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$process.ProcessId)
   if($handle.HasExited){continue}
   if(!$current -or $current.CreationDate -ne $process.CreationDate -or $current.ExecutablePath -cne $process.ExecutablePath){throw 'Original observer process changed'}
   try{$owner=Invoke-CimMethod -InputObject $current -MethodName GetOwnerSid}catch{if($handle.HasExited){continue};throw}
   if($owner.ReturnValue -ne 0 -or $owner.Sid -cne $sid){if($handle.HasExited){continue};throw 'Foreign observer process preserved'}
   try{$handle.Kill()}catch{if(!$handle.HasExited){throw}}
  }finally{if($handle){$handle.Dispose()}}
 }
 $deadline=[DateTime]::UtcNow.AddSeconds(10)
 while(@(Get-CimInstance Win32_Process|Where-Object{$_.ExecutablePath -and $_.ExecutablePath.StartsWith($application+'\',[StringComparison]::OrdinalIgnoreCase)}).Count){if([DateTime]::UtcNow -gt $deadline){throw 'Original observer shutdown remains unconfirmed'};Start-Sleep -Milliseconds 200}
 try{
  $updated=[Text.Encoding]::ASCII.GetBytes($text.Replace($expected,($expected+' --inspect=127.0.0.1:9229')));$held.Position=0;$held.SetLength(0);$held.Write($updated,0,$updated.Length);$held.Flush($true)
  Start-ScheduledTask -TaskName $taskName
  $deadline=[DateTime]::UtcNow.AddSeconds(30);$listener=$null
  while([DateTime]::UtcNow -lt $deadline){$listener=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 9229 -State Listen -ErrorAction SilentlyContinue);if($listener.Count -eq 1){break};Start-Sleep -Milliseconds 200}
  if($listener.Count -ne 1){throw 'Native observer debugger did not start'}
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+$listener[0].OwningProcess);$owner=Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
  if($owner.ReturnValue -ne 0 -or $owner.Sid -cne $sid -or $process.ExecutablePath -ine $exe -or !$process.CommandLine.Contains('--aglit-runtime-supervisor')){throw 'Original observer debugger owner required'}
  $record=@{kind='aglit-development-observer-v1';state='started';pid=[int]$process.ProcessId;createdAt=$process.CreationDate.ToUniversalTime().ToFileTimeUtc().ToString();sourceCommit=$r.sourceCommit}
  [IO.File]::WriteAllText((Join-Path $profile 'development-observer.json'),($record|ConvertTo-Json -Compress))
  @{state='debugger-started';pid=$record.pid}|ConvertTo-Json -Compress
 }finally{$held.Position=0;$held.SetLength(0);$held.Write($original,0,$original.Length);$held.Flush($true)}
}finally{$held.Dispose()}
`;
