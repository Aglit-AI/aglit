$ErrorActionPreference = 'Stop'
$installerPath = Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'
$parseErrors = $null; $tokens = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installerPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($name in @('Get-ManagedWindowsSupervisorStatus', 'Assert-ManagedWindowsColdRefreshIdle', 'Update-ManagedWindowsControllerService', 'Refresh-ManagedWindowsIdleController')) {
  $function = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
  if (-not $function) { throw "Missing actual installer function $name" }
  . ([scriptblock]::Create($function.Extent.Text))
}
# Exercise the real status compatibility helper before installing transaction fixtures.
$script:statusRequests = @()
  function Invoke-RestMethod { param($Uri, $Headers, $TimeoutSec)
    if ($script:statusUnavailable -and $Uri -like '*deploy/status' -and $script:status.supervisor.process.appPath -eq $candidateExe) {
      throw 'injected candidate status endpoint failure'
    }
  $script:statusRequests += [bool]$Headers
  if ($script:statusCode -and -not $Headers) {
    $exception = New-Object System.Exception('injected status failure')
    $exception | Add-Member noteproperty Response ([pscustomobject]@{StatusCode=$script:statusCode})
    throw $exception
  }
  return [pscustomobject]@{success=$true}
}
$script:statusCode = 0
Get-ManagedWindowsSupervisorStatus -Headers @{'x-aglit-sdk-authorization'='fixture-only'} | Out-Null
if ($script:statusRequests.Count -ne 1 -or $script:statusRequests[0]) { throw 'Unauthenticated successful status was not preferred' }
$script:statusRequests=@();$script:statusCode=401
Get-ManagedWindowsSupervisorStatus -Headers @{'x-aglit-sdk-authorization'='fixture-only'} | Out-Null
if ($script:statusRequests.Count -ne 2 -or $script:statusRequests[0] -or -not $script:statusRequests[1]) { throw 'Explicit 401 did not retry existing SDK authorization exactly once' }
foreach ($statusCode in @(403,404,500)) {
  $script:statusRequests=@();$script:statusCode=$statusCode;$rejected=$false
  try { Get-ManagedWindowsSupervisorStatus -Headers @{'x-aglit-sdk-authorization'='fixture-only'} | Out-Null } catch { $rejected=$true }
  if (-not $rejected -or $script:statusRequests.Count -ne 1) { throw "Non-401 status retried or accepted: $statusCode" }
}
$script:statusRequests=@();$script:statusCode=401;$rejected=$false
try { Get-ManagedWindowsSupervisorStatus -Headers @{} | Out-Null } catch { $rejected=$true }
if (-not $rejected -or $script:statusRequests.Count -ne 1) { throw 'Missing existing SDK token did not fail closed' }
Write-Output 'PASS readonly status explicit-401 existing-authorization fallback and non401 rejection'

function New-Status {
  return ('{"success":true,"supervisor":{"revision":3,"activeGenerationId":"old-active","process":{"pid":100,"appPath":"old.exe","buildInfo":{"supervisorFingerprint":"old-fingerprint"}},"persistentPublisher":{"pid":200,"ready":false,"fingerprint":"old-publisher"},"sessionPins":{},"generations":{"old-active":{"status":"ready","pid":101,"appPath":"active.exe","mainPort":8001,"remotePort":8101},"old-draining":{"status":"draining","pid":102,"appPath":"draining.exe","mainPort":8002,"remotePort":8102}}}}' | ConvertFrom-Json)
}
function Invoke-RestMethod { param($Uri, $Headers, $TimeoutSec)
  if ($Uri -like '*deploy/status' -or $Uri -like '*/canary/*/health') { return $script:status }
  $generationId = if ($Uri -like '*:8001/*') { 'old-active' } else { 'old-draining' }
  $script:checkedGenerations += $generationId
  $drain = [pscustomobject]@{success=$true;generationId=$generationId;activeProviderInvocations=0;activeWebRtcSessions=0;unknownProviderLinkages=0;activeTaskRuns=@()}
  if ($script:badGeneration -eq $generationId) { $drain.($script:badField) = $script:badValue }
  return $drain
}
$script:status = New-Status; $expected = New-Status
$script:badGeneration = ''; $script:checkedGenerations = @()
Assert-ManagedWindowsColdRefreshIdle -Status $script:status -Expected $expected -Headers @{}
if ($script:checkedGenerations.Count -ne 2) { throw 'Did not inspect every live generation' }
foreach ($scenario in @(
  @{field='activeProviderInvocations';value=1}, @{field='activeWebRtcSessions';value=1},
  @{field='unknownProviderLinkages';value=1}, @{field='activeProviderInvocations';value=$null},
  @{field='activeProviderInvocations';value=$false}, @{field='activeTaskRuns';value=@('task')},
  @{field='generationId';value='other'}, @{field='success';value=$false}
)) {
  $script:badGeneration='old-draining'; $script:badField=$scenario.field; $script:badValue=$scenario.value
  $rejected=$false
  try { Assert-ManagedWindowsColdRefreshIdle -Status $script:status -Expected $expected -Headers @{} } catch { $rejected=$true }
  if (-not $rejected) { throw "Unsafe drain accepted: $($scenario.field)=$($scenario.value)" }
}
$script:badGeneration=''
foreach ($scenario in @('publisher-ready','publisher-unknown','pins','pid','fingerprint','active','owner-path','publisher-pid','publisher-fingerprint','generation-status','generation-pid','generation-path','generation-main-port','generation-remote-port','generation-remove','generation-add','generation-missing-identity','owner-missing-identity','publisher-missing-identity','starting')) {
  $script:status=New-Status
  switch ($scenario) {
    'publisher-ready' { $script:status.supervisor.persistentPublisher.ready=$true }
    'publisher-unknown' { $script:status.supervisor.persistentPublisher.ready=$null }
    'pins' { $script:status.supervisor.sessionPins | Add-Member noteproperty session1 'old-active' }
    'pid' { $script:status.supervisor.process.pid=101 }
    'fingerprint' { $script:status.supervisor.process.buildInfo.supervisorFingerprint='changed' }
    'active' { $script:status.supervisor.activeGenerationId='changed' }
    'owner-path' { $script:status.supervisor.process.appPath='other.exe' }
    'publisher-pid' { $script:status.supervisor.persistentPublisher.pid=201 }
    'publisher-fingerprint' { $script:status.supervisor.persistentPublisher.fingerprint='changed' }
    'generation-status' { $script:status.supervisor.generations.'old-draining'.status='ready' }
    'owner-missing-identity' { $script:status.supervisor.process.pid=$null }
    'publisher-missing-identity' { $script:status.supervisor.persistentPublisher.fingerprint=$null }
    'generation-pid' { $script:status.supervisor.generations.'old-draining'.pid=103 }
    'generation-path' { $script:status.supervisor.generations.'old-draining'.appPath='other.exe' }
    'generation-main-port' { $script:status.supervisor.generations.'old-draining'.mainPort=8003 }
    'generation-remote-port' { $script:status.supervisor.generations.'old-draining'.remotePort=8103 }
    'generation-remove' { $script:status.supervisor.generations.PSObject.Properties.Remove('old-draining') }
    'generation-add' { $script:status.supervisor.generations | Add-Member noteproperty added ($script:status.supervisor.generations.'old-draining') }
    'generation-missing-identity' { $script:status.supervisor.generations.'old-draining'.appPath=$null }
    'starting' { $script:status.supervisor.generations.'old-draining'.status='starting' }
  }
  $rejected=$false
  try { Assert-ManagedWindowsColdRefreshIdle -Status $script:status -Expected $expected -Headers @{} } catch { $rejected=$true }
  if (-not $rejected) { throw "Unsafe controller snapshot accepted: $scenario" }
}
$script:status=New-Status
$script:status.supervisor.revision=999
# Enumeration order is not ownership drift.
$original=$script:status.supervisor.generations
$script:status.supervisor.generations=[pscustomobject][ordered]@{'old-draining'=$original.'old-draining';'old-active'=$original.'old-active'}
$script:status.supervisor.generations.'old-active' | Add-Member noteproperty lastHealth ([pscustomobject]@{ok=$true;checkedAt=999999})
Assert-ManagedWindowsColdRefreshIdle -Status $script:status -Expected $expected -Headers @{}
Write-Output 'PASS health-only revision drift accepted; stable topology/publisher/identity and all idle guards enforced'

$fixture=Join-Path ([IO.Path]::GetTempPath()) ('aglit-idle-controller-'+[guid]::NewGuid().ToString('N'))
try {
  $startupDir=Join-Path $fixture 'startup'; New-Item -ItemType Directory $startupDir -Force | Out-Null
  $candidateExe=Join-Path $fixture 'candidate/new.exe'; New-Item -ItemType Directory (Split-Path -Parent $candidateExe) -Force | Out-Null
  $artifactRoot=Join-Path (Split-Path -Parent $candidateExe) 'resources/app.asar.unpacked/dist-electron/desktop-app'
  $files=@()
  foreach ($artifact in @('electron/runtime-supervisor.js','electron/runtime-generation-supervisor.js','api/src/services/core/sqlite-storage-worker.cjs','api/src/services/core/sqlite-task-list-index.cjs','electron/persistent-desktop-publisher.html','electron/persistent-desktop-publisher-preload.js','electron/persistent-desktop-publisher-renderer.js')) {
    $path=Join-Path $artifactRoot $artifact; New-Item -ItemType Directory (Split-Path -Parent $path) -Force | Out-Null
    [IO.File]::WriteAllText($path,$artifact)
    $files += [pscustomobject]@{path=$artifact;sha256=(Get-FileHash $path).Hash}
  }
  $build=[pscustomobject]@{supervisorFingerprint='new-fingerprint';publisherFingerprint='new-publisher';files=$files}
  $runnerPath=Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  $sdkConfigPath=Join-Path $fixture 'sdk-ipc.json'; [IO.File]::WriteAllText($sdkConfigPath,'{"token":"fixture-only"}')
  $oldExe=Join-Path $fixture 'old/old.exe'; $oldWd=Split-Path -Parent $oldExe
  $runnerText='$exe = "'+$oldExe+'"'+"`n"+'$wd = "'+$oldWd+'"'
  function Export-ScheduledTask { param($TaskName) return 'unchanged standard task' }
  function Get-ScheduledTask { param($TaskName) return [pscustomobject]@{Settings=[pscustomobject]@{Enabled=$true};Principal=[pscustomobject]@{LogonType='Interactive'};Actions=@([pscustomobject]@{Arguments=$runnerPath})} }
  function Disable-ScheduledTask { param($TaskName) $script:events += 'disable'; if ($script:injectRace) { $script:badGeneration='old-draining';$script:badField='activeProviderInvocations';$script:badValue=1 } }
  function Enable-ScheduledTask { param($TaskName) $script:events += 'enable' }
  function Stop-ScheduledTask { param($TaskName) $script:events += 'stop-task' }
  function Start-ScheduledTask { param($TaskName)
    $script:events += 'start-task'
    if ([IO.File]::ReadAllText($runnerPath).Contains($candidateExe)) {
      $script:status.supervisor.process.appPath=$candidateExe
      $script:status.supervisor.process.pid=300
      $script:status.supervisor.process.buildInfo.supervisorFingerprint='new-fingerprint'
    } else {
      $script:status.supervisor.process.appPath=$oldExe
      $script:status.supervisor.process.pid=100
      $script:status.supervisor.process.buildInfo.supervisorFingerprint='old-fingerprint'
    }
  }
  function Stop-Process { param($Id, $Force) $script:events += "stop-$Id" }
  function Get-CimInstance { param($ClassName) return [pscustomobject]@{ExecutablePath=$candidateExe;CommandLine='';ProcessId=300} }
  function Wait-ManagedWindowsControllerIdentity { param($Fingerprint,$ActiveGenerationId,$ControllerExe,$Headers)
    $script:events += "verify-$Fingerprint"
    if ($script:injectFailure -and $Fingerprint -eq 'new-fingerprint') { if ($script:readyPublisherRace) { $script:status.supervisor.persistentPublisher.ready=$true }; throw 'injected candidate identity failure' }
    if ($ActiveGenerationId -ne 'old-active') { throw 'Old active pointer lost' }
    return $script:status
  }
  $allowDisruptiveCutover = $false
  [IO.File]::WriteAllText($runnerPath,$runnerText)
  $script:status=New-Status; $script:status.supervisor.process.appPath=$oldExe
  $script:events=@();$script:badGeneration='';$script:injectFailure=$false;$script:readyPublisherRace=$false;$script:injectRace=$false
  $expectedController = $script:status | ConvertTo-Json -Depth 10 | ConvertFrom-Json
  Refresh-ManagedWindowsIdleController -CandidateExe $candidateExe -CandidateBuild $build -Expected $expectedController -Headers @{} | Out-Null
  if ($script:events -notcontains 'verify-new-fingerprint' -or $script:events -notcontains 'stop-100') {
    throw 'Ordinary idle rollout did not perform the verified controller handoff'
  }
  Write-Output 'PASS ordinary rollout refreshes the controller only after exact idle proof'
  $allowDisruptiveCutover = $true
  foreach ($scenario in @('success','candidate-failure','candidate-status-unavailable','new-work-before-stop','ready-publisher-blocks-rollback','artifact-corrupt')) {
    [IO.File]::WriteAllText($runnerPath,$runnerText)
    $originalBytes=[IO.File]::ReadAllBytes($runnerPath)
    $script:status=New-Status; $script:status.supervisor.process.appPath=$oldExe
    $script:events=@();$script:badGeneration='';$script:injectFailure=$scenario -in @('candidate-failure','candidate-status-unavailable','ready-publisher-blocks-rollback');$script:statusUnavailable=$scenario -eq 'candidate-status-unavailable';$script:readyPublisherRace=$scenario -eq 'ready-publisher-blocks-rollback';$script:injectRace=$scenario -eq 'new-work-before-stop'
    if ($scenario -eq 'artifact-corrupt') { [IO.File]::WriteAllText((Join-Path $artifactRoot $files[0].path),'corrupt') }
    $errorSeen=$null
    $expectedController = $script:status | ConvertTo-Json -Depth 10 | ConvertFrom-Json
    try { Refresh-ManagedWindowsIdleController -CandidateExe $candidateExe -CandidateBuild $build -Expected $expectedController -Headers @{} | Out-Null } catch { $errorSeen=$_ }
    if ($scenario -eq 'success') {
      if ($errorSeen) { throw $errorSeen }
      if (-not ([IO.File]::ReadAllText($runnerPath)).Contains($candidateExe)) { throw 'Standard runner did not select candidate' }
      if ($script:events -notcontains 'verify-new-fingerprint') { throw 'New controller was not verified' }
    } else {
      if (-not $errorSeen) { throw "Failure accepted: $scenario" }
      if ($scenario -eq 'ready-publisher-blocks-rollback') {
        if ($script:events -contains 'stop-300' -or $script:events -contains 'verify-old-fingerprint') { throw 'Ready publisher rollback interrupted its owner' }
        if (-not ([IO.File]::ReadAllText($runnerPath)).Contains($candidateExe)) { throw 'Ready publisher owner startup was changed' }
        $verificationIndex = [Array]::IndexOf($script:events, 'verify-new-fingerprint')
        if (@($script:events | Select-Object -Skip ($verificationIndex + 1)) -contains 'disable' -or
            @($script:events | Select-Object -Skip ($verificationIndex + 1)) -contains 'stop-task') {
          throw 'Refused rollback disabled or stopped the candidate startup owner'
        }
      } elseif ([Convert]::ToBase64String([IO.File]::ReadAllBytes($runnerPath)) -ne [Convert]::ToBase64String($originalBytes)) { throw 'Original startup bytes lost' }
      if ($scenario -in @('candidate-failure','candidate-status-unavailable') -and $script:events -notcontains 'verify-old-fingerprint') { throw 'Rollback owner not verified' }
      if ($scenario -eq 'candidate-status-unavailable' -and $script:events -notcontains 'stop-300') { throw 'Unreachable exact candidate controller was not stopped' }
      if ($scenario -in @('new-work-before-stop','artifact-corrupt') -and $script:events -contains 'stop-task') { throw 'Active work interrupted before rejection' }
    }
    Write-Output "PASS standard cold refresh transaction: $scenario"
  }

  # Exercise the actual verification loop separately; time advances locally so
  # rejected identities do not require a five-minute fixture timeout.
  $verifyFunction = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Wait-ManagedWindowsControllerIdentity' }, $true)
  . ([scriptblock]::Create($verifyFunction.Extent.Text))
  function Get-Date { $script:clockTick++; return ([datetime]'2026-09-18T00:00:00Z').AddSeconds(301 * ($script:clockTick - 1)) }
  function Start-Sleep { param($Seconds) }
  function Invoke-RestMethod { param($Uri, $Headers, $TimeoutSec)
    if ($Uri -like '*deploy/status') { return $script:status }
    if ($Uri -like '*/canary/*/health') {
      $id = if ($scenario -eq 'wrong-canary') { 'other-generation' } else { $script:status.supervisor.activeGenerationId }
      return [pscustomobject]@{success=($scenario -ne 'unhealthy-active');generationId=$id;generationHealth=[pscustomobject]@{ok=($scenario -ne 'unhealthy-active')}}
    }
    throw ('Unexpected verification request: ' + $Uri)
  }
  foreach ($scenario in @('healthy','healthy-recovery','wrong-controller','wrong-publisher','dead-publisher','wrong-active','unhealthy-active','wrong-canary','stale-health','capture-not-ready')) {
    $script:status=New-Status; $script:clockTick=0
    $script:status.supervisor.process.appPath=$candidateExe
    $script:status.supervisor.process.buildInfo.supervisorFingerprint='new-fingerprint'
    $script:status.supervisor.persistentPublisher.fingerprint='new-publisher'
    $script:status.supervisor.persistentPublisher | Add-Member noteproperty alive $true
    $script:status.supervisor.generations.'old-active' | Add-Member noteproperty lastHealth ([pscustomobject]@{ok=$true})
    $script:status.supervisor.generations.'old-active' | Add-Member noteproperty desktopCaptureReady $true
    switch ($scenario) {
      'healthy-recovery' {
        $recovery = $script:status.supervisor.generations.'old-active'
        $script:status.supervisor.generations.PSObject.Properties.Remove('old-active')
        $script:status.supervisor.generations | Add-Member noteproperty 'gen-restored-recovery' $recovery
        $script:status.supervisor.activeGenerationId='gen-restored-recovery'
      }
      'wrong-controller' { $script:status.supervisor.process.buildInfo.supervisorFingerprint='wrong' }
      'wrong-publisher' { $script:status.supervisor.persistentPublisher.fingerprint='wrong' }
      'dead-publisher' { $script:status.supervisor.persistentPublisher.alive=$false }
      'wrong-active' { $script:status.supervisor.activeGenerationId='wrong' }
      'unhealthy-active' { $script:status.supervisor.generations.'old-active'.lastHealth.ok=$false }
      'stale-health' { $script:status.supervisor.generations.'old-active'.lastHealth.ok=$false }
      'capture-not-ready' { $script:status.supervisor.generations.'old-active'.desktopCaptureReady=$false }
    }
    $rejected=$false
    try { Wait-ManagedWindowsControllerIdentity -Fingerprint 'new-fingerprint' -ActiveGenerationId 'old-active' -ControllerExe $candidateExe -Headers @{} -PublisherFingerprint 'new-publisher' | Out-Null } catch { $rejected=$true }
    if ($scenario -in @('healthy','healthy-recovery','stale-health','capture-not-ready') -and $rejected) { throw "Healthy exact owner rejected: $scenario" }
    if ($scenario -notin @('healthy','healthy-recovery','stale-health','capture-not-ready') -and -not $rejected) { throw "Unsafe controller verification accepted: $scenario" }
  }
  Write-Output 'PASS exact controller/publisher identity and fresh generation health despite stale Windows readiness'
} finally { if (Test-Path $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force } }
