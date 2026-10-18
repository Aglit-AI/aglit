import {managedWindowsGuestAdmission} from './customer-windows-managed-guest-program';

// Process blocks keep the existing PSDirect pipeline streaming: an end-only
// script would buffer all input and deadlock an interactive browser connection.
const remote=String.raw`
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
`.replace('__ADMISSION__',()=>managedWindowsGuestAdmission);

/** Local native broker. CurrentUser DPAPI material never enters remote argv,
 * renderer, env or output; only the existing PSDirect credential object uses it. */
export const managedWindowsDirectProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$session=$null;$ps=$null;$clear=$null;$credential=$null;$secret=$null
try{
 $reader=[IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.UTF8Encoding]::new($false,$true))
 $first=$reader.ReadLine();if(!$first -or $first.Length -gt 32768){throw 'Private original host scope required'}
 $packet=$first|ConvertFrom-Json
 if((@($packet.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollment,proof'){throw 'Closed native host scope required'}
 $record=$packet.enrollment;$t=$record.transport;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 if($record.runtimeSid -cne $sid -or $t.kind -cne 'existing-powershell-direct-v1'){throw 'Original native runtime user required'}
 $hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant();$sha=[Security.Cryptography.SHA256]::Create()
 try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($binding -cne $record.hostBinding){throw 'Original native physical host required'}
 $vm=@(Get-VM -Id ([guid]$record.vmId));if($vm.Count -ne 1 -or $vm[0].Name -cne $record.vmName -or $vm[0].State -ne 'Running'){throw 'Original running Hyper-V VM required'}
 $file=[string]$t.credentialFile;$item=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 32768 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $t.credentialSha256){throw 'Original protected guest credential required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Original private guest credential required'}}
 $private=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
 if((@($private.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'deviceId,guestSid,guestUser,hostBinding,kind,passwordDpapi,runtimeSid,vmId' -or $private.kind -cne 'aglit-managed-windows-direct-credential-v1' -or $private.guestUser -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._\\-]{0,127}$'){throw 'Closed original credential required'}
 foreach($name in @('deviceId','hostBinding','runtimeSid','vmId')){if($private.$name -cne $record.$name){throw 'Original guest credential binding changed'}}
 if($private.guestSid -cne $t.guestSid){throw 'Original guest credential SID changed'}
 Add-Type -AssemblyName System.Security
 $entropy=[Text.Encoding]::UTF8.GetBytes($record.hostBinding+'|'+$record.vmId+'|'+$record.deviceId+'|'+$record.runtimeSid)
 $clear=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($private.passwordDpapi),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 if($clear.Length -lt 2 -or $clear.Length -gt 8192 -or $clear.Length%2 -ne 0){throw 'Original protected credential unavailable'}
 $secret=[Security.SecureString]::new();for($i=0;$i -lt $clear.Length;$i+=2){$secret.AppendChar([char]($clear[$i] -bor ($clear[$i+1] -shl 8)))};$secret.MakeReadOnly();[Array]::Clear($clear,0,$clear.Length);$clear=$null
 $credential=[Management.Automation.PSCredential]::new($private.guestUser,$secret);$private.passwordDpapi=$null
 $session=New-PSSession -VMId ([guid]$record.vmId) -Credential $credential -ErrorAction Stop
 $credential=$null;$secret.Dispose();$secret=$null
 Add-Type -TypeDefinition @'
using System;
using System.Management.Automation;
public static class AglitDirectPipeline {
 public static IAsyncResult Begin(PowerShell shell,PSDataCollection<PSObject> input,PSDataCollection<PSObject> output){return shell.BeginInvoke<PSObject,PSObject>(input,output);}
}
'@
 $ps=[PowerShell]::Create()
 [void]$ps.AddCommand('Invoke-Command').AddParameter('Session',$session).AddParameter('ScriptBlock',[ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__REMOTE__'))))
 $incoming=[Management.Automation.PSDataCollection[Management.Automation.PSObject]]::new();$outgoing=[Management.Automation.PSDataCollection[Management.Automation.PSObject]]::new()
 $scope=@{guestSid=$t.guestSid;guestHardwareId=$t.guestHardwareId;guestNodePath=$t.guestNodePath;guestNodeSha256=$t.guestNodeSha256;proof=$packet.proof}|ConvertTo-Json -Compress -Depth 8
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
}catch{[Console]::Error.WriteLine('Original PowerShell Direct guest transport unavailable');exit 1}
finally{
 if($clear){[Array]::Clear($clear,0,$clear.Length)};if($secret){$secret.Dispose()};$credential=$null
 if($ps){$ps.Dispose()};if($session){Remove-PSSession -Session $session -ErrorAction SilentlyContinue}
}
`.replace('__REMOTE__',Buffer.from(remote).toString('base64'));
