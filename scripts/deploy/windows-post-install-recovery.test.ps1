$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$path=Join-Path $PSScriptRoot 'run-managed-windows-install-host.ps1'
$ast=[System.Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
$block=$ast.Find({param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -and $n.Clauses[0].Item1.Extent.Text -eq '$exitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($ManagedDeviceId)'},$true)
if(-not $block){throw 'Actual post-install recovery branch missing'}
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('aglit-recovery-result-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $fixture | Out-Null
try {
  function Get-Command {param($Name,$ErrorAction)
    if($script:missingNode -and $Name -eq 'node.exe'){throw 'fixture unavailable node'}
    return @{Source='Invoke-FixtureRecovery'}
  }
  function Invoke-FixtureRecovery {param($Installer)
    process {$script:recoveryCalls++;$global:LASTEXITCODE=$script:nativeExit;Write-Output 'fixture recovery output'}
  }
  $ManagedDeviceId='fixture-device';$VmName='fixture-vm';$ManagedDevicePrivateKeyBase64='fixture-only'
  $StdoutPath=Join-Path $fixture 'stdout.log'
  foreach($scenario in @('success','native-failure','missing-node','failed-guest')) {
    $script:nativeExit=0;$script:missingNode=$false;$script:recoveryCalls=0;$exitCode=0
    if($scenario -eq 'native-failure'){$script:nativeExit=1}
    if($scenario -eq 'missing-node'){$script:missingNode=$true}
    if($scenario -eq 'failed-guest'){$exitCode=1}
    & ([scriptblock]::Create('param([string]$PSScriptRoot)' + "`n" + $block.Extent.Text)) $fixture
    if($exitCode -ne $(if($scenario -eq 'failed-guest'){1}else{0})){throw "Verified install result changed: $scenario"}
    if($script:recoveryCalls -ne $(if($scenario -in @('success','native-failure')){1}else{0})){throw "Wrong recovery call count: $scenario"}
    Write-Output "PASS $scenario"
  }
} finally {Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction SilentlyContinue}
