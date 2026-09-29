$ErrorActionPreference = 'Stop'
$errors=$null;$tokens=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'),[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
foreach($name in @('Assert-ManagedWindowsColdRefreshIdle','Restore-ManagedWindowsIdleProbeRuntime')){
  $f=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
  . ([scriptblock]::Create($f.Extent.Text))
}
function New-Snapshot {
  return ('{"success":true,"supervisor":{"activeGenerationId":"old","process":{"pid":100,"appPath":"controller.exe","buildInfo":{"supervisorFingerprint":"same"}},"persistentPublisher":{"pid":200,"ready":false,"fingerprint":"publisher"},"sessionPins":{},"generations":{"old":{"status":"ready","pid":101,"appPath":"immutable.exe","mainPort":8001,"remotePort":8101}}}}'|ConvertFrom-Json)
}
function Get-ManagedWindowsSupervisorStatus {param($Headers); return $script:current}
function Invoke-RestMethod {
  param($Method,$Uri,$Headers,$ContentType,$Body,$TimeoutSec)
  if($Uri -like '*/promote') {
    $script:promotions++
    $bodyObject=$Body|ConvertFrom-Json
    if($bodyObject.appPath -cne 'immutable.exe'){throw 'Wrong recovery bundle'}
    $id=$bodyObject.generationId
    $script:current.supervisor.activeGenerationId=$id
    $script:current.supervisor.generations=[pscustomobject]@{}
    $script:current.supervisor.generations|Add-Member noteproperty $id ([pscustomobject]@{status='ready';pid=102;appPath='replacement.exe';mainPort=8002;remotePort=8102})
    return [pscustomobject]@{success=$true;activeGenerationId=$id}
  }
  return [pscustomobject]@{success=$true;generationId=$script:current.supervisor.activeGenerationId;activeProviderInvocations=$script:busy;activeWebRtcSessions=0;unknownProviderLinkages=0;activeTaskRuns=@()}
}
$script:current=New-Snapshot;$expected=New-Snapshot;$script:promotions=0;$script:busy=0
$r=Restore-ManagedWindowsIdleProbeRuntime -Expected $expected -Headers @{}
if($script:promotions -ne 1 -or $r.supervisor.activeGenerationId -notlike 'idle-probe-recovery-*'){throw 'Did not recover exact runtime once'}
$script:current=New-Snapshot;$expected=New-Snapshot;$script:promotions=0;$script:busy=1;$rejected=$false
try{Restore-ManagedWindowsIdleProbeRuntime -Expected $expected -Headers @{}|Out-Null}catch{$rejected=$true}
if(-not $rejected -or $script:promotions -ne 1){throw 'Busy replacement bypassed strict idle guard'}
$script:current=New-Snapshot;$expected=New-Snapshot;$script:promotions=0;$script:busy=0;$script:current.supervisor.process.pid=999;$rejected=$false
try{Restore-ManagedWindowsIdleProbeRuntime -Expected $expected -Headers @{}|Out-Null}catch{$rejected=$true}
if(-not $rejected -or $script:promotions -ne 0){throw 'Changed owner triggered recovery mutation'}
'PASS: exact immutable recovery once; busy replacement rejected; changed ownership rejected before mutation'
