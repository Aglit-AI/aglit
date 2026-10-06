param([string]$InstallerPath = (Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'))
$ErrorActionPreference = 'Stop'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($InstallerPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
# Execute only the real installer's receipt predicates and cleanup catch bodies.
# No installer, process termination, traffic change or installed-directory deletion is invoked.
$source = Get-Content -LiteralPath $InstallerPath -Raw
# The guest installer is embedded in a here-string, so extract its exact predicates
# from source and let the native parser validate each before executing it.
$gates = @([regex]::Matches($source, '(?s)if \((\$promotion\.success -ne \$true.*?|\$active\.deployCleanup\.status -eq ''complete'')\) \{'))
if ($gates.Count -ne 3) { throw "Expected three production receipt gates, found $($gates.Count)" }
$generationId = 'fixture-next'
$recoveryId = $generationId
$acceptedActiveGeneration = $true
$Fingerprint = 'fixture-controller'
$ControllerExe = Join-Path ([IO.Path]::GetTempPath()) 'fixture-controller.exe'
$PublisherFingerprint = ''
$supervisorStatus = @{supervisor=@{process=@{pid=123}}}
foreach ($receipt in @($null, 'pending', 'complete')) {
  $active = @{status='ready';deployCleanup=@{status=$receipt}}
  $promotion = @{success=$true;activeGenerationId=$generationId;deployCleanup=@{status=$receipt}}
  $after = @{supervisor=@{activeGenerationId=$generationId;process=@{pid=123};generations=@{($generationId)=$active}}}
  $observed = @{success=$true;supervisor=@{process=@{appPath=$ControllerExe;buildInfo=@{supervisorFingerprint=$Fingerprint}}}}
  foreach ($gate in $gates) {
    $text = $gate.Groups[1].Value
    $conditionAst = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
    $result = & ([scriptblock]::Create($text))
    $isReject = $text -like '$promotion.success -ne $true*'
    $expected = if ($isReject) { $receipt -ne 'complete' } else { $receipt -eq 'complete' }
    if ($result -ne $expected) { throw "Receipt $receipt incorrectly accepted by $text" }
  }
}
$retry = [regex]::Match($source, '(?s)if \(\$active\.deployCleanup\.status -ne ''complete'' -and.*?\n            \}')
if (-not $retry.Success) { throw 'Cold recovery cleanup retry missing' }
function Invoke-RestMethod {
  param($Method, $Uri, $Headers, $ContentType, $Body, $TimeoutSec)
  if ($Method -ne 'POST' -or $Uri -ne 'http://127.0.0.1:49118/__aglit/deploy/promote' -or
      ($Body | ConvertFrom-Json).generationId -cne 'fixture-next') { throw 'Unexpected fixture cleanup request' }
  $script:retryCalls++
  return @{success=$true;deployCleanup=@{status='complete'}}
}
$observedActiveGenerationId = 'fixture-next'
$currentHeaders = @{}
foreach ($receipt in @($null, 'pending', 'complete')) {
  foreach ($capability in @(0, 1)) {
    $active = @{deployCleanup=@{status=$receipt}}
    $observed = @{supervisor=@{capabilities=@{verifiedGenerationRetirementVersion=$capability}}}
    $script:retryCalls = 0
    & ([scriptblock]::Create("foreach (`$fixtureAttempt in @(1)) {`n" + $retry.Value + "`n}"))
    $expected = if ($receipt -ne 'complete' -and $capability -eq 1) { 1 } else { 0 }
    if ($script:retryCalls -ne $expected) { throw 'Incorrect cold recovery retry decision' }
  }
}
$catches = @([regex]::Matches($source, 'catch \{\s*(throw \("Managed Windows deployment cleanup incomplete;[^\r\n]+)'))
if ($catches.Count -ne 2) { throw 'Both cleanup failures must fail installation' }
foreach ($clause in $catches) {
  $failed = $false
  try { & ([scriptblock]::Create($clause.Groups[1].Value)) } catch { $failed = $true }
  if (-not $failed) { throw 'Cleanup catch incorrectly returned success' }
}
'PASS: installer parses; receipt gates reject absent/pending; cold recovery retries exact active ID with capability; both cleanup catches throw.'