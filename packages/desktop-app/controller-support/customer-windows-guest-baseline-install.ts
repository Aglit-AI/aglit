import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import fs from 'node:fs';
import path from 'node:path';
import {selectedCustomerGuestRelease,openSelectedCustomerGuestArchive} from './customer-guest-release';
import { isCustomerHostRuntime } from './customer-host-runtime';
import { parseCustomerWindowsGuestBaseline, windowsBaselineEmptyFilePaths, type CustomerWindowsGuestBaseline } from '../../host-setup-shared/src/contracts/customer-windows-guest-baseline-contract';

export function installedCustomerWindowsGuestBaseline():CustomerWindowsGuestBaseline {
  if(process.platform!=='win32'||!isCustomerHostRuntime())throw Error('Installed Windows VM controller required');
  const selected=selectedCustomerGuestRelease('win32');
  if(selected)return parseCustomerWindowsGuestBaseline(selected.release.baseline);
  const file=path.join(process.resourcesPath,'customer-windows-guest-baseline.json'),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const stamp=(st:fs.Stats)=>[st.dev,st.ino,st.nlink,st.size,st.mtimeMs,st.ctimeMs].join(':');
  try {const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size<1||st.size>3*1024**2||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Actual reviewed Windows baseline descriptor required');
    const value=parseCustomerWindowsGuestBaseline(JSON.parse(fs.readFileSync(fd,'utf8')));
    if(stamp(st)!==stamp(fs.fstatSync(fd))||stamp(st)!==stamp(fs.lstatSync(file)))throw Error('Installed Windows baseline descriptor changed');return value;
  }finally{fs.closeSync(fd);}
}

/** Native fixed private staging for independently signed releases. Legacy packages
 * retain their exact packaged archive until migrated; no new guest payload is bundled. */
export function customerWindowsGuestArchivePath():string {
 const selected=selectedCustomerGuestRelease('win32');
 if(!selected)return path.win32.join(process.resourcesPath,'customer-windows-guest-baseline.zip');
 const source=openSelectedCustomerGuestArchive(selected.stagedArchive,selected.release.baseline.bytes);
 try{source.assertCurrent();return selected.stagedArchive;}finally{source.close();}
}

/** Guest-only immutable archive acquisition. No host software or account is copied. */
function windowsInstallBaselineProgram(development:boolean):string { return customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cnotin @('baseline,owner','archivePath,baseline,owner')){throw 'Closed native baseline request required'}
$b=$r.baseline
$development=${development?'$true':'$false'}
if($development -and !$r.archivePath){throw 'Transferred local development archive required'}
$baselineKeys=if($development){'arch,baselineFingerprint,bytes,codexBinary,codexSha256,fastGitUpdates,files,kind,launcher,platform,sha256,sourceCommit,supervisor,version'}elseif($b.kind -ceq 'aglit-customer-windows-native-archive-v2'){'arch,baselineFingerprint,bytes,codexBinary,codexSha256,fastGitUpdates,files,kind,launcher,platform,sha256,signingPolicy,sourceCommit,supervisor,url,version'}else{'arch,baselineFingerprint,bytes,codexBinary,codexSha256,fastGitUpdates,files,gitBinary,gitSha256,kind,launcher,platform,runtimeReleaseFeedUrl,runtimeReleaseKeyId,runtimeReleasePublicKey,sha256,signingPolicy,sourceCommit,supervisor,url,version'}
if((@($b.PSObject.Properties.Name|Sort-Object)-join ',') -cne $baselineKeys -or $(if($development){$b.kind -cne 'aglit-development-windows-guest-v1'}else{$b.kind -cnotin @('aglit-customer-windows-native-baseline-v1','aglit-customer-windows-native-archive-v2')}) -or $b.platform -cne 'win32' -or $b.arch -cne 'x64' -or (!$development -and $b.signingPolicy -cne 'unsigned-user-accepted') -or $b.fastGitUpdates -isnot [bool] -or $b.fastGitUpdates){throw 'Closed native baseline required'}
if($b.bytes -lt 65536 -or $b.bytes -gt 8GB -or $b.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $b.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $b.version -notmatch '^\d+\.\d+\.\d+$' -or (!$development -and $b.url -cnotmatch '^https://github\.com/[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+/releases/download/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\.zip$') -or $b.launcher -cne 'Aglit AI.exe' -or $b.supervisor -cne 'resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js'){throw 'Pinned public Windows native baseline required'}
function Relative($name){if($name -isnot [string] -or $name.Length -gt 512 -or !$name -or $name -match '[\\:\x00-\x1f\x7f<>"|?*]'){throw 'Canonical archive leaf required'};foreach($part in $name.Split('/')){if(!$part -or $part -in @('.','..') -or $part -match '[. ]$' -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)'){throw 'Canonical archive component required'}}}
$expected=New-Object 'Collections.Generic.Dictionary[string,object]' ([StringComparer]::OrdinalIgnoreCase)
$directories=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$total=0L
$emptyPaths=@(${[...windowsBaselineEmptyFilePaths,...(development?['resources/workspaces/.keep']:[])].map(file=>"'"+file+"'").join(',')})
foreach($row in @($b.files)){
 if((@($row.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256'){throw 'Closed archive file pin required'};Relative $row.path
 if($expected.ContainsKey($row.path) -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $row.bytes -lt 0 -or $row.bytes -gt 8GB -or $row.bytes -eq 0 -and ($row.path -cnotin $emptyPaths -or $row.sha256 -cne 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')){throw 'Actual native file pins required'}
 $expected.Add($row.path,$row);$total+=[long]$row.bytes;if($total -gt 16GB){throw 'Expansion budget exceeded'}
 $parent=[IO.Path]::GetDirectoryName($row.path.Replace('/','\'));while($parent){[void]$directories.Add($parent.Replace('\','/'));$parent=[IO.Path]::GetDirectoryName($parent)}
}
if($expected.Count -lt 13 -or $expected.Count -gt 20000){throw 'Bounded native baseline closure required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid.Value -cne $r.owner.guestSid){throw 'Original enrolled guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile';$application=Join-Path $parent 'application'
function PrivateDirectory($file){$st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or !$acl.AreAccessRulesProtected){throw 'Original private native directory required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Original private native directory required'}}}
foreach($file in @($parent,$profile,$application)){PrivateDirectory $file}
$marker=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($marker,$sid.Value,$true)
$owner=Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json
foreach($name in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$name -cne $r.owner.$name){throw 'Guest enrollment changed'}}
# The earlier exact copy plan reserves this original VM/source before any network or writes.
$copy=Get-Content -LiteralPath (Join-Path $profile 'application-copy.json') -Raw|ConvertFrom-Json
if($copy.installationId -cne $owner.installationId -or $copy.vmId -cne $owner.vmId -or $copy.guestSid -cne $sid.Value -or $copy.sourceCommit -cne $b.sourceCommit -or $copy.version -cne $b.version){throw 'Actual baseline copy reservation required'}
$archive=Join-Path $parent ('native-baseline-'+$b.sha256+'.zip')
function AdmitArchive([string]$file){
 [AglitPrivateGuestFile]::RepairBaselineOwner($parent,$file,$sid.Value,[long]$b.bytes,[string]$b.sha256)
 [AglitPrivateGuestFile]::Verify($file,$sid.Value,$true)
}
if($r.archivePath -and ($r.archivePath -isnot [string] -or $r.archivePath -cne $archive)){throw 'Original private archive destination required'}
if([AglitPrivateGuestFile]::Exists($archive)){AdmitArchive $archive}
elseif($r.archivePath){throw 'Transferred private archive unavailable'}
else{
 $partial=Join-Path $parent ('native-baseline-'+$b.sha256+'.partial')
 if([AglitPrivateGuestFile]::Exists($partial)){AdmitArchive $partial}
 else{
  # Adopt only exact public legacy bytes; preserve the old path for separately
  # coordinated retirement instead of renaming another reader's archive.
  $sourceArchive=$null;$candidates=@(Get-ChildItem -LiteralPath $parent -Filter 'native-baseline-*.zip' -File -Force|Select-Object -First 65)
  if($candidates.Count -gt 64){throw 'Bounded original archive inventory required'}
  foreach($candidate in $candidates){
   if($candidate.Name -cnotmatch '^native-baseline-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.zip$' -or $candidate.Length -ne $b.bytes -or ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint)){continue}
   try{AdmitArchive $candidate.FullName;$sourceArchive=$candidate.FullName;break}catch{continue}
  }
  $fileAcl=[Security.AccessControl.FileSecurity]::new();$fileAcl.SetOwner($sid);$fileAcl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$fileAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
  $output=[IO.FileStream]::new($partial,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,[IO.FileOptions]::WriteThrough,$fileAcl)
  try{
   if($sourceArchive){
    $sourceStream=[IO.File]::Open($sourceArchive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try{$buffer=New-Object byte[] 65536;$size=0L;$deadline=[DateTime]::UtcNow.AddMinutes(20);while(($count=$sourceStream.Read($buffer,0,$buffer.Length)) -gt 0){$size+=$count;if($size -gt $b.bytes -or [DateTime]::UtcNow -gt $deadline){throw 'Pinned archive copy budget exceeded'};$output.Write($buffer,0,$count)};if($size -ne $b.bytes){throw 'Actual baseline archive size differs'};$output.Flush($true)}finally{$sourceStream.Dispose()}
   }else{
 $url=[string]$b.url;$response=$null
 for($redirect=0;$redirect -le 4;$redirect++){
  $uri=[Uri]$url;if($uri.Scheme -cne 'https' -or !$uri.IsDefaultPort -or $uri.UserInfo -or $uri.Fragment -or $uri.Host -notin @('github.com','release-assets.githubusercontent.com','objects.githubusercontent.com')){throw 'Public GitHub archive transport required'}
  $request=[Net.HttpWebRequest]::CreateHttp($uri);$request.AllowAutoRedirect=$false;$request.UseDefaultCredentials=$false;$request.Credentials=$null;$request.Timeout=30000;$request.ReadWriteTimeout=30000;$request.Headers.Add('Accept-Encoding','identity')
  $response=$request.GetResponse();$status=[int]$response.StatusCode
  if($status -in @(301,302,303,307,308)){$next=$response.Headers['Location'];$response.Dispose();$response=$null;if(!$next -or $redirect -eq 4){throw 'Pinned archive redirect unavailable'};$url=([Uri]::new($uri,$next)).AbsoluteUri;continue};break
 }
 if(!$response -or [int]$response.StatusCode -ne 200 -or $response.ContentEncoding -and $response.ContentEncoding -cne 'identity' -or $response.ContentLength -ge 0 -and $response.ContentLength -ne $b.bytes){throw 'Actual pinned archive download required'}
 $downloadStream=$response.GetResponseStream();$buffer=New-Object byte[] 65536;$size=0L;$deadline=[DateTime]::UtcNow.AddMinutes(20)
 try{while(($count=$downloadStream.Read($buffer,0,$buffer.Length)) -gt 0){$size+=$count;if($size -gt $b.bytes -or [DateTime]::UtcNow -gt $deadline){throw 'Pinned archive download budget exceeded'};$output.Write($buffer,0,$count)}}finally{$downloadStream.Dispose();$response.Dispose()}
 if($size -ne $b.bytes){throw 'Actual baseline archive size differs'};$output.Flush($true)
   }
  }finally{$output.Dispose()}
  AdmitArchive $partial
 }
 [IO.File]::Move($partial,$archive)
 AdmitArchive $archive
}
if((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $b.sha256){throw 'Actual baseline archive checksum differs'}
Add-Type -AssemblyName System.IO.Compression
$zipFile=[IO.File]::Open($archive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
$zip=[IO.Compression.ZipArchive]::new($zipFile,[IO.Compression.ZipArchiveMode]::Read,$false)
try{
 if($zip.Entries.Count -gt 40000){throw 'Bounded archive entry closure required'}
 $seen=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
 $seenDirectories=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
 foreach($entry in $zip.Entries){$name=$entry.FullName.Replace('\','/');if($name.EndsWith('/')){$name=$name.TrimEnd('/');Relative $name;if(!$directories.Contains($name) -or !$seenDirectories.Add($name) -or $entry.Length -ne 0){throw 'Unexpected archive directory'};continue};Relative $name
  if(!$expected.ContainsKey($name) -or !$seen.Add($name) -or $entry.Length -ne $expected[$name].bytes -or (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000 -or ($entry.ExternalAttributes -band 0x400)){throw 'Unexpected archive native file'}
 }
 if($seen.Count -ne $expected.Count){throw 'Incomplete baseline archive'}
 foreach($entry in $zip.Entries){$name=$entry.FullName.Replace('\','/');if($name.EndsWith('/')){continue};$target=Join-Path $application ($name.Replace('/','\'))
  if(Test-Path -LiteralPath $target){$st=Get-Item -LiteralPath $target -Force;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -ne $entry.Length -or (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expected[$name].sha256){throw 'Existing baseline software preserved'};continue}
  $at=$application;$parts=$name.Split('/');for($i=0;$i -lt $parts.Length-1;$i++){$at=Join-Path $at $parts[$i];if(!(Test-Path -LiteralPath $at)){$directoryAcl=[Security.AccessControl.DirectorySecurity]::new();$directoryAcl.SetOwner($sid);$directoryAcl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$directoryAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};[void][IO.Directory]::CreateDirectory($at,$directoryAcl)};$st=Get-Item -LiteralPath $at -Force;if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original baseline directory required'}}
  $fileAcl=[Security.AccessControl.FileSecurity]::new();$fileAcl.SetOwner($sid);$fileAcl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$fileAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
  $source=$entry.Open();$dest=[IO.FileStream]::new($target,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,[IO.FileOptions]::WriteThrough,$fileAcl)
  try{$buffer=New-Object byte[] 65536;$written=0L;while(($count=$source.Read($buffer,0,$buffer.Length)) -gt 0){$written+=$count;if($written -gt $expected[$name].bytes){throw 'Native archive file expansion exceeded'};$dest.Write($buffer,0,$count)};if($written -ne $expected[$name].bytes){throw 'Actual extracted file size differs'};$dest.Flush()}finally{$dest.Dispose();$source.Dispose()}
  if((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expected[$name].sha256){throw 'Extracted native baseline bytes differ'}
 }
}finally{$zip.Dispose();$zipFile.Dispose()}
# Retain the exact archive and partials on failure; no broad cleanup or readiness claim.
[Console]::Write('installed')
`; }
export const customerWindowsInstallNativeBaseline=windowsInstallBaselineProgram(false);
/** Called only by the explicitly unpackaged development composition. */
export const customerWindowsInstallDevelopmentBaseline=()=>windowsInstallBaselineProgram(true);
