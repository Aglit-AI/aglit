param(
  [Parameter(Mandatory = $true)][string]$RuntimeRoot,
  [Parameter(Mandatory = $true)][string]$NodeModulesRoot,
  [Parameter(Mandatory = $true)][string]$UserDataRoot
)
$ErrorActionPreference = 'Stop'
$parseErrors = $null
$tokens = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'), [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($functionName in @('Invoke-ManagedWindowsReadinessProbe', 'Publish-ManagedWindowsLegacySdkEndpoint')) {
  $function = $ast.Find({ param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName
  }, $true)
  if (-not $function) { throw "Readiness function missing: $functionName" }
  . ([scriptblock]::Create($function.Extent.Text))
}
$fixture = Join-Path $env:TEMP ('aglit-sdk-publication-gate-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path (Join-Path $fixture 'ipc') -Force | Out-Null
  $config = Get-Content -Raw (Join-Path $UserDataRoot 'ipc\sdk-ipc.json') | ConvertFrom-Json
  $originalToken = $config.token
  $config.httpBaseUrl = 'http://127.0.0.1:49118'
  $config | Add-Member -NotePropertyName preservedFixture -NotePropertyValue 'keep socket and credential metadata'
  $fixtureConfig = Join-Path $fixture 'ipc\sdk-ipc.json'
  [IO.File]::WriteAllText($fixtureConfig, ($config | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
  Publish-ManagedWindowsLegacySdkEndpoint -RuntimeRoot $RuntimeRoot -NodeModulesRoot $NodeModulesRoot -UserDataRoot $fixture
  $published = Get-Content -Raw $fixtureConfig | ConvertFrom-Json
  if ($published.httpBaseUrl -ne 'http://127.0.0.1:49117') { throw 'Authenticated legacy endpoint was not published' }
  if ($published.token -ne $originalToken -or $published.preservedFixture -ne $config.preservedFixture) { throw 'Publication changed unrelated configuration' }
  Write-Output 'PASS authenticated legacy main publication repairs only HTTP discovery'
} finally {
  if (Test-Path $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
