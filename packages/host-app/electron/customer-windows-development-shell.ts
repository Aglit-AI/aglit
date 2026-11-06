import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsDevelopmentGuestOwner} from './customer-windows-development-software';
/** Fixed original-guest transaction. Only the native Dev Host may supply its
 * compiled immutable entry. No public installer or production app is modified. */
export const customerWindowsDevelopmentShellProgram=customerWindowsPrivateFilePrelude+customerWindowsDevelopmentGuestOwner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'baseline,electronVersion,envelope,loader,nodeModuleVersion,owner'){throw 'Closed development shell request required'}
$b=$r.baseline
if($b.kind -cnotin @('aglit-development-windows-guest-v1','aglit-customer-windows-native-baseline-v1','aglit-customer-windows-native-archive-v2') -or $b.platform -cne 'win32' -or $b.arch -cne 'x64' -or $b.baselineFingerprint -cnotmatch '^[a-f0-9]{64}$' -or $b.launcher -cne 'Aglit AI.exe' -or @($b.files).Count -lt 13 -or @($b.files).Count -gt 20000 -or $r.electronVersion -cnotmatch '^\d+\.\d+\.\d+$' -or $r.nodeModuleVersion -cnotmatch '^[1-9][0-9]{1,3}$'){throw 'Admitted original native baseline required'}
if((@($r.loader.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'base64,bytes,sha256' -or $r.loader.bytes -lt 1 -or $r.loader.bytes -gt 2MB -or $r.loader.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Fixed native development entry required'}
$entry=[Convert]::FromBase64String($r.loader.base64)
function HashBytes($bytes){$h=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($h.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
if($entry.Length -ne $r.loader.bytes -or [Convert]::ToBase64String($entry) -cne $r.loader.base64 -or (HashBytes $entry) -cne $r.loader.sha256){throw 'Native development entry changed'}
function Directory([string]$p,[bool]$create){
 if(!(Test-Path -LiteralPath $p)){if(!$create){throw 'Original private directory required'};$acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};[void][IO.Directory]::CreateDirectory($p,$acl)}
 $item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Private original shell directory required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Original shell DACL required'}}
}
function WritePrivate([string]$p,[byte[]]$bytes){
 $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
 $stream=[IO.FileStream]::new($p,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,[IO.FileOptions]::WriteThrough,$acl);try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
function Relative([string]$p){if(!$p -or $p.Length -gt 240 -or $p -match '[\\:\x00-\x1f\x7f<>"|?*]' -or $p.StartsWith('/')){throw 'Native shell relative path required'};foreach($part in $p.Split('/')){if(!$part -or $part -in @('.','..') -or $part -match '[. ]$' -or $part -match '^(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)'){throw 'Canonical native shell name required'}}}
$application=Join-Path $parent 'application';Directory $application $false
# Re-admit the original installed native/dependency baseline before a cold Dev shell.
# Warm generations reuse that running shell and never repeat this full transaction.
$originalNames=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach($pin in @($b.files)){Relative $pin.path;if((@($pin.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256' -or !$originalNames.Add($pin.path) -or $pin.bytes -lt 0 -or $pin.bytes -gt 8GB -or $pin.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Original baseline closure required'};$file=Join-Path $application $pin.path.Replace('/','\');try{[AglitPrivateGuestFile]::RepairBaselineOwner($application,$file,$sid.Value,[long]$pin.bytes,[string]$pin.sha256);[AglitPrivateGuestFile]::Verify($file,$sid.Value,$true)}catch{$guard=906;switch -CaseSensitive ($_.Exception.InnerException.Message){'Single canonical guest file required'{$guard=901};'Native guest file ACL unavailable'{$guard=902};'Private native guest file required'{$guard=903};'Private guest file access required'{$guard=904};'Native guest and system custody required'{$guard=905}};throw ('Native public asset check '+$guard+' failed')};if((Get-Item -LiteralPath $file -Force).Length -ne $pin.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $pin.sha256){throw 'Original installed resource changed'}}
$archivePins=@($b.files|Where-Object {$_.path -ceq 'resources/app.asar'})
if($archivePins.Count -ne 1 -or $archivePins[0].bytes -lt 1){throw 'Exact original dependency archive required'}
$dependencies=[Text.UTF8Encoding]::new($false).GetBytes((([ordered]@{kind='aglit-windows-original-dependencies-v1';path='resources/app.asar';bytes=[long]$archivePins[0].bytes;sha256=[string]$archivePins[0].sha256})|ConvertTo-Json -Compress))
$envelope=$r.envelope
if($envelope.kind -cne 'aglit-windows-dev-native-envelope-v1' -or $envelope.electronVersion -cne $r.electronVersion -or $envelope.nodeModuleVersion -cne $r.nodeModuleVersion -or $envelope.executable -cne 'electron.exe' -or $envelope.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $envelope.bytes -lt 65536 -or $envelope.bytes -gt 1GB -or @($envelope.files).Count -lt 5 -or @($envelope.files).Count -gt 1000){throw 'Actual registered native Dev envelope required'}
$envelopeFile=Join-Path $profile ('development\incoming-native-'+$envelope.sha256+'.zip');[AglitPrivateGuestFile]::Verify($envelopeFile,$sid.Value,$true)
if((Get-Item -LiteralPath $envelopeFile -Force).Length -ne $envelope.bytes -or (Get-FileHash -LiteralPath $envelopeFile -Algorithm SHA256).Hash.ToLowerInvariant() -cne $envelope.sha256){throw 'Transferred native Dev envelope differs'}
$rows=@();$names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$total=0L
foreach($row in @($envelope.files)){Relative $row.path;if((@($row.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256' -or !$names.Add($row.path) -or $row.bytes -lt 1 -or $row.bytes -gt 512MB -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$' -or ($row.path.Contains('/') -and !$row.path.StartsWith('locales/') -and $row.path -cne 'resources/default_app.asar')){throw 'Closed native Dev envelope pin required'};$rows+=[ordered]@{path=[string]$row.path;bytes=[long]$row.bytes;sha256=[string]$row.sha256};$total+=[long]$row.bytes}
if($total -gt 2GB -or !$names.Contains($envelope.executable)){throw 'Complete registered native Dev envelope required'}
$executable=@($rows|Where-Object {$_.path -ceq $envelope.executable});if($executable.Count -ne 1){throw 'Original registered native executable required'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($envelopeFile);$entries=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
foreach($entryFile in $zip.Entries){Relative $entryFile.FullName;if(!$names.Contains($entryFile.FullName) -or $entries.ContainsKey($entryFile.FullName)){throw 'Unexpected native envelope member'};$entries.Add($entryFile.FullName,$entryFile)};if($entries.Count -ne $rows.Count){throw 'Incomplete native envelope'}
$nativeFingerprint=HashBytes ([Text.UTF8Encoding]::new($false).GetBytes($b.baselineFingerprint+[char]0+$envelope.sha256+[char]0+$r.loader.sha256))
$package=[Text.UTF8Encoding]::new($false).GetBytes('{"name":"aglit-original-windows-development","version":"1.0.0","main":"index.cjs"}')
$rows+=[ordered]@{path='resources/app/index.cjs';bytes=$entry.Length;sha256=$r.loader.sha256},[ordered]@{path='resources/app/package.json';bytes=$package.Length;sha256=(HashBytes $package)}
$rows+=[ordered]@{path='resources/original-dependencies.json';bytes=$dependencies.Length;sha256=(HashBytes $dependencies)}
$rows=@($rows|Sort-Object -Property path -CaseSensitive)
$shell=[ordered]@{kind='aglit-windows-desktop-source-shell-v1';baselineFingerprint=$nativeFingerprint;electronVersion=$r.electronVersion;nodeModuleVersion=$r.nodeModuleVersion;arch='x64';executableSha256=$executable[0].sha256;files=$rows}
$shellBytes=[Text.UTF8Encoding]::new($false).GetBytes(($shell|ConvertTo-Json -Depth 8 -Compress))
$base=Join-Path $profile 'development';Directory $base $true;$base=Join-Path $base 'native-shell';Directory $base $true;$target=Join-Path $base $nativeFingerprint
function VerifyShell([string]$root){
 Directory $root $false;$descriptor=Join-Path $root 'shell.json';[AglitPrivateGuestFile]::Verify($descriptor,$sid.Value,$false)
 if([Convert]::ToBase64String([IO.File]::ReadAllBytes($descriptor)) -cne [Convert]::ToBase64String($shellBytes)){throw 'Existing original shell differs; preserved'}
 $expected=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$allowedDirs=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);[void]$expected.Add('shell.json')
 foreach($row in $rows){[void]$expected.Add($row.path);$d=[IO.Path]::GetDirectoryName($row.path.Replace('/','\'));while($d){[void]$allowedDirs.Add($d.Replace('\','/'));$d=[IO.Path]::GetDirectoryName($d)}}
 $stack=[Collections.Generic.Stack[string]]::new();$stack.Push($root);while($stack.Count){$d=$stack.Pop();Directory $d $false;$items=@(Get-ChildItem -LiteralPath $d -Force|Select-Object -First ($rows.Count+2));if($items.Count -gt $rows.Count+1){throw 'Bounded original shell required'};foreach($item in $items){$relative=$item.FullName.Substring($root.Length+1).Replace('\','/');if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original shell aliases are unavailable'};if($item.PSIsContainer){if(!$allowedDirs.Contains($relative)){throw 'Unexpected native shell directory'};$stack.Push($item.FullName)}elseif(!$expected.Remove($relative)){throw 'Unexpected native shell file'}}};if($expected.Count){throw 'Incomplete native shell'}
 foreach($row in $rows){$file=Join-Path $root $row.path.Replace('/','\');[AglitPrivateGuestFile]::Verify($file,$sid.Value,$false);$item=Get-Item -LiteralPath $file -Force;if($item.Length -ne $row.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $row.sha256){throw 'Original native shell changed'}}
}
if(Test-Path -LiteralPath $target){VerifyShell $target}else{
 $incoming=Join-Path $base ($nativeFingerprint+'.incoming-'+[guid]::NewGuid().ToString());Directory $incoming $true
 try{
  foreach($row in $rows){$file=Join-Path $incoming $row.path.Replace('/','\');$d=$incoming;foreach($part in @($row.path.Split('/')|Select-Object -SkipLast 1)){$d=Join-Path $d $part;Directory $d $true}
   if($row.path -ceq 'resources/app/index.cjs'){WritePrivate $file $entry}elseif($row.path -ceq 'resources/app/package.json'){WritePrivate $file $package}elseif($row.path -ceq 'resources/original-dependencies.json'){WritePrivate $file $dependencies}else{
    $entryFile=$entries[$row.path];if($entryFile.Length -ne $row.bytes){throw 'Native envelope length differs'};$stream=$entryFile.Open();try{$bytes=New-Object byte[] ([int]$row.bytes);$at=0;while($at -lt $bytes.Length){$count=$stream.Read($bytes,$at,$bytes.Length-$at);if($count -le 0){throw 'Complete native envelope required'};$at+=$count};if($stream.ReadByte() -ne -1 -or (HashBytes $bytes) -cne $row.sha256){throw 'Native Dev envelope hash differs'};WritePrivate $file $bytes}finally{$stream.Dispose()}
   }
  }
  WritePrivate (Join-Path $incoming 'shell.json') $shellBytes
  [IO.Directory]::Move($incoming,$target);VerifyShell $target
 }catch{if(Test-Path -LiteralPath $incoming){Remove-Item -LiteralPath $incoming -Recurse -Force};throw}
}
$zip.Dispose()
@{kind='aglit-windows-desktop-source-shell-ready-v1';shell=@{baselineFingerprint=$nativeFingerprint;electronVersion=$r.electronVersion;nodeModuleVersion=$r.nodeModuleVersion;arch='x64';executableSha256=$executable[0].sha256};shellSha256=(HashBytes $shellBytes);launcher=(Join-Path $target $envelope.executable)}|ConvertTo-Json -Depth 5 -Compress
`;
