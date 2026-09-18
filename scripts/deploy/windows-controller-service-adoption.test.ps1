$ErrorActionPreference = 'Stop'
$tokens=$null; $errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$function=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Update-ManagedWindowsControllerService'},$true)
. ([scriptblock]::Create($function.Extent.Text))
function Get-ManagedWindowsSupervisorStatus { param($Headers) return $script:status }
function Invoke-RestMethod {
  param($Method,$Uri,$Headers,$ContentType,$Body,$TimeoutSec)
  $script:adoptions++
  if ($script:rejectAdoption) { throw 'injected adoption rejection' }
  $script:status.supervisor.process.buildInfo.supervisorFingerprint='new'
  if ($script:changePublisher) { $script:status.supervisor.persistentPublisher.pid=333 }
  return @{success=$true}
}
function Stop-Process { throw 'Service adoption must never stop processes' }
function Stop-ScheduledTask { throw 'Service adoption must never stop startup tasks' }
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('aglit-service-adoption-'+[guid]::NewGuid().ToString('N'))
try {
  $ownerExe=Join-Path $fixture 'owner/Aglit AI.exe'
  $candidateExe=Join-Path $fixture 'candidate/Aglit AI.exe'
  $ownerRoot=Join-Path (Split-Path -Parent $ownerExe) 'resources/app.asar.unpacked/dist-electron/desktop-app'
  $candidateRoot=Join-Path (Split-Path -Parent $candidateExe) 'resources/app.asar.unpacked/dist-electron/desktop-app'
  foreach ($scenario in @('success','rejected','changed-publisher','changed-entry','corrupt-service')) {
    $script:adoptions=0;$script:rejectAdoption=$scenario -eq 'rejected';$script:changePublisher=$scenario -eq 'changed-publisher'
    $script:status=[pscustomobject]@{supervisor=[pscustomobject]@{
      capabilities=[pscustomobject]@{controllerServiceAdoptionVersion=1}
      process=[pscustomobject]@{pid=111;appPath=$ownerExe;buildInfo=[pscustomobject]@{supervisorFingerprint='old'}}
      activeGenerationId='active';persistentPublisher=[pscustomobject]@{pid=222;alive=$true;fingerprint='publisher'}
    }}
    $oldFiles=@();$newFiles=@()
    foreach ($path in @('electron/runtime-supervisor.js','electron/runtime-generation-supervisor.js','api/src/services/core/sqlite-storage-worker.cjs','api/src/services/core/sqlite-task-list-index.cjs','electron/persistent-desktop-publisher.html','electron/persistent-desktop-publisher-preload.js','electron/persistent-desktop-publisher-renderer.js')) {
      foreach ($root in @($ownerRoot,$candidateRoot)) { New-Item -ItemType Directory -Path (Split-Path -Parent (Join-Path $root $path)) -Force | Out-Null }
      [IO.File]::WriteAllText((Join-Path $ownerRoot $path),'old-'+$path)
      $newText=if ($path -eq 'electron/runtime-generation-supervisor.js' -or ($scenario -eq 'changed-entry' -and $path -eq 'electron/runtime-supervisor.js')) {'new-'+$path} else {'old-'+$path}
      [IO.File]::WriteAllText((Join-Path $candidateRoot $path),$newText)
      $oldFiles+=@{path=$path;sha256=(Get-FileHash (Join-Path $ownerRoot $path) -Algorithm SHA256).Hash;bytes=(Get-Item (Join-Path $ownerRoot $path)).Length}
      $newFiles+=@{path=$path;sha256=(Get-FileHash (Join-Path $candidateRoot $path) -Algorithm SHA256).Hash;bytes=(Get-Item (Join-Path $candidateRoot $path)).Length}
    }
    $loaded=@{supervisorFingerprint='old';publisherFingerprint='publisher';files=$oldFiles}
    $candidate=[pscustomobject]@{supervisorFingerprint='new';publisherFingerprint='publisher';files=$newFiles}
    [IO.File]::WriteAllText((Join-Path $ownerRoot 'build-info.json'),($loaded|ConvertTo-Json -Depth 10))
    [IO.File]::WriteAllText((Join-Path $candidateRoot 'build-info.json'),($candidate|ConvertTo-Json -Depth 10))
    if ($scenario -eq 'corrupt-service') { [IO.File]::WriteAllText((Join-Path $candidateRoot 'electron/runtime-generation-supervisor.js'),'corrupt') }
    $failure=$null;$result=$null
    $expected=$script:status|ConvertTo-Json -Depth 10|ConvertFrom-Json
    try { $result=Update-ManagedWindowsControllerService -CandidateExe $candidateExe -CandidateBuild $candidate -Expected $expected -Headers @{} } catch { $failure=$_ }
    $observed=Get-Content (Join-Path $ownerRoot 'build-info.json') -Raw|ConvertFrom-Json
    $service=[IO.File]::ReadAllText((Join-Path $ownerRoot 'electron/runtime-generation-supervisor.js'))
    if ($scenario -eq 'success') {
      if ($failure -or $result.supervisor.process.pid -ne 111 -or $result.supervisor.persistentPublisher.pid -ne 222 -or $observed.supervisorFingerprint -ne 'new' -or -not $service.StartsWith('new-')) { throw ('Preserving adoption failed: ' + ($failure | Out-String) + '; result=' + ($result | ConvertTo-Json -Depth 8) + '; manifest=' + $observed.supervisorFingerprint) }
    } elseif ($scenario -eq 'changed-publisher') {
      if (-not $failure -or $observed.supervisorFingerprint -ne 'new' -or -not $service.StartsWith('new-')) { throw 'Adopted code was incorrectly rolled back after continuity verification failed' }
    } else {
      if ($observed.supervisorFingerprint -ne 'old' -or -not $service.StartsWith('old-')) { throw "Serving artifacts mutated for $scenario" }
      if ($scenario -eq 'changed-entry' -and ($failure -or $result -or $script:adoptions -ne 0)) { throw 'Incompatible owner should remain untouched' }
      if ($scenario -ne 'changed-entry' -and -not $failure) { throw "Missing expected rejection for $scenario" }
    }
  }
  'PASS: compatible Windows service adoption retains SDK/publisher owners; failure and incompatibility preserve serving code'
} finally { Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction SilentlyContinue }
