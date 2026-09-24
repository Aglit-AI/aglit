$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'install-managed-windows-app.ps1')).Replace("\r\n", "\n")
$start = $source.IndexOf('function Test-AglitManagedSupervisorProcess {')
$end = $source.IndexOf('Add-Content -Path $log -Value ("exe-exists="', $start)
if ($start -lt 0 -or $end -le $start) { throw 'Generated startup owner predicate missing' }
. ([ScriptBlock]::Create($source.Substring($start, $end - $start)))
$exe = 'C:\Apps\Aglit AI.exe'
$cases = @(
  @{ Name='controller'; Command='"C:\Apps\Aglit AI.exe" --aglit-runtime-supervisor'; Path=$exe; Expected=$true },
  @{ Name='orphan renderer'; Command='"C:\Apps\Aglit AI.exe" --type=renderer'; Path=$exe; Expected=$false },
  @{ Name='generation'; Command='"C:\Apps\Aglit AI.exe" --aglit-runtime-generation'; Path=$exe; Expected=$false },
  @{ Name='child with inherited flag'; Command='"C:\Apps\Aglit AI.exe" --type=utility --aglit-runtime-supervisor'; Path=$exe; Expected=$false },
  @{ Name='different install'; Command='"C:\Other\Aglit AI.exe" --aglit-runtime-supervisor'; Path='C:\Other\Aglit AI.exe'; Expected=$false },
  @{ Name='unavailable executable path'; Command='"C:\Apps\Aglit AI.exe" --aglit-runtime-supervisor'; Path=''; Expected=$true }
)
foreach ($case in $cases) {
  $process = [pscustomobject]@{ Name='Aglit AI.exe'; CommandLine=$case.Command; ExecutablePath=$case.Path }
  if ((Test-AglitManagedSupervisorProcess $process $exe) -ne $case.Expected) { throw $case.Name }
  Write-Output ('PASS ' + $case.Name)
}
