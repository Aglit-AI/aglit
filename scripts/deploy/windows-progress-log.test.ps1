$ErrorActionPreference='Stop'
$source=Get-Content (Join-Path $PSScriptRoot 'install-managed-windows-app.ps1') -Raw
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
$f=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Add-GuestTiming'},$true)
Invoke-Expression $f.Extent.Text
$progressPath=Join-Path $env:TEMP ('aglit-progress-test-'+[guid]::NewGuid().ToString('N')+'.log')
$guestInstallStartedAt=Get-Date;$guestTimings=New-Object 'System.Collections.Generic.List[object]'
$locked=$null
try {
 $ErrorActionPreference='Continue'
 $locked=[IO.File]::Open($progressPath,[IO.FileMode]::Create,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 $output=@(& {Add-GuestTiming -Name locked -StartedAt (Get-Date)} 2>&1)
 if($output.Count -ne 0){throw 'Progress log failure leaked onto the remoting error stream'}
 if($guestTimings.Count -ne 1){throw 'Timing was lost in memory'}
 $locked.Dispose();$locked=$null
 Add-GuestTiming -Name recovered -StartedAt (Get-Date)
 if([IO.File]::ReadAllText($progressPath) -notmatch 'name=recovered'){throw 'Progress did not recover after reader released lock'}
 'PASS: locked progress log never fails installation; later writes recover.'
} finally {
 $ErrorActionPreference='Stop'
 if($locked){$locked.Dispose()}
 if(Test-Path $progressPath){Remove-Item $progressPath -Force}
}
