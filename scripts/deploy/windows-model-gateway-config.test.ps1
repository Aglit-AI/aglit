$ErrorActionPreference = 'Stop'
$sourcePath = Join-Path $PSScriptRoot 'bootstrap-managed-windows-guest.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($sourcePath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | ForEach-Object { $_.Message } | Out-String) }
$guard = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Assert-DurableModelGateway' }, $true)
if (-not $guard) { throw 'Durable gateway guard missing' }
# Evaluate only the pure validation function, never the bootstrap script.
Invoke-Expression $guard.Extent.Text
Assert-DurableModelGateway 'https://console.aglit.ai'
Assert-DurableModelGateway 'https://console.aglit.ai/'
foreach ($url in @('', 'http://127.0.0.1:55347', 'http://172.21.160.1:55357', 'https://127.0.0.1', 'https://localhost', 'https://console.aglit.app', 'https://temporary.trycloudflare.com', 'https://console.aglit.ai:55347', 'https://user:password@console.aglit.ai', 'https://console.aglit.ai/path', 'https://console.aglit.ai/?route=temporary')) {
  $rejected = $false
  try { Assert-DurableModelGateway $url } catch { $rejected = $true }
  if (-not $rejected) { throw 'Unsafe gateway accepted' }
}
$source = [IO.File]::ReadAllText($sourcePath)
if ($source.IndexOf('if ($StartCandidateModelProxy) { Assert-DurableModelGateway') -gt $source.IndexOf('if ($DevelopmentToolchainOnly) {')) { throw 'Gateway validation must precede VM setup' }
if (-not $source.Contains("'`$env:MODEL_WORKER_BASE_URL = `$null'")) { throw 'Launcher must allow watched gateway configuration to reload' }
if ($source -match '\[IO.File\]::Replace\(\$configStage,\s*\$signerConfig,\s*\$null\)') { throw 'PowerShell 5 atomic replacement needs a backup path' }
Write-Output 'Windows gateway guard and bootstrap syntax passed; no bootstrap actions executed.'
