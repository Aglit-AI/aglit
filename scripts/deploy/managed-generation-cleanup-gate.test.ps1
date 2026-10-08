param([string]$InstallerPath = (Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'))
$ErrorActionPreference = 'Stop'
$tokens = $null; $parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($InstallerPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$function = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-ManagedWindowsGenerationPromotion' }, $true)
if (-not $function) { throw 'Promotion verifier missing' }
. ([scriptblock]::Create($function.Extent.Text))
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('aglit-promotion-' + [guid]::NewGuid().ToString('N'))
try {
  $exe = Join-Path $fixture 'Aglit AI.exe'
  $buildPath = Join-Path $fixture 'resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json'
  New-Item -ItemType Directory (Split-Path -Parent $buildPath) -Force | Out-Null
  $expected = @{gitCommit='fixture-commit';buildId='fixture-build'}
  $expected | ConvertTo-Json | Set-Content $buildPath
  function Get-ManagedWindowsSupervisorStatus {
    param($Headers)
    return @{success=$true;supervisor=@{activeGenerationId=$script:activeId;process=@{pid=$script:ownerPid};generations=@{next=@{status='ready';appPath=$exe;deployCleanup=@{status='pending';error='live task retained'}}}}}
  }
  function Invoke-RestMethod {
    param($Method,$Uri,$Headers,$ContentType,$Body,$TimeoutSec)
    if ($Uri -like '*/promote') {
      $script:promotionCalls++
      if (($Body | ConvertFrom-Json).generationId -cne 'next' -or $Headers['x-aglit-sdk-authorization'] -cne 'fixture-token') { throw 'Wrong promotion request or authorization' }
      if ($script:httpStatus) {
        $exception = New-Object System.Exception('fixture response')
        $exception | Add-Member NoteProperty Response ([pscustomobject]@{StatusCode=$script:httpStatus})
        $errorRecord = New-Object System.Management.Automation.ErrorRecord($exception,'fixture',[System.Management.Automation.ErrorCategory]::InvalidOperation,$null)
        $errorRecord.ErrorDetails = New-Object System.Management.Automation.ErrorDetails(($script:receipt | ConvertTo-Json -Compress))
        throw $errorRecord
      }
      return @{success=$true;activeGenerationId='next'}
    }
    return @{success=$true;generationId='next';generationHealth=@{ok=$true;mainOk=$true;remoteOk=$script:remoteOk;mainGenerationId='next';remoteGenerationId=$script:remoteId}}
  }
  foreach ($scenario in @('success','deferred','auth','unknown-error','wrong-receipt','wrong-active','wrong-owner','bad-health','wrong-route','wrong-build')) {
    $script:httpStatus=0; $script:receipt=@{error='generation_cleanup_incomplete';requestedGenerationId='next';activeGenerationId='next'}
    $script:activeId='next';$script:ownerPid=123;$script:remoteOk=$true;$script:remoteId='next';$script:promotionCalls=0
    $expected | ConvertTo-Json | Set-Content $buildPath
    switch ($scenario) {
      'deferred' { $script:httpStatus=409 }
      'auth' { $script:httpStatus=401 }
      'unknown-error' { $script:httpStatus=409;$script:receipt.error='promotion_failed' }
      'wrong-receipt' { $script:httpStatus=409;$script:receipt.requestedGenerationId='old' }
      'wrong-active' { $script:activeId='old' }
      'wrong-owner' { $script:ownerPid=999 }
      'bad-health' { $script:remoteOk=$false }
      'wrong-route' { $script:remoteId='old' }
      'wrong-build' { @{gitCommit='old';buildId='fixture-build'} | ConvertTo-Json | Set-Content $buildPath }
    }
    $accepted=$false
    try { $result=Invoke-ManagedWindowsGenerationPromotion -CandidateExe $exe -GenerationId 'next' -ExpectedBuild $expected -ExpectedSupervisorPid 123 -Headers @{'x-aglit-sdk-authorization'='fixture-token'}; $accepted=$true } catch {}
    if ($accepted -ne ($scenario -in @('success','deferred')) -or $script:promotionCalls -ne 1) { throw "Incorrect decision or retry for $scenario" }
    Write-Output "PASS $scenario"
  }
} finally { Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction SilentlyContinue }
