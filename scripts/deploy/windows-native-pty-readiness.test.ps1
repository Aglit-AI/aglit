param(
  [Parameter(Mandatory = $true)][string]$BaselineRuntimeRoot,
  [Parameter(Mandatory = $true)][string]$BaselineNodeModulesRoot
)
$ErrorActionPreference = 'Stop'
$installerPath = Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'
$parseErrors = $null
$tokens = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installerPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($functionName in @('Invoke-ManagedWindowsReadinessProbe', 'Assert-ManagedWindowsNativePtyReadiness')) {
  $function = $ast.Find({ param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName
  }, $true)
  if (-not $function) { throw "Readiness function missing: $functionName" }
  . ([scriptblock]::Create($function.Extent.Text))
}
$root = Join-Path $env:TEMP ('aglit-staged-pty-gate-' + [guid]::NewGuid().ToString('N'))
try {
  $runtime = Join-Path $root 'runtime'
  $modules = Join-Path $root 'node_modules'
  New-Item -ItemType Directory -Path $runtime,$modules -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $BaselineRuntimeRoot 'node.exe') -Destination $runtime
  Copy-Item -LiteralPath (Join-Path $BaselineNodeModulesRoot 'node-pty') -Destination $modules -Recurse
  Assert-ManagedWindowsNativePtyReadiness -RuntimeRoot $runtime -NodeModulesRoot $modules
  Write-Output 'PASS actual Windows staged native PTY spawn-output-exit'
  Remove-Item -LiteralPath (Join-Path $modules 'node-pty\lib\windowsPtyAgent.js') -Force
  $rejected = $false
  try { Assert-ManagedWindowsNativePtyReadiness -RuntimeRoot $runtime -NodeModulesRoot $modules } catch { $rejected = $true }
  if (-not $rejected) { throw 'Damaged staged PTY was accepted' }
  Write-Output 'PASS damaged staged PTY rejected'
  Set-Content -LiteralPath (Join-Path $modules 'node-pty\lib\index.js') -Value 'while (true) {}' -Encoding ASCII
  $watchdogRejected = $false
  try { Assert-ManagedWindowsNativePtyReadiness -RuntimeRoot $runtime -NodeModulesRoot $modules } catch {
    $watchdogRejected = $_.Exception.Message -like '*20-second process limit*'
  }
  if (-not $watchdogRejected) { throw 'Hung staged package did not hit the process watchdog' }
  $ownedProcesses = @(Get-CimInstance Win32_Process | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)
  })
  if ($ownedProcesses.Count) { throw 'Readiness watchdog left owned processes running' }
  Write-Output 'PASS hung staged PTY rejected and owned process tree exited'

} finally {
  if (Test-Path $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
