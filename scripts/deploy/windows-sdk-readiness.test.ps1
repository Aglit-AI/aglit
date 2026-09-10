param(
  [Parameter(Mandatory = $true)][string]$RuntimeRoot,
  [Parameter(Mandatory = $true)][string]$NodeModulesRoot,
  [Parameter(Mandatory = $true)][string]$UserDataRoot,
  [Parameter(Mandatory = $true)][string]$RejectedHttpBaseUrl
)
$ErrorActionPreference = 'Stop'
$parseErrors = $null
$tokens = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'), [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($functionName in @('Invoke-ManagedWindowsReadinessProbe', 'Assert-ManagedWindowsSdkDiscoveryReadiness')) {
  $function = $ast.Find({ param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName
  }, $true)
  if (-not $function) { throw "Readiness function missing: $functionName" }
  . ([scriptblock]::Create($function.Extent.Text))
}
Assert-ManagedWindowsSdkDiscoveryReadiness -RuntimeRoot $RuntimeRoot -NodeModulesRoot $NodeModulesRoot -UserDataRoot $UserDataRoot
Write-Output 'PASS authenticated packaged SDK discovery using published configuration'
$fixture = Join-Path $env:TEMP ('aglit-sdk-readiness-gate-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path (Join-Path $fixture 'ipc') -Force | Out-Null
  $config = Get-Content -Raw (Join-Path $UserDataRoot 'ipc\sdk-ipc.json') | ConvertFrom-Json
  foreach ($invalidUrl in @(
    $RejectedHttpBaseUrl,
    'https://127.0.0.1:49117/',
    'http://user@127.0.0.1:49117/',
    'http://127.0.0.1:49117/path',
    'http://127.0.0.1:49117/?query=1',
    'http://127.0.0.1:49117/#fragment',
    'http://127.0.0.1/'
  )) {
    $config.httpBaseUrl = $invalidUrl
    [IO.File]::WriteAllText((Join-Path $fixture 'ipc\sdk-ipc.json'), ($config | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
    $rejected = $false
    try { Assert-ManagedWindowsSdkDiscoveryReadiness -RuntimeRoot $RuntimeRoot -NodeModulesRoot $NodeModulesRoot -UserDataRoot $fixture } catch { $rejected = $true }
    if (-not $rejected) { throw 'Incorrect published endpoint was accepted by SDK readiness' }
  }
  Write-Output 'PASS incorrect published endpoint and invalid URL forms rejected without fallback success'
} finally {
  if (Test-Path $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
