/** Fixed native streaming code shared by fresh and managed Hyper-V guests.
 * Arguments are frozen main-process programs, never renderer/tool inputs. */
export function windowsDirectRemoteProgram(admission:string):string {return String.raw`
begin{$ErrorActionPreference='Stop';$child=$null;$read=$null;$errors=$null}
process{
 try{
  $line=[string]$_
  if(!$child){
   if($line.Length -gt 16384){throw 'Bounded original guest scope required'}
   $scope=$line|ConvertFrom-Json
   __ADMISSION__
   $child=[Diagnostics.Process]::new();$child.StartInfo=$info;if(!$child.Start()){throw 'Original guest relay unavailable'}
   $child.StandardInput.WriteLine(($scope.proof|ConvertTo-Json -Compress));$child.StandardInput.Flush()
   $read=$child.StandardOutput.ReadLineAsync();$errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
  }elseif($line -cne '__AGLIT_NATIVE_POLL__'){
   if($line.Length -gt 65536 -or $child.HasExited){throw 'Bounded original guest frame required'}
   $child.StandardInput.WriteLine($line);$child.StandardInput.Flush()
  }
  while($read.IsCompleted){$out=$read.GetAwaiter().GetResult();if($null -eq $out){break};if($out.Length -gt 65536){throw 'Bounded original guest frame required'};Write-Output -NoEnumerate $out;$read=$child.StandardOutput.ReadLineAsync()}
  if($child.HasExited){throw 'Original guest relay detached'}
 }catch{
  if($child){if(!$child.HasExited){$child.Kill();$child.WaitForExit(5000)|Out-Null};$child.Dispose();$child=$null}
  throw 'Original managed guest relay unavailable'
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
`.replace('__ADMISSION__',()=>admission);}
export function windowsDirectPipeline(remote:string,scope:string,remoteFile?:string):string {return String.raw` Add-Type -TypeDefinition @'
using System;
using System.Management.Automation;
public static class AglitDirectPipeline {
 public static IAsyncResult Begin(PowerShell shell,PSDataCollection<PSObject> input,PSDataCollection<PSObject> output){return shell.BeginInvoke<PSObject,PSObject>(input,output);}
}
'@
 $ps=[PowerShell]::Create()
 [void]$ps.AddCommand('Invoke-Command').AddParameter('Session',$session).AddParameter('ScriptBlock',__REMOTE_SCRIPT__)
 $incoming=[Management.Automation.PSDataCollection[Management.Automation.PSObject]]::new();$outgoing=[Management.Automation.PSDataCollection[Management.Automation.PSObject]]::new()
__SCOPE__
 $incoming.Add([Management.Automation.PSObject]::AsPSObject($scope))
 $operation=[AglitDirectPipeline]::Begin($ps,$incoming,$outgoing);$next=$reader.ReadLineAsync();$eof=$false;$deadline=[DateTime]::UtcNow.AddMinutes(15)
 while(!$operation.IsCompleted){
  if([DateTime]::UtcNow -gt $deadline -or $incoming.Count -gt 256 -or $outgoing.Count -gt 256){throw 'Original guest relay budget exceeded'}
  if(!$eof -and $next.IsCompleted -and $incoming.Count -lt 64){$line=$next.GetAwaiter().GetResult();if($null -eq $line){$eof=$true;$incoming.Complete()}else{if($line.Length -gt 65536){throw 'Bounded guest frame required'};$incoming.Add([Management.Automation.PSObject]::AsPSObject($line));$next=$reader.ReadLineAsync()}}
  if(!$eof -and $incoming.Count -lt 64){$incoming.Add([Management.Automation.PSObject]::AsPSObject('__AGLIT_NATIVE_POLL__'))}
  foreach($out in $outgoing.ReadAll()){$line=[string]$out.BaseObject;if($line.Length -gt 65536){throw 'Bounded guest frame required'};[Console]::Out.WriteLine($line)};[Console]::Out.Flush();Start-Sleep -Milliseconds 50
 }
 $ps.EndInvoke($operation)|Out-Null
 foreach($out in $outgoing.ReadAll()){$line=[string]$out.BaseObject;if($line.Length -gt 65536){throw 'Bounded guest frame required'};[Console]::Out.WriteLine($line)};[Console]::Out.Flush()
 if($ps.HadErrors){throw 'Original guest relay failed'}
`.replace('__REMOTE_SCRIPT__',()=>remoteFile?"[ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot '"+remoteFile+"')))":"[ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(remote).toString('base64')+"')))").replace('__SCOPE__',()=>scope);}
