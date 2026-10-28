import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsDevelopmentGuestOwner} from './customer-windows-development-software';
/** Fixed original-guest transaction. Only the native Dev Host may supply its
 * compiled immutable entry. No public installer or production app is modified. */
export const customerWindowsDevelopmentShellProgram=customerWindowsPrivateFilePrelude+customerWindowsDevelopmentGuestOwner+String.raw`
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'baseline,electronVersion,loader,nodeModuleVersion,owner'){throw 'Closed development shell request required'}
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
foreach($pin in @($b.files)){Relative $pin.path;if((@($pin.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256' -or !$originalNames.Add($pin.path) -or $pin.bytes -lt 0 -or $pin.bytes -gt 8GB -or $pin.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Original baseline closure required'};$file=Join-Path $application $pin.path.Replace('/','\');[AglitPrivateGuestFile]::Verify($file,$sid.Value,$true);if((Get-Item -LiteralPath $file -Force).Length -ne $pin.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $pin.sha256){throw 'Original installed resource changed'}}
$rows=@();$names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$total=0L
foreach($row in @($b.files)){
 Relative $row.path
 if($row.path.StartsWith('resources/')){continue}
 if((@($row.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256' -or !$names.Add($row.path) -or $row.bytes -lt 1 -or $row.bytes -gt 512MB -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed original native shell pin required'}
 if($row.path.Contains('/') -and !$row.path.StartsWith('locales/')){throw 'Unexpected native shell subtree'}
 $rows+=[ordered]@{path=[string]$row.path;bytes=[long]$row.bytes;sha256=[string]$row.sha256};$total+=[long]$row.bytes
}
if($rows.Count -lt 5 -or $rows.Count -gt 4000 -or $total -gt 2GB -or !$names.Contains($b.launcher)){throw 'Complete original native envelope required'}
$executable=@($rows|Where-Object {$_.path -ceq $b.launcher});if($executable.Count -ne 1){throw 'Original admitted executable required'}
$package=[Text.UTF8Encoding]::new($false).GetBytes('{"name":"aglit-original-windows-development","version":"1.0.0","main":"index.cjs"}')
$rows+=[ordered]@{path='resources/app/index.cjs';bytes=$entry.Length;sha256=$r.loader.sha256},[ordered]@{path='resources/app/package.json';bytes=$package.Length;sha256=(HashBytes $package)}
$rows=@($rows|Sort-Object -Property path -CaseSensitive)
$shell=[ordered]@{kind='aglit-windows-desktop-source-shell-v1';baselineFingerprint=$b.baselineFingerprint;electronVersion=$r.electronVersion;nodeModuleVersion=$r.nodeModuleVersion;arch='x64';executableSha256=$executable[0].sha256;files=$rows}
$shellBytes=[Text.UTF8Encoding]::new($false).GetBytes(($shell|ConvertTo-Json -Depth 8 -Compress))
$base=Join-Path $profile 'development';Directory $base $true;$base=Join-Path $base 'native-shell';Directory $base $true;$target=Join-Path $base $b.baselineFingerprint
function VerifyShell([string]$root){
 Directory $root $false;$descriptor=Join-Path $root 'shell.json';[AglitPrivateGuestFile]::Verify($descriptor,$sid.Value,$false)
 if([Convert]::ToBase64String([IO.File]::ReadAllBytes($descriptor)) -cne [Convert]::ToBase64String($shellBytes)){throw 'Existing original shell differs; preserved'}
 $expected=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$allowedDirs=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);[void]$expected.Add('shell.json')
 foreach($row in $rows){[void]$expected.Add($row.path);$d=[IO.Path]::GetDirectoryName($row.path.Replace('/','\'));while($d){[void]$allowedDirs.Add($d.Replace('\','/'));$d=[IO.Path]::GetDirectoryName($d)}}
 $stack=[Collections.Generic.Stack[string]]::new();$stack.Push($root);while($stack.Count){$d=$stack.Pop();Directory $d $false;$items=@(Get-ChildItem -LiteralPath $d -Force|Select-Object -First ($rows.Count+2));if($items.Count -gt $rows.Count+1){throw 'Bounded original shell required'};foreach($item in $items){$relative=$item.FullName.Substring($root.Length+1).Replace('\','/');if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original shell aliases are unavailable'};if($item.PSIsContainer){if(!$allowedDirs.Contains($relative)){throw 'Unexpected native shell directory'};$stack.Push($item.FullName)}elseif(!$expected.Remove($relative)){throw 'Unexpected native shell file'}}};if($expected.Count){throw 'Incomplete native shell'}
 foreach($row in $rows){$file=Join-Path $root $row.path.Replace('/','\');[AglitPrivateGuestFile]::Verify($file,$sid.Value,$false);$item=Get-Item -LiteralPath $file -Force;if($item.Length -ne $row.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $row.sha256){throw 'Original native shell changed'}}
}
if(Test-Path -LiteralPath $target){VerifyShell $target}else{
 $incoming=Join-Path $base ($b.baselineFingerprint+'.incoming-'+[guid]::NewGuid().ToString());Directory $incoming $true
 try{
  foreach($row in $rows){$file=Join-Path $incoming $row.path.Replace('/','\');$d=$incoming;foreach($part in @($row.path.Split('/')|Select-Object -SkipLast 1)){$d=Join-Path $d $part;Directory $d $true}
   if($row.path -ceq 'resources/app/index.cjs'){WritePrivate $file $entry}elseif($row.path -ceq 'resources/app/package.json'){WritePrivate $file $package}else{
    $source=Join-Path $application $row.path.Replace('/','\');[AglitPrivateGuestFile]::Verify($source,$sid.Value,$true)
    $stream=[IO.File]::Open($source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{if($stream.Length -ne $row.bytes){throw 'Original native bytes changed'};$bytes=New-Object byte[] ([int]$stream.Length);$at=0;while($at -lt $bytes.Length){$count=$stream.Read($bytes,$at,$bytes.Length-$at);if($count -le 0){throw 'Complete native envelope required'};$at+=$count};if((HashBytes $bytes) -cne $row.sha256){throw 'Original native byte hash changed'};WritePrivate $file $bytes}finally{$stream.Dispose()}
   }
  }
  WritePrivate (Join-Path $incoming 'shell.json') $shellBytes
  [IO.Directory]::Move($incoming,$target);VerifyShell $target
 }catch{if(Test-Path -LiteralPath $incoming){Remove-Item -LiteralPath $incoming -Recurse -Force};throw}
}
@{kind='aglit-windows-desktop-source-shell-ready-v1';shell=@{baselineFingerprint=$b.baselineFingerprint;electronVersion=$r.electronVersion;nodeModuleVersion=$r.nodeModuleVersion;arch='x64';executableSha256=$executable[0].sha256};shellSha256=(HashBytes $shellBytes);launcher=(Join-Path $target $b.launcher)}|ConvertTo-Json -Depth 5 -Compress
`;
