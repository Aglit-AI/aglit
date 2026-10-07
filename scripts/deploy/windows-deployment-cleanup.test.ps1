$ErrorActionPreference='Stop'
$helper=Join-Path $PSScriptRoot 'remove-managed-windows-deployments.ps1'
$root=Join-Path $env:TEMP ('aglit-cleanup-test-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root|Out-Null
$config=Join-Path $root 'sdk.json'
'{"token":"fixture-only"}'|Set-Content $config
function New-Bundle($container,$suffix) {
  $p=Join-Path $root ('.aglit-deploys\'+$container+'\deploy-20260921-010101-'+$suffix)
  New-Item -ItemType Directory -Path $p -Force|Out-Null
  Set-Content (Join-Path $p 'Aglit AI.exe') 'fixture'
  return $p
}
function global:Invoke-RestMethod {
  param($Uri,$Headers,$TimeoutSec)
  $global:cleanupFixturereads++
  if($global:cleanupFixturefailStatus){throw 'status unavailable'}
  if($global:cleanupFixturerace -and $global:cleanupFixturereads -ge 2){$global:cleanupFixturestatus.supervisor.process.appPath=Join-Path $global:cleanupFixturedead 'Aglit AI.exe'}
  return $global:cleanupFixturestatus
}
function global:Get-CimInstance { param($ClassName,$Filter,$ErrorAction) return @([pscustomobject]@{ExecutablePath=$global:cleanupFixtureprocessPath;CommandLine='fixture'}) }
try {
  $active=New-Bundle 'generations' 'aaaaaaaa'
  $rollback=New-Bundle 'generations' 'bbbbbbbb'
  $controller=New-Bundle 'controllers' 'cccccccc'
  $global:cleanupFixturedead=New-Bundle 'controllers' 'dddddddd'
  $owned=New-Bundle 'generations' 'eeeeeeee'
  $global:cleanupFixtureprocessPath=Join-Path $owned 'Aglit AI.exe'
  $global:cleanupFixturestatus=[pscustomobject]@{success=$true;supervisor=[pscustomobject]@{activeGenerationId='active';process=[pscustomobject]@{appPath=(Join-Path $controller 'Aglit AI.exe')};sessionPins=[pscustomobject]@{};generations=[pscustomobject]@{active=[pscustomobject]@{appPath=(Join-Path $active 'Aglit AI.exe');lastHealth=[pscustomobject]@{ok=$true}}}}}
  $global:cleanupFixturestatus.supervisor.generations | Add-Member -NotePropertyName retired -NotePropertyValue ([pscustomobject]@{appPath=(Join-Path $global:cleanupFixturedead 'Aglit AI.exe');status='stopped'})
  $rollbackExe=Join-Path $rollback 'Aglit AI.exe'
  $cutoff=(Get-Date).AddSeconds(1)
  $global:cleanupFixturereads=0;$global:cleanupFixturefailStatus=$true
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore $cutoff|Out-Null
  if(-not(Test-Path $global:cleanupFixturedead)){throw 'Deleted during status outage'}
  $global:cleanupFixturefailStatus=$false;$global:cleanupFixturerace=$true;$global:cleanupFixturereads=0
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore $cutoff|Out-Null
  if(-not(Test-Path $global:cleanupFixturedead)){throw 'Deleted newly owned bundle'}
  $global:cleanupFixturerace=$false;$global:cleanupFixturestatus.supervisor.process.appPath=Join-Path $controller 'Aglit AI.exe'
  $global:cleanupFixturestatus.supervisor.sessionPins | Add-Member -NotePropertyName 'fixture-session' -NotePropertyValue 'retired'
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore $cutoff|Out-Null
  if(-not(Test-Path $global:cleanupFixturedead)){throw 'Removed pinned terminal generation'}
  $global:cleanupFixturestatus.supervisor.sessionPins.PSObject.Properties.Remove('fixture-session')
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore $cutoff -DryRun|Out-Null
  if(-not(Test-Path $global:cleanupFixturedead)){throw 'Dry run deleted bundle'}
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore $cutoff|Out-Null
  if(Test-Path $global:cleanupFixturedead){& $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore $cutoff; throw 'Dead controller was not removed'}
  foreach($p in @($active,$rollback,$controller,$owned)){if(-not(Test-Path $p)){throw 'Removed protected bundle'}}
  # Packaged dependency paths regularly exceed the Win32 260-character limit.
  $longBundle=New-Bundle 'generations' '22222222'
  [AppContext]::SetSwitch('Switch.System.IO.UseLegacyPathHandling',$false)
  [AppContext]::SetSwitch('Switch.System.IO.BlockLongPaths',$false)
  $longPath='\\?\'+$longBundle+'\'+(('deep-directory-'*15))+'\nested'
  [IO.Directory]::CreateDirectory($longPath)|Out-Null
  [IO.File]::WriteAllText(($longPath+'\PersistentPowerShellInputBridge.js'),'fixture')
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore ((Get-Date).AddSeconds(1))|Out-Null
  if(Test-Path $longBundle){throw 'Long-path bundle was not removed'}
  # Reparse points never cause traversal into unrelated data.
  $linked=New-Bundle 'generations' 'ffffffff'
  $outside=Join-Path $root 'outside';New-Item -ItemType Directory $outside|Out-Null
  Set-Content (Join-Path $outside 'keep.txt') 'keep'
  New-Item -ItemType Junction -Path (Join-Path $linked 'linked') -Target $outside|Out-Null
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore ((Get-Date).AddSeconds(1))|Out-Null
  if(-not(Test-Path (Join-Path $outside 'keep.txt')) -or (Test-Path $linked)){throw 'Failed to remove bundle without following junction'}
  # Unknown and newly staged directories are not eligible.
  $unknown=Join-Path $root '.aglit-deploys\generations\user-files';New-Item -ItemType Directory $unknown|Out-Null
  $new=New-Bundle 'controllers' '11111111'
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore (Get-Date).AddDays(-1)|Out-Null
  if(-not(Test-Path $unknown) -or -not(Test-Path $new)){throw 'Removed unknown/new bundle'}

  # Real 8.3 aliases must protect a running provider's immutable bundle.
  $shortOwned=New-Bundle 'generations' '44444444'
  & fsutil.exe file setshortname $shortOwned LIVEBN~1 | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Could not create the owned 8.3 fixture alias'}
  $global:cleanupFixtureprocessPath=Join-Path ([Aglit.DeploymentTreeRemovalV2]::ShortPath($shortOwned)) 'Aglit AI.exe'
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore ((Get-Date).AddSeconds(1))|Out-Null
  if(-not(Test-Path (Join-Path $shortOwned 'Aglit AI.exe'))){throw 'Removed provider bundle referenced through an 8.3 alias'}
  $global:cleanupFixtureprocessPath=Join-Path $owned 'Aglit AI.exe'
  # Supervisor ownership may mix short and long path components.
  $statusOwned=New-Bundle 'generations' '77777777'
  & fsutil.exe file setshortname $statusOwned OWNER~1 | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Could not create the supervisor 8.3 fixture alias'}
  $mixedStatusPath=Join-Path (Join-Path (Split-Path $statusOwned) 'OWNER~1') 'Aglit AI.exe'
  $global:cleanupFixturestatus.supervisor.generations | Add-Member -NotePropertyName reserved -NotePropertyValue ([pscustomobject]@{appPath=$mixedStatusPath;status='ready'})
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore ((Get-Date).AddSeconds(1))|Out-Null
  if(-not(Test-Path (Join-Path $statusOwned 'Aglit AI.exe'))){throw 'Removed supervisor-owned bundle referenced through mixed 8.3 ancestors'}
  $global:cleanupFixturestatus.supervisor.generations.PSObject.Properties.Remove('reserved')
  # A lock discovered late in a bundle must preserve its earlier files too.
  $locked=New-Bundle 'generations' '55555555'
  $first=Join-Path $locked 'A-first.txt'
  $last=Join-Path $locked 'Z-locked.bin'
  Set-Content $first 'preserve';Set-Content $last 'locked'
  $handle=[IO.File]::Open($last,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
  try {
    $lockedResult = & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore ((Get-Date).AddSeconds(1)) | ConvertFrom-Json
    $blocked = @($lockedResult | Where-Object {[Aglit.DeploymentTreeRemovalV2]::LongPath([string]$_.path) -eq [Aglit.DeploymentTreeRemovalV2]::LongPath($locked)})
    if($blocked.Count -ne 1 -or $blocked[0].status -ne 'preserved' -or
       $blocked[0].reason -notlike '*Z-locked.bin*' -or $blocked[0].reason -notlike '*Win32 error: 32*') {throw 'Cleanup did not report the exact sharing violation'}
    if(-not(Test-Path $first) -or -not(Test-Path (Join-Path $locked 'Aglit AI.exe'))){throw 'Partially deleted a bundle with a locked dependency'}
  } finally {$handle.Dispose()}
  $embedded=New-Bundle 'generations' '66666666'
  $history=Join-Path $embedded '.codex-home\sessions\rollout-preserved.jsonl'
  New-Item -ItemType Directory -Path (Split-Path $history) -Force|Out-Null
  Set-Content $history 'provider history'
  & $helper -AppRoot $root -SdkConfigPath $config -RollbackAppPaths $rollbackExe -ObservedBefore ((Get-Date).AddSeconds(1))|Out-Null
  if(-not(Test-Path $history) -or -not(Test-Path (Join-Path $embedded 'Aglit AI.exe'))){throw 'Deleted embedded provider data'}

  'PASS cleanup removes dead bundles; protects active, rollback, running helpers, ownership changes, status outages, links, new and unknown directories; dry run is read-only'
} finally {
  Remove-Item $root -Recurse -Force
}
