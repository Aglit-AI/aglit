$ErrorActionPreference = 'Stop'
$installer = Get-Content -Raw (Join-Path $PSScriptRoot 'install-managed-windows-app.ps1')
$start = $installer.IndexOf('  # All destructive legacy payload helpers')
$apply = $installer.IndexOf('  if (-not (Test-Path -LiteralPath $appResourcesDir)) {', $start)
$publish = $installer.IndexOf('    # Validation above must finish', $apply)
$end = $installer.IndexOf('  $guestStepStartedAt = Get-Date', $publish)
if ($start -lt 0 -or $apply -lt 0 -or $publish -lt 0 -or $end -lt 0) { throw 'Installer transaction boundaries missing' }
$setup = $installer.Substring($start, $apply - $start)
$commit = $installer.Substring($publish, $end - $publish)

# Exercise the production transaction, replacing only the Windows copy command and
# the payload application/readiness block with deterministic fault injections.
function robocopy.exe {
  param($Source, $Destination)
  Get-ChildItem -LiteralPath $Source -Force | Copy-Item -Destination $Destination -Recurse -Force
  $global:LASTEXITCODE = 0
}
function Publish-ManagedWindowsLegacySdkEndpoint { param($RuntimeRoot, $NodeModulesRoot, $UserDataRoot) }
function Stop-ManagedAglitRuntime {}
function Start-ScheduledTask { param($TaskName) }
$fixture = Join-Path ([System.IO.Path]::GetTempPath()) ('aglit-resources-transaction-' + [guid]::NewGuid().ToString('N'))
try {
  foreach ($scenario in @('validation-failure', 'publish-failure', 'success')) {
    $caseRoot = Join-Path $fixture $scenario
    $appRoot = $caseRoot
    $generationBaselineRoot = $caseRoot
    $appResourcesDir = Join-Path $caseRoot 'resources'
    $appRuntimeRoot = Join-Path $appResourcesDir 'app.asar.unpacked'
    $destUnpackedDistElectron = Join-Path $appRuntimeRoot 'dist-electron'
    $destPath = Join-Path $appResourcesDir 'app.asar'
    New-Item -ItemType Directory -Path $destUnpackedDistElectron -Force | Out-Null
    Set-Content -LiteralPath $destPath -Value 'original'
    $livePath = $destPath
    $payload = 'Set-Content -LiteralPath $destPath -Value "replacement"' + "`n"
    if ($scenario -eq 'validation-failure') { $payload += 'throw "injected readiness failure"' + "`n" }
    if ($scenario -eq 'publish-failure') { $payload += 'Remove-Item -LiteralPath $stagedResourcesDir -Recurse -Force' + "`n" }
    $resourcesInstallLock = [System.IO.File]::Open(
      "$appResourcesDir.managed-install.lock",
      [System.IO.FileMode]::OpenOrCreate,
      [System.IO.FileAccess]::ReadWrite,
      [System.IO.FileShare]::None
    )
    $failed = $false
    $failure = $null
    try { . ([scriptblock]::Create($setup + $payload + $commit)) } catch { $failed = $true; $failure = $_ }
    if ($scenario -eq 'success') {
      if ($failed) { throw "Successful publish unexpectedly failed: $($failure.Exception.Message) $($failure.ScriptStackTrace)" }
      if ((Get-Content -Raw $livePath).Trim() -ne 'replacement') { throw 'Replacement was not published' }
      if ((Get-Content -Raw (Join-Path $previousResourcesDir 'app.asar')).Trim() -ne 'original') { throw 'Previous resources not retained' }
    } else {
      if (-not $failed) { throw "$scenario did not fail closed" }
      if ((Get-Content -Raw $livePath).Trim() -ne 'original') { throw "$scenario damaged live resources" }
    }
    # Successful publication keeps ownership through readiness; failed publication releases it.
    if ($scenario -eq 'success') {
      $lockWasHeld = $false
      try {
        $competingLock = [System.IO.File]::Open("$appResourcesDir.managed-install.lock", 'Open', 'ReadWrite', 'None')
        $competingLock.Dispose()
      } catch { $lockWasHeld = $true }
      if (-not $lockWasHeld) { throw 'Publication released ownership before readiness' }
      $resourcesInstallLock.Dispose()
    }
    # The finally block must restore routing and release the exclusive lock on failure too.
    if ($destPath -ne $livePath) { throw "$scenario did not restore live paths" }
    $lock = [System.IO.File]::Open("$appResourcesDir.managed-install.lock", 'Open', 'ReadWrite', 'None')
    $lock.Dispose()
    Write-Output "PASS $scenario"
  }
} finally {
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
