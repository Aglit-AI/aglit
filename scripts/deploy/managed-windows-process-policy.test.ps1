param([string]$SourcePath=(Join-Path $PSScriptRoot 'install-managed-windows-app.ps1'))
$ErrorActionPreference='Stop'
$source=Get-Content -LiteralPath $SourcePath -Raw
$tokens=$null;$errors=$null
$null=[System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
$start=$source.LastIndexOf('function Set-AglitManagedProcessPolicy {');$end=$source.IndexOf("`n}",$start)+2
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

# Existing managed runners take the promotion branch and must migrate too.
$startupDir=Join-Path $env:TEMP ('aglit-priority-migration-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $startupDir|Out-Null
try {
 $fixturePath=Join-Path $startupDir 'Start Aglit AI Prod.ps1'
 $legacy='function Set-AglitManagedProcessPolicy {' + "`n" + '$Process.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::AboveNormal' + "`n}"
 [IO.File]::WriteAllText($fixturePath,$legacy)
 $migrationStart=$source.IndexOf("  # Existing generation-based installs return")
 $migrationEnd=$source.IndexOf("  $"+'guestStepStartedAt = Get-Date',$migrationStart)
 $migration=$source.Substring($migrationStart,$migrationEnd-$migrationStart)
 Invoke-Expression $migration
 $migrated=[IO.File]::ReadAllText($fixturePath)
 if($migrated.Contains('::AboveNormal') -or -not $migrated.Contains('::Normal')){throw 'Existing runner was not migrated'}
 Invoke-Expression $migration
 if([IO.File]::ReadAllText($fixturePath) -cne $migrated){throw 'Migration is not idempotent'}
 'PASS: existing managed runner migration is idempotent.'
} finally {Remove-Item -LiteralPath $startupDir -Recurse -Force}
