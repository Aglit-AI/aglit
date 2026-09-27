$ErrorActionPreference = 'Stop'
# Exercise the installer block with isolated cmdlet mocks: no real services or ports change.
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install-managed-windows-app.ps1') -Raw
$start = $source.IndexOf('    function Test-CurrentManagedSigner {')
$end = $source.IndexOf('    if ($signerListener) {', $start)
if ($start -lt 0 -or $end -lt 0) { throw 'Missing signer readiness block' }
$recovery = [scriptblock]::Create($source.Substring($start, $end - $start))
$runtimeUserName = 'User'
$managedDeviceId = 'test-device'
$codexProxyPath = 'test-signer.js'
$script:loadedHash = 'expected-hash'
$script:starts = 0
$script:listening = $false
$script:owner = 'HOST\User'
$script:ready = $true
function Get-NetTCPConnection { if ($script:listening) { @{ OwningProcess = 42 } } }
function Get-ScheduledTask { @{ TaskName = 'AglitCandidateModelProxy'; Principal = @{ UserId = $script:owner } } }
function Start-ScheduledTask { $script:starts++; $script:listening = $true }
function Start-Sleep {}
function Get-FileHash { @{ Hash = 'expected-hash' } }
function Invoke-RestMethod {
  @{ authenticatedPreflightVersion = 1; authMode = 'managed-device'; deviceId = 'test-device'; loadedSourceSha256 = $script:loadedHash }
}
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
$script:ready = $true
$script:listening = $false
$script:loadedHash = 'stale-hash'
$denied = $false
try { & $recovery } catch { $denied = $_.Exception.Message -like '*failed authenticated gateway readiness*' }
if (-not $denied) { throw 'Stale loaded signer was accepted despite updated disk files' }
'PASS: absent signer recovered, healthy preserved, wrong owner and failed gateway denied'

# Exercise stale legacy-process adoption and its denial boundaries.
$fullEnd = $source.IndexOf('    $currentUserPath', $start)
if ($fullEnd -lt 0) { $fullEnd = $source.Length }
$handoff = [scriptblock]::Create($source.Substring($start, $fullEnd - $start))
$runtimeProfileRoot = 'C:\Users\User'
$codexBinRoot = 'C:\Users\User\.aglit-ai\bin'
$codexProxyPath = $codexBinRoot + '\aglit-codex-signed-proxy.js'
$script:task = $null
$script:active = 0
$script:processOwner = 'User'
$script:stops = 0
$script:registrations = 0
function Get-ScheduledTask { $script:task }
function Get-CimInstance {
  @{ Name = 'node.exe'; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = ('node.exe "' + $codexProxyPath + '"') }
}
function Invoke-CimMethod {
  param($InputObject, $MethodName)
  if ($MethodName -eq 'Terminate') { $script:stops++; return @{ ReturnValue = 0 } }
  @{ User = $script:processOwner }
}
function Test-Path { $true }
function New-ScheduledTaskAction { @{} }
function New-ScheduledTaskPrincipal { @{ UserId = 'HOST\User' } }
function New-ScheduledTaskSettingsSet { @{} }
function Register-ScheduledTask {
  $script:registrations++
  $script:task = @{ TaskName = 'AglitCandidateModelProxy'; Principal = @{ UserId = 'HOST\User' } }
  $script:task
}
function Stop-ScheduledTask {}
function Get-Process { @{ Id = 42 } }
function Stop-Process { $script:stops++ }
function Start-ScheduledTask { $script:starts++; $script:loadedHash = 'expected-hash' }
function Invoke-RestMethod {
  @{ ok = $true; authenticatedPreflightVersion = 1; authMode = 'managed-device'; deviceId = 'test-device'; loadedSourceSha256 = $script:loadedHash; upstreamActiveStreams = $script:active; upstreamQueuedRequests = 0 }
}
$script:listening = $true
$script:loadedHash = 'stale-hash'
$script:active = 1
$denied = $false
try { & $handoff } catch { $denied = $_.Exception.Message -like '*active or queued work*' }
if (-not $denied -or $script:stops -ne 0 -or $script:registrations -ne 0) { throw 'Active signer was modified' }
$script:active = 0
$script:processOwner = 'OtherUser'
$denied = $false
try { & $handoff } catch { $denied = $_.Exception.Message -like '*not owned*' }
if (-not $denied -or $script:stops -ne 0) { throw 'Unrelated process was stopped' }
$script:processOwner = 'User'
& $handoff
if ($script:stops -ne 1 -or $script:registrations -ne 1 -or $script:loadedHash -ne 'expected-hash') { throw 'Legacy idle signer was not adopted and verified' }
& $handoff
if ($script:stops -ne 1) { throw 'Current signer was restarted' }
'PASS: idle legacy signer adopted, active and unrelated signers preserved, current signer unchanged'
