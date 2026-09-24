param([string]$SourcePath = (Join-Path $PSScriptRoot 'run-managed-windows-install-host.ps1'))
$ErrorActionPreference='Stop'
$source=Get-Content -LiteralPath $SourcePath -Raw
$tokens=$null;$parseErrors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$parseErrors)
if($parseErrors.Count){throw ($parseErrors|Out-String)}
$functionAst=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Stop-TimedOutGuestManagedInstaller'},$true)
Invoke-Expression $functionAst.Extent.Text
$owned='C:\Users\Fixture\AppData\Local\Aglit AI\ManagedStaging\owned.tar.install-payload.json.installer.ps1'
$foreign=$owned.Replace('owned.tar','unrelated.tar')
$script:killed=@()
function Get-CimInstance { @(
  [pscustomobject]@{Name='powershell.exe';CreationDate=[datetime]::UtcNow;CommandLine=('powershell -File "'+$owned+'"');ProcessId=101},
  [pscustomobject]@{Name='powershell.exe';CreationDate=[datetime]::UtcNow;CommandLine=('powershell -File "'+$foreign+'"');ProcessId=102}
) }
function Invoke-Command { param($VMName,$Credential,$ScriptBlock,$ArgumentList) & $ScriptBlock @ArgumentList }
function taskkill.exe { $script:killed+=@($args)[1] }
function Get-Process { $null }
$null=Stop-TimedOutGuestManagedInstaller -TargetVmName fixture -TargetGuestUser fixture -TargetGuestPassword fixture -StartedAt ([datetime]::Now) -InstallerScriptPath $owned
if(($script:killed -join ',') -ne '101'){throw 'Cleanup did not isolate exact owned installer'}
$script:killed=@()
$null=Stop-TimedOutGuestManagedInstaller -TargetVmName fixture -TargetGuestUser fixture -TargetGuestPassword fixture -StartedAt ([datetime]::Now) -InstallerScriptPath ''
if($script:killed.Count){throw 'Missing ownership must not kill installers'}

$dir=Join-Path ([IO.Path]::GetTempPath()) ('aglit-cleanup-test-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $dir|Out-Null
try {
 $StdoutPath=Join-Path $dir 'out.log';$StderrPath=Join-Path $dir 'err.log'
 Set-Content $StdoutPath ("[guest-installer] script=$owned`n{}")
 Set-Content $StderrPath ''
 $effectiveInstallTimeoutSeconds=1;$VmName='fixture';$GuestUser='fixture';$GuestPassword='fixture';$argumentLine=''
 function Start-Process { Set-Content $StdoutPath ("[guest-installer] script=$owned`n{}"); $p=[pscustomobject]@{ExitCode=0};$p|Add-Member ScriptMethod WaitForExit {param($ms) return $true};return $p }
 function Write-HostRunnerTiming {}
 function Test-ManagedInstallResultSucceeded { return $script:valid }
 function Stop-TimedOutGuestManagedInstaller { param($TargetVmName,$TargetGuestUser,$TargetGuestPassword,$StartedAt,$InstallerScriptPath) $script:cleaned=$InstallerScriptPath;return @() }
 $start=$source.IndexOf('$exitCode = 0');$end=$source.IndexOf('Set-Content -LiteralPath $ExitCodePath',$start)
 $core=$source.Substring($start,$end-$start)
 $script:valid=$false;$script:cleaned=$null
 Invoke-Expression $core
 if($exitCode -ne 1 -or $script:cleaned -ne $owned){throw 'Zero exit without success evidence must clean its owned guest'}
 Set-Content $StderrPath ''
 $script:valid=$true;$script:cleaned=$null
 Invoke-Expression $core
 if($exitCode -ne 0 -or $null -ne $script:cleaned){throw 'Successful installer must not be reaped'}
 'PASS: exact owned process only; missing identity preserved; false zero exit cleaned; success preserved.'
} finally {Remove-Item -LiteralPath $dir -Recurse -Force}
