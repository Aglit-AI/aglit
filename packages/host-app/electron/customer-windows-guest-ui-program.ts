import { customerWindowsGuestUiRelay } from './customer-windows-guest-ui-relay';

// No credential or enrollment value is compiled into command-line arguments.
// First stdin line is a closed private scope. Read one byte at a time so no
// buffered PowerShell reader consumes later multiplex frames.
export const customerWindowsGuestUiProgram = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$child=$null;$token=$null
try {
 $input=[Console]::OpenStandardInput();$bytes=New-Object 'Collections.Generic.List[byte]'
 while($true){$b=$input.ReadByte();if($b -lt 0){throw 'Private guest UI scope unavailable'};if($b -eq 10){break};$bytes.Add([byte]$b);if($bytes.Count -gt 8192){throw 'Private guest UI scope unavailable'}}
 $scope=[Text.UTF8Encoding]::new($false,$true).GetString($bytes.ToArray())|ConvertFrom-Json
 if((@($scope.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'nodeSha256,owner' -or $scope.nodeSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed guest UI scope required'}
 $r=$scope.owner
 if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId' -or $r.kind -cne 'customer-windows-local-guest-owner-v1'){throw 'Original guest UI enrollment required'}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 if($sid -cne $r.guestSid -or !((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.guestHardwareId){throw 'Original guest UI identity required'}
 $root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
 function PrivateItem([string]$p,[bool]$directory){
  $item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
  if($item.PSIsContainer -ne $directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Private original guest UI resource required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private original guest UI resource required'}}
  return $item
 }
 [void](PrivateItem $root $true);$profile=Join-Path $root 'profile';[void](PrivateItem $profile $true)
 $ownerFile=Join-Path $profile 'native-local-owner.json';$ownerItem=PrivateItem $ownerFile $false
 if($ownerItem.Length -gt 4096){throw 'Original guest UI enrollment required'}
 $owner=Get-Content -LiteralPath $ownerFile -Raw|ConvertFrom-Json
 if((@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($r.PSObject.Properties.Name|Sort-Object)-join ',')){throw 'Original guest UI enrollment changed'}
 foreach($name in $r.PSObject.Properties.Name){if($owner.$name -cne $r.$name){throw 'Original guest UI enrollment changed'}}
 $sdkFile=Join-Path $profile 'ipc\sdk-ipc.json';[void](PrivateItem (Join-Path $profile 'ipc') $true);$sdkItem=PrivateItem $sdkFile $false
 if($sdkItem.Length -gt 16384){throw 'Original guest UI authorization unavailable'}
 $sdk=Get-Content -LiteralPath $sdkFile -Raw|ConvertFrom-Json;$uri=[Uri]$sdk.httpBaseUrl
 if(!$uri.IsAbsoluteUri -or $uri.Scheme -cne 'http' -or $uri.Host -notin @('127.0.0.1','localhost') -or $uri.Port -ne 49117 -or $uri.AbsolutePath -cne '/' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo -or $sdk.token -isnot [string] -or $sdk.token -cnotmatch '^[A-Za-z0-9._~-]{16,8190}$'){throw 'Original guest UI authorization unavailable'}
 $application=Join-Path $root 'application';[void](PrivateItem $application $true)
 $at=$application
 foreach($part in @('resources','app.asar.unpacked','dist-electron','runtime')){$at=Join-Path $at $part;[void](PrivateItem $at $true)}
 $node=Join-Path $at 'node.exe';[void](PrivateItem $node $false)
 if((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne $scope.nodeSha256){throw 'Admitted guest Node bytes required'}
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node
 $info.Arguments='-e "eval(Buffer.from(''__RELAY_BASE64__'',''base64'').toString(''utf8''))"'
 $info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $info.EnvironmentVariables.Clear()
 foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE')){if([Environment]::GetEnvironmentVariable($name)){$info.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info
 if(!$child.Start()){throw 'Original guest UI relay unavailable'}
 $child.StandardInput.WriteLine(($r|ConvertTo-Json -Compress));$child.StandardInput.Flush()
 # Only the native host process consumes this private grant; never log stdout.
 [Console]::Out.WriteLine((@{kind='aglit-windows-guest-ui-ready-v1';installationId=$r.installationId;enrollmentRevision=$r.enrollmentRevision;sdkToken=$sdk.token}|ConvertTo-Json -Compress));[Console]::Out.Flush()
 $sdk.token=$null
 $toGuest=$input.CopyToAsync($child.StandardInput.BaseStream)
 $fromGuest=$child.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
 $errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
 while(!$child.WaitForExit(100)){
  if($toGuest.IsCompleted){$child.StandardInput.Close()}
  if($toGuest.IsFaulted -or $fromGuest.IsFaulted){throw 'Original guest UI relay detached'}
 }
 $fromGuest.GetAwaiter().GetResult()
 if($child.ExitCode -ne 0){throw 'Original guest UI relay failed'}
} catch {
 # Do not expose ConvertFrom-Json, native ACL or private token diagnostics.
 [Console]::Error.WriteLine('Original guest UI transport unavailable');exit 1
} finally {
 if($child){if(!$child.HasExited){$child.Kill();$child.WaitForExit(5000)|Out-Null};$child.Dispose()}
}
`.replace('__RELAY_BASE64__',Buffer.from(customerWindowsGuestUiRelay).toString('base64'));
