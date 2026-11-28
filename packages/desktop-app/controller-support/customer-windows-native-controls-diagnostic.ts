import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';

/** Read only original guest metadata. Never export bridge secrets or Chrome content. */
export const customerWindowsNativeControlsDiagnostic=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original enrolled guest required'}
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $root 'profile'
$markerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($markerFile,$sid,$false)
$marker=Get-Content -LiteralPath $markerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$key -cne $r.owner.$key){throw 'Original native controls enrollment required'}}
function ReadBounded([string]$file,[int]$limit){
 if(!(Test-Path -LiteralPath $file -PathType Leaf)){return $null}
 [AglitPrivateGuestFile]::Verify($file,$sid,$true)
 $item=Get-Item -LiteralPath $file -Force;if($item.Length -gt $limit){throw 'Bounded native metadata required'}
 return [IO.File]::ReadAllText($file)
}
$profiles=@($profile);$generations=Join-Path $profile 'deploy\electron-profiles'
if(Test-Path -LiteralPath $generations -PathType Container){
 $item=Get-Item -LiteralPath $generations -Force;if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Get-Acl -LiteralPath $generations).GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original native profile directory required'}
 $profiles+=@(Get-ChildItem -LiteralPath $generations -Directory|Where-Object{$_.Name -cmatch '^[A-Za-z0-9_-]{1,128}$'}|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First 3|ForEach-Object{$_.FullName})
}
$observations=@();$slot=0
foreach($candidate in $profiles){
 $extension=Join-Path $candidate 'deploy\chrome-extension-managed';$metadataText=ReadBounded (Join-Path $extension 'metadata.json') 65536
 $metadata=if($metadataText){$metadataText|ConvertFrom-Json}else{$null}
 $configText=ReadBounded (Join-Path $candidate 'ipc\desktop-webauthn.json') 65536
 $config=if($configText){$configText|ConvertFrom-Json}else{$null}
 $helper=ReadBounded (Join-Path $candidate 'webauthn-proxy\native-host.cjs') 524288
 $entry=@{slot=$slot;metadataPresent=[bool]$metadata;configPresent=[bool]$config;helperPresent=[bool]$helper;helperFocusProtocol=([bool]$helper -and $helper.Contains('focusProtocol'));extensionVersion=$null;extensionId=$null;bridgePid=$null}
 if($metadata.version -is [string] -and $metadata.version -cmatch '^\d+(\.\d+){2,3}$'){$entry.extensionVersion=$metadata.version}
 if($metadata.extensionId -is [string] -and $metadata.extensionId -cmatch '^[a-p]{32}$'){$entry.extensionId=$metadata.extensionId}
 if($config.pid -is [int] -and $config.pid -gt 0){$entry.bridgePid=$config.pid}
 $observations+=$entry;$slot++
}
$chromeRoot=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Google\Chrome\User Data'
$chrome=@();$extensionId='iofbnhmcehcinljmjnjgmneadmpjchag'
foreach($leaf in @('Default','Profile 1','Profile 2')){
 $file=Join-Path (Join-Path $chromeRoot $leaf) 'Preferences';$text=$null
 if(Test-Path -LiteralPath $file -PathType Leaf){$item=Get-Item -LiteralPath $file -Force;if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink' -or $item.Length -gt 16777216 -or (Get-Acl -LiteralPath $file).GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original bounded Chrome metadata required'};$text=[IO.File]::ReadAllText($file)}
 if(!$text){continue};$preferences=$text|ConvertFrom-Json;$entry=$preferences.extensions.settings.$extensionId
 $chrome+=@{profile=$leaf;extensionPresent=[bool]$entry;enabled=($entry.state -eq 1);version=if($entry.manifest.version -is [string] -and $entry.manifest.version -cmatch '^\d+(\.\d+){2,3}$'){$entry.manifest.version}else{$null}}
}
$processes=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='node.exe' OR Name='Aglit AI.exe'"|Where-Object{$_.ExecutablePath -and ($_.ExecutablePath.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or $_.Name -ceq 'chrome.exe')}|Select-Object -First 24 Name,ProcessId,ParentProcessId,SessionId)
@{kind='aglit-development-native-controls-v1';profiles=$observations;chrome=$chrome;processes=$processes}|ConvertTo-Json -Compress -Depth 5
`;
