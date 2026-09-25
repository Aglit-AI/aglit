param([string]$SourcePath=(Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'))
$ErrorActionPreference='Stop'
$source=Get-Content -LiteralPath $SourcePath -Raw
$tokens=$null;$errors=$null
$null=[System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
$start=$source.IndexOf('function Set-AglitManagedProcessPolicy {');$end=$source.IndexOf("`n}",$start)+2
Invoke-Expression $source.Substring($start,$end-$start)
function Get-AglitManagedAffinityMask {return 0}
$log=Join-Path $env:TEMP ('aglit-priority-test-'+[guid]::NewGuid().ToString('N')+'.log')
$p=$null
try {
 $p=Start-Process powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 30' -PassThru -WindowStyle Hidden
 $p.PriorityClass=[Diagnostics.ProcessPriorityClass]::AboveNormal
 Set-AglitManagedProcessPolicy -Process $p -Label fixture
 $p.Refresh()
 if($p.PriorityClass -ne [Diagnostics.ProcessPriorityClass]::Normal){throw 'Managed policy did not normalize scheduling priority'}
 'PASS: installer parses; exact owned child normalized to Normal priority.'
} finally {
 if($p -and -not $p.HasExited){$p.Kill()}
 if(Test-Path $log){Remove-Item $log -Force}
}
