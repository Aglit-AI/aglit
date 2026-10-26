/** Fixed native streaming code shared by fresh and managed Hyper-V guests.
 * Arguments are frozen main-process programs, never renderer/tool inputs. */
export function windowsDirectRemoteProgram(admission:string):string {return String.raw`
begin{$ErrorActionPreference='Stop';$child=$null;$read=$null;$errors=$null;$received=0;$forwarded=0;$returned=0}
process{
 foreach($nativeFrame in $input){
 try{
  $received++;$line=[string]$nativeFrame
  if(!$child){
   if($line.Length -gt 16384){throw 'Bounded original guest scope required'}
   $scope=$line|ConvertFrom-Json
   __ADMISSION__
   $child=[Diagnostics.Process]::new();$child.StartInfo=$info;if(!$child.Start()){throw 'Original guest relay unavailable'}
   $child.StandardInput.WriteLine(($scope.proof|ConvertTo-Json -Compress));$child.StandardInput.Flush()
   $read=$child.StandardOutput.ReadLineAsync();$errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
  }elseif($line -cne '__AGLIT_NATIVE_POLL__'){
   if($line.Length -gt 65536 -or $child.HasExited){throw 'Bounded original guest frame required'}
   $child.StandardInput.WriteLine($line);$child.StandardInput.Flush();$forwarded++
  }
  while($read.IsCompleted){$out=$read.GetAwaiter().GetResult();if($null -eq $out){break};if($out.Length -gt 65536){throw 'Bounded original guest frame required'};$returned++;Write-Output -NoEnumerate $out;$read=$child.StandardOutput.ReadLineAsync()}
  if(($received % 20) -eq 0){Write-Output -NoEnumerate ((@{kind='aglit-native-stream-progress-v1';received=$received;forwarded=$forwarded;returned=$returned}|ConvertTo-Json -Compress))}
  if($child.HasExited){throw 'Original guest relay detached'}
 }catch{
  $safeGuards=@(__DIRECT_SAFE_GUARDS__)
  Write-Output -NoEnumerate ((@{kind='aglit-windows-direct-failure-v1';nativeClass=$_.Exception.GetType().Name;line=$_.InvocationInfo.ScriptLineNumber;guard=[Array]::IndexOf($safeGuards,[string]$_.Exception.Message)}|ConvertTo-Json -Compress))
  if($child){if(!$child.HasExited){$child.Kill();$child.WaitForExit(5000)|Out-Null};$child.Dispose();$child=$null}
  throw 'Original managed guest relay unavailable'
 }
 }
}
end{
 if($child){try{
  $child.StandardInput.Close();$deadline=[DateTime]::UtcNow.AddSeconds(8)
  while(!$child.WaitForExit(50)){if([DateTime]::UtcNow -gt $deadline){throw 'Original guest relay not settled'};while($read.IsCompleted){$out=$read.GetAwaiter().GetResult();if($null -eq $out){break};if($out.Length -gt 65536){throw 'Bounded guest frame required'};Write-Output -NoEnumerate $out;$read=$child.StandardOutput.ReadLineAsync()}}
  while($true){$out=$read.GetAwaiter().GetResult();if($null -eq $out){break};if($out.Length -gt 65536){throw 'Bounded guest frame required'};Write-Output -NoEnumerate $out;$read=$child.StandardOutput.ReadLineAsync()}
  if($child.ExitCode -ne 0){throw 'Original guest relay failed'}
 }finally{if(!$child.HasExited){$child.Kill();$child.WaitForExit(5000)|Out-Null};$child.Dispose()}}
}
`.replace('__ADMISSION__',()=>admission).replace('__DIRECT_SAFE_GUARDS__',()=>[...admission.matchAll(/throw '([A-Za-z0-9 .;:_/-]{1,160})'/g)].map(match=>"'"+match[1]+"'").join(','));}
export function windowsDirectPipeline(remote:string,scope:string,remoteFile?:string):string {return String.raw`
 function ForwardNativeLine([string]$line){
  if($line -match '"kind"\s*:\s*"aglit-native-stream-progress-v1"'){
   $v=$line|ConvertFrom-Json
   if((@($v.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'forwarded,kind,received,returned'){throw 'Closed native progress required'}
   foreach($name in @('received','forwarded','returned')){if($v.$name -isnot [int] -or $v.$name -lt 0 -or $v.$name -gt 1000000){throw 'Bounded native progress required'}}
   [Console]::Error.WriteLine(('NativeStreamProgress='+$v.received+':'+$v.forwarded+':'+$v.returned));return
  }
  [Console]::Out.WriteLine($line)
 }
 # Pipeline.Input is a consuming FIFO. A PSDataCollection input retains
 # enumerated slots, so a lifetime counter eventually closes healthy sessions.
 $relayRunspace=[Management.Automation.Runspaces.RunspaceFactory]::CreateRunspace()
 $relayRunspace.Open();$ps=$relayRunspace.CreatePipeline()
 try{
 $command=[Management.Automation.Runspaces.Command]::new('Invoke-Command')
 [void]$command.Parameters.Add('Session',$session);[void]$command.Parameters.Add('ScriptBlock',__REMOTE_SCRIPT__)
 [void]$ps.Commands.Add($command)
 $incoming=$ps.Input;$outgoing=$ps.Output
__SCOPE__
 [void]$incoming.Write($scope)
 $ps.InvokeAsync();$next=$reader.ReadLineAsync();$eof=$false;$deadline=[DateTime]::UtcNow.AddMinutes(15);$nextPoll=[DateTime]::UtcNow
 while($ps.PipelineStateInfo.State -notin @('Completed','Failed','Stopped')){
  if([DateTime]::UtcNow -gt $deadline -or $incoming.Count -ge 128 -or $outgoing.Count -gt 256){throw 'Original guest relay budget exceeded'}
  if(!$eof -and $next.IsCompleted){$line=$next.GetAwaiter().GetResult();if($null -eq $line){$eof=$true;$incoming.Close()}else{
   if($line.Length -gt 65536){throw 'Bounded guest frame required'}
   # Only a fixed control frame from the admitted native host renews this
   # transport. Guest enrollment and the host's fresh SDK proof remain required.
   if($line -match '"kind"\s*:\s*"renew-lease"'){
    $renewal=$line|ConvertFrom-Json
    if((@($renewal.PSObject.Properties.Name|Sort-Object)-join ',') -ceq 'channel,kind' -and $renewal.kind -ceq 'renew-lease' -and $renewal.channel -cmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){$deadline=[DateTime]::UtcNow.AddMinutes(15)}
   }
   [void]$incoming.Write($line);$next=$reader.ReadLineAsync()
  }}
  if(!$eof -and [DateTime]::UtcNow -ge $nextPoll){if($incoming.Count -ge 128){throw 'Native guest input queue saturated'};[void]$incoming.Write('__AGLIT_NATIVE_POLL__');$nextPoll=[DateTime]::UtcNow.AddMilliseconds(100)}
  foreach($out in $outgoing.NonBlockingRead()){$line=[string]$out.PSObject.BaseObject;if($line.Length -gt 65536){throw 'Bounded guest frame required'};ForwardNativeLine $line};[Console]::Out.Flush();Start-Sleep -Milliseconds 50
 }
 foreach($out in $outgoing.NonBlockingRead()){$line=[string]$out.PSObject.BaseObject;if($line.Length -gt 65536){throw 'Bounded guest frame required'};ForwardNativeLine $line};[Console]::Out.Flush()
 if($ps.HadErrors -or $ps.PipelineStateInfo.State -ne 'Completed'){throw 'Original guest relay failed'}
 }finally{
  try{if($ps.Input.IsOpen){$ps.Input.Close()};if($ps.PipelineStateInfo.State -notin @('Completed','Failed','Stopped')){$ps.Stop()}}
  finally{$ps.Dispose();$ps=$null;$relayRunspace.Dispose()}
 }
`.replace('__REMOTE_SCRIPT__',()=>remoteFile?"[ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot '"+remoteFile+"')))":"[ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(remote).toString('base64')+"')))").replace('__SCOPE__',()=>scope);}
