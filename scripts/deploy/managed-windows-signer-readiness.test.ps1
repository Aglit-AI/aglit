$ErrorActionPreference = 'Stop'
# Exercise the installer block with isolated cmdlet mocks: no real services or ports change.
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install-managed-windows-app.ps1') -Raw
$start = $source.IndexOf('    $signerListener = Get-NetTCPConnection -LocalPort 49281')
$end = $source.IndexOf('    if ($signerListener) {', $start)
if ($start -lt 0 -or $end -lt 0) { throw 'Missing signer readiness block' }
$recovery = [scriptblock]::Create($source.Substring($start, $end - $start))
$runtimeUserName = 'User'
$script:starts = 0
$script:listening = $false
$script:owner = 'HOST\User'
$script:ready = $true
function Get-NetTCPConnection { if ($script:listening) { @{ OwningProcess = 42 } } }
function Get-ScheduledTask { @{ TaskName = 'AglitCandidateModelProxy'; Principal = @{ UserId = $script:owner } } }
function Start-ScheduledTask { $script:starts++; $script:listening = $true }
function Start-Sleep {}
function Invoke-WebRequest {
  @{ StatusCode = $(if ($script:ready) { 204 } else { 503 }); Headers = @{ 'x-aglit-model-gateway-preflight' = 'ready' } }
}
& $recovery
if ($script:starts -ne 1) { throw 'Missing signer was not recovered once' }
& $recovery
if ($script:starts -ne 1) { throw 'Healthy signer was restarted' }
$script:listening = $false
$script:owner = 'OtherUser'
$denied = $false
try { & $recovery } catch { $denied = $_.Exception.Message -like '*no existing runtime-user recovery task*' }
if (-not $denied -or $script:starts -ne 1) { throw 'Unrelated signer task was started' }
$script:owner = 'HOST\User'
$script:ready = $false
$denied = $false
try { & $recovery } catch { $denied = $_.Exception.Message -like '*failed authenticated gateway readiness*' }
if (-not $denied) { throw 'Unauthenticated recovered signer was accepted' }
'PASS: absent signer recovered, healthy preserved, wrong owner and failed gateway denied'
