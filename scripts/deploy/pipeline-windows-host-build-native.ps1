# Read-only original Windows host build closure. Never modifies tasks, VMs or files.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1' -ErrorAction Stop
function Need([bool]$Ok){if(-not$Ok){throw 'Original Windows pre-output build custody unavailable'}}
$raw=[Console]::In.ReadToEnd();Need ($raw.Length-ge1-and$raw.Length-le32768);$r=$raw|ConvertFrom-Json
$keys=@('requesterPid','listenerPid','script','ownerPid','jobId','pipelineRoot','workspace','stateDirectory','source')
Need ((@($r.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join','))
foreach($name in @('requesterPid','listenerPid','ownerPid')){Need ($r.$name-is[int]-and$r.$name-gt1)}
Need ($r.jobId-cmatch'^[a-f0-9-]{36}$'-and$r.source-cmatch'^[a-f0-9]{40}$')
foreach($name in @('script','pipelineRoot','workspace','stateDirectory')){Need ($r.$name-is[string]-and$r.$name-cmatch'^[A-Za-z]:\\'-and[IO.Path]::GetFullPath($r.$name)-ceq$r.$name-and$r.$name-notmatch'[\x00-\x1f\x7f"<>|?*]')}
Need ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value-ceq'S-1-5-21-1778931381-4266543411-850914771-1001')
Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToLowerInvariant()-ceq'89a8789a-a446-7914-ad3d-d843ae4e4089')
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5;Need ($self.ParentProcessId-eq$r.requesterPid)
$worker=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.requesterPid) -OperationTimeoutSec 5
Need ($worker.ParentProcessId-eq$r.listenerPid-and$worker.CommandLine-ceq('"C:\Program Files\nodejs\node.exe" '+$r.script+' execute-build'))
Need (@(Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.ownerPid) -OperationTimeoutSec 5).Count-eq0)
$nodes=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -OperationTimeoutSec 5);Need ($nodes.Count-le64)
foreach($node in $nodes){Need ($null-ne$node.CommandLine);if($node.ProcessId-ne$r.requesterPid){Need (([string]$node.CommandLine).IndexOf([string]$r.jobId,[StringComparison]::OrdinalIgnoreCase)-lt0-and([string]$node.CommandLine)-notmatch'pipeline-runner\.cjs"?\s+(execute-build|build)(\s|$)')}}
$sources=@((Join-Path $r.pipelineRoot 'h\s'),(Join-Path $r.pipelineRoot 'h\reusable-v1\source'),(Join-Path $r.pipelineRoot ('h\sources\'+$r.source+'\source')),(Join-Path $r.pipelineRoot 'host-app\win32-x64-node24-host-source-v4\reusable-v1\source'),(Join-Path $r.pipelineRoot ('host-app\win32-x64-node24-host-source-v4\sources\'+$r.source+'\source')))
foreach($source in $sources){foreach($leaf in @(('.build\customer-controller-'+$r.jobId),('release\customer-'+$r.jobId))){$target=Join-Path $source $leaf;if($leaf.StartsWith('.build\')){$target=Join-Path $source ('packages\host-app\'+$leaf)};Need (-not[IO.Directory]::Exists($target)-and-not[IO.File]::Exists($target))}}
foreach($lane in @('h','host-app\win32-x64-node24-host-source-v4')){Need (-not(Test-Path -LiteralPath (Join-Path $r.pipelineRoot ($lane+'\.build-lock'))))}
foreach($leaf in @('host-controller-releases','candidates')){foreach($suffix in @('','.json')){Need (-not(Test-Path -LiteralPath (Join-Path $r.stateDirectory ($leaf+'\'+$r.jobId+$suffix))))}}
$outputs=Join-Path $r.workspace 'outputs';if(Test-Path -LiteralPath $outputs){$item=Get-Item -Force -LiteralPath $outputs;Need ($item.PSIsContainer-and-not($item.Attributes-band[IO.FileAttributes]::ReparsePoint)-and@(Get-ChildItem -Force -LiteralPath $outputs).Count-eq0)}
Need (-not(Test-Path -LiteralPath (Join-Path $r.workspace 'source-provenance.json')))
@{closed=$true;checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}|ConvertTo-Json -Compress
