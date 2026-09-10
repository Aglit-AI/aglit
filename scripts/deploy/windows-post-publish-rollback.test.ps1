$ErrorActionPreference = 'Stop'
$installerPath = Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'
$installer = Get-Content -Raw $installerPath
$parseErrors = $null
$tokens = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installerPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$function = $ast.Find({ param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Restore-ManagedWindowsPublishedResources'
}, $true)
if (-not $function) { throw 'Published resource rollback function missing' }
. ([scriptblock]::Create($function.Extent.Text))
function Publish-ManagedWindowsLegacySdkEndpoint { param($RuntimeRoot, $NodeModulesRoot, $UserDataRoot) }
function Stop-ManagedAglitRuntime { $script:stopCount++ }
function Start-ScheduledTask { param($TaskName)
  if ($TaskName -ne 'Aglit AI Prod Startup') { throw 'Unexpected restart target' }
  $script:startCount++
  if ($script:rejectRestart) { throw 'injected startup failure' }
}
# Execute the actual installer failure handler, including its preserved ErrorRecord
# and persisted result. Only app stop/start are replaced; filesystem moves are real.
$catchStart = $installer.IndexOf('    $originalInstallError = $_')
$catchEnd = $installer.IndexOf('  } finally {', $catchStart)
if ($catchStart -lt 0 -or $catchEnd -lt 0) { throw 'Installer recovery handler missing' }
$catchBody = $installer.Substring($catchStart, $catchEnd - $catchStart)
$fixture = Join-Path $env:TEMP ('aglit-post-publish-rollback-' + [guid]::NewGuid().ToString('N'))
try {
  foreach ($scenario in @('sdk', 'browser', 'interactive', 'health', 'restart-failure')) {
    $caseRoot = Join-Path $fixture $scenario
    $liveResourcesDir = Join-Path $caseRoot 'resources'
    $previousResourcesDir = "$liveResourcesDir.managed-previous-fixture"
    $failedResourcesDir = "$liveResourcesDir.managed-failed"
    New-Item -ItemType Directory -Path $liveResourcesDir,$previousResourcesDir,$failedResourcesDir -Force | Out-Null
    Set-Content (Join-Path $liveResourcesDir 'app.asar') 'bad candidate'
    Set-Content (Join-Path $previousResourcesDir 'app.asar') 'known baseline'
    Set-Content (Join-Path $failedResourcesDir 'obsolete-diagnostic') 'old failed candidate'
    $resourcesPublished = $true
    $script:stopCount = 0
    $script:startCount = 0
    $script:rejectRestart = $scenario -eq 'restart-failure'
    $resultPath = Join-Path $caseRoot 'result.json'
    $guestTimings = @()
    $exePath = Join-Path $caseRoot 'fixture.exe'
    $destPath = Join-Path $liveResourcesDir 'app.asar'
    $thrown = $null
    try {
      . ([scriptblock]::Create("try { throw 'injected $scenario readiness failure' } catch {`n" + $catchBody + "`n}")) | Out-Null
    } catch { $thrown = $_ }
    if ($null -eq $thrown -or $thrown.Exception.Message -ne "injected $scenario readiness failure") { throw 'Original readiness failure was lost' }
    if ((Get-Content -Raw $destPath).Trim() -ne 'known baseline') { throw 'Baseline was not restored' }
    if ((Get-Content -Raw (Join-Path $failedResourcesDir 'app.asar')).Trim() -ne 'bad candidate') { throw 'Failed candidate not preserved' }
    if (Test-Path (Join-Path $failedResourcesDir 'obsolete-diagnostic')) { throw 'Failed candidate diagnostics are not bounded' }
    if ($script:stopCount -ne 1 -or $script:startCount -ne 1) { throw 'Unexpected stop/restart attempts' }
    $result = Get-Content -Raw $resultPath | ConvertFrom-Json
    if ($result.status -ne 'failed' -or $result.healthReady -ne $false -or $result.error -ne "injected $scenario readiness failure") { throw 'Recovery changed deployment failure into success' }
    $expectedRecovery = if ($script:rejectRestart) { 'failed' } else { 'baseline-restored-sdk-ready' }
    if ($result.resourceRecovery.status -ne $expectedRecovery) { throw 'Recovery status incorrect' }
    Write-Output "PASS $scenario restores baseline and preserves original failure"
  }
} finally {
  if (Test-Path $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
