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
export function windowsDirectPipeline(remote:string,scope:string,remoteFile?:string):string {return String.raw` Add-Type -TypeDefinition @'
using System;
using System.Management.Automation;
public static class AglitDirectPipeline {
 public static IAsyncResult Begin(PowerShell shell,PSDataCollection<PSObject> input,PSDataCollection<PSObject> output){return shell.BeginInvoke<PSObject,PSObject>(input,output);}
}
'@
 function ForwardNativeLine([string]$line){
  if($line -match '"kind"\s*:\s*"aglit-native-stream-progress-v1"'){
   $v=$line|ConvertFrom-Json
   if((@($v.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'forwarded,kind,received,returned'){throw 'Closed native progress required'}
   foreach($name in @('received','forwarded','returned')){if($v.$name -isnot [int] -or $v.$name -lt 0 -or $v.$name -gt 1000000){throw 'Bounded native progress required'}}
   [Console]::Error.WriteLine(('NativeStreamProgress='+$v.received+':'+$v.forwarded+':'+$v.returned));return
  }
  [Console]::Out.WriteLine($line)
 }
 $ps=[PowerShell]::Create()
 [void]$ps.AddCommand('Invoke-Command').AddParameter('Session',$session).AddParameter('ScriptBlock',__REMOTE_SCRIPT__)
 $incoming=[Management.Automation.PSDataCollection[Management.Automation.PSObject]]::new();$outgoing=[Management.Automation.PSDataCollection[Management.Automation.PSObject]]::new()
__SCOPE__
 $incoming.Add([Management.Automation.PSObject]::AsPSObject($scope))
 $operation=[AglitDirectPipeline]::Begin($ps,$incoming,$outgoing);$next=$reader.ReadLineAsync();$eof=$false;$deadline=[DateTime]::UtcNow.AddMinutes(15);$inputBytes=[Text.Encoding]::UTF8.GetByteCount($scope);$nextPoll=[DateTime]::UtcNow
 while(!$operation.IsCompleted){
  if([DateTime]::UtcNow -gt $deadline -or $incoming.Count -gt 32768 -or $inputBytes -gt 67108864 -or $outgoing.Count -gt 256){throw 'Original guest relay budget exceeded'}
  # PSDataCollection retains consumed input. Count is a lifetime budget, not queue depth.
  if(!$eof -and $next.IsCompleted){$line=$next.GetAwaiter().GetResult();if($null -eq $line){$eof=$true;$incoming.Complete()}else{
   if($line.Length -gt 65536){throw 'Bounded guest frame required'}
   # Only a fixed control frame from the admitted native host renews this
   # transport. Guest enrollment and the host's fresh SDK proof remain required.
   if($line -match '"kind"\s*:\s*"renew-lease"'){
    $renewal=$line|ConvertFrom-Json
    if((@($renewal.PSObject.Properties.Name|Sort-Object)-join ',') -ceq 'channel,kind' -and $renewal.kind -ceq 'renew-lease' -and $renewal.channel -cmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){$deadline=[DateTime]::UtcNow.AddMinutes(15)}
   }
   $inputBytes+=[Text.Encoding]::UTF8.GetByteCount($line);if($inputBytes -gt 67108864){throw 'Bounded original guest stream required'};$incoming.Add([Management.Automation.PSObject]::AsPSObject($line));$next=$reader.ReadLineAsync()
  }}
  if(!$eof -and [DateTime]::UtcNow -ge $nextPoll){$incoming.Add([Management.Automation.PSObject]::AsPSObject('__AGLIT_NATIVE_POLL__'));$inputBytes+=21;$nextPoll=[DateTime]::UtcNow.AddMilliseconds(100)}
  foreach($out in $outgoing.ReadAll()){$line=[string]$out.PSObject.BaseObject;if($line.Length -gt 65536){throw 'Bounded guest frame required'};ForwardNativeLine $line};[Console]::Out.Flush();Start-Sleep -Milliseconds 50
 }
 try{$ps.EndInvoke($operation)|Out-Null}finally{foreach($out in $outgoing.ReadAll()){$line=[string]$out.PSObject.BaseObject;if($line.Length -gt 65536){throw 'Bounded guest frame required'};ForwardNativeLine $line};[Console]::Out.Flush()}
 foreach($out in $outgoing.ReadAll()){$line=[string]$out.PSObject.BaseObject;if($line.Length -gt 65536){throw 'Bounded guest frame required'};ForwardNativeLine $line};[Console]::Out.Flush()
 if($ps.HadErrors){throw 'Original guest relay failed'}
`.replace('__REMOTE_SCRIPT__',()=>remoteFile?"[ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot '"+remoteFile+"')))":"[ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(remote).toString('base64')+"')))").replace('__SCOPE__',()=>scope);}
