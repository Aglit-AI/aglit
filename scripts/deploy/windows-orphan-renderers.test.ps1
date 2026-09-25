$ErrorActionPreference='Stop'
$source=Get-Content (Join-Path $PSScriptRoot 'remove-managed-windows-deployments.ps1') -Raw
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
foreach($name in @('Get-ManagedLiveProcess','Remove-ManagedOrphanRenderers')){
 $f=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
 Invoke-Expression $f.Extent.Text
}
$root='C:\fixture\.aglit-deploys';$owned=$root+'\generations\deploy-20260924-010101-12345678\Aglit AI.exe'
$created=[datetime]::Now.AddHours(-1);$before=[datetime]::Now
$script:killed=@();$script:rows=@();$script:live=@{}
foreach($id in 101..109){
 $path=if($id -eq 103){'C:\foreign\Aglit AI.exe'}elseif($id -eq 109){$root+'\generations\unmanaged\Aglit AI.exe'}else{$owned}
 $cmd=if($id -eq 104){'--aglit-runtime-supervisor'}else{'--type=renderer'}
 $started=if($id -eq 107){$before.AddMinutes(1)}else{$created}
 $script:rows += [pscustomobject]@{ProcessId=$id;ParentProcessId=($id+100);ExecutablePath=$path;CommandLine=$cmd;CreationDate=$started}
 $liveStart=if($id -eq 105){$started.AddMilliseconds(10)}else{$started}
 $p=[pscustomobject]@{Id=$id;StartTime=$liveStart;MainModule=[pscustomobject]@{FileName=$path}}
 $p|Add-Member ScriptMethod Kill {$script:killed += $this.Id}
 $script:live[$id]=$p
}
$script:live[202]=[pscustomobject]@{StartTime=$created.AddMinutes(-1)}
$script:live[206]=[pscustomobject]@{StartTime=$created.AddMinutes(1)}
function Get-CimInstance {return $script:rows}
function Get-Process {param($Id) if($Id -eq 208){throw 'Access denied to parent identity'};return $script:live[[int]$Id]}
$null=Remove-ManagedOrphanRenderers -DeployRoot $root -Before $before -DryRun
if($script:killed.Count){throw 'Dry run stopped a process'}
$null=Remove-ManagedOrphanRenderers -DeployRoot $root -Before $before
if(($script:killed -join ',') -ne '101,106'){throw ('Wrong renderer selection: '+($script:killed -join ','))}
'PASS: only exact old managed renderers with exited/reused parents stopped; live parents, PID reuse, new processes, providers, foreign paths, unknown parent identity and dry run preserved.'
