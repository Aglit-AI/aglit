$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
function Need([bool]$value){if(!$value){throw 'Original finite compiler invocation unavailable'}}
function Closed($value,[string[]]$names){Need ($null-ne$value-and(($value.PSObject.Properties.Name|Sort-Object)-join',')-ceq(($names|Sort-Object)-join','))}
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
Closed $r @('version','compiler','args','cwd','environment','ownerPid','node','capsule','typeSource','jobSource','operationId','originSha256')
Need ($r.version-eq1-and$r.ownerPid-ge2-and$r.operationId-cmatch'^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'-and$r.originSha256-cmatch'^[a-f0-9]{64}$'-and[IO.Path]::IsPathRooted($r.compiler)-and[IO.Path]::GetFileName($r.compiler)-ieq'cl.exe'-and@($r.args).Count-ge1-and@($r.args).Count-le128)
foreach($arg in $r.args){Need ($arg-is[string]-and$arg.Length-le16384-and$arg-notmatch'["\x00\r\n]'-and!$arg.EndsWith('\'))}
$environment=New-Object 'Collections.Generic.Dictionary[string,string]' ([StringComparer]::OrdinalIgnoreCase)
foreach($q in $r.environment.PSObject.Properties){Need ($q.Value-is[string]-and$q.Name.Length-ge1-and$q.Name.Length-le256-and$q.Name-notmatch'[=\x00]'-and$q.Value.Length-le32768-and$q.Value-notmatch'\x00');$environment[$q.Name]=[string]$q.Value}
Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.typeSource)))
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$self=Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
$owner=[AglitPublicationRetirement]::Process($r.ownerPid)
Need ($self.ParentProcessId-eq$r.ownerPid-and$owner.sid-ceq$sid-and$owner.image-ieq$r.node)
Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.jobSource)))
$result=[AglitWindowsPackageBuildJob]::RunCompiler($r.compiler,[string[]]$r.args,$r.cwd,$r.capsule,$environment,$r.ownerPid,[long]$owner.birth,$r.operationId,$r.originSha256)
$child=Get-Content -LiteralPath (Join-Path $r.capsule 'windows-build-job-child.json') -Raw|ConvertFrom-Json
Closed $child @('kind','version','operationId','originSha256','childPid','childBirth','assignedBeforeResume')
Need ($child.kind-ceq'aglit-original-windows-build-job-child-v1'-and$child.version-eq1-and$child.operationId-ceq$r.operationId-and$child.originSha256-ceq$r.originSha256-and$child.childPid-eq$result.ChildPid-and$child.childBirth-ceq$result.ChildBirth-and$child.assignedBeforeResume-eq$true)
$out=[IO.File]::ReadAllBytes((Join-Path $r.capsule 'windows-build.stdout'));$err=[IO.File]::ReadAllBytes((Join-Path $r.capsule 'windows-build.stderr'))
Need ($out.Length+$err.Length-le65536-and$result.JobEmptyVerified-and$result.AssignedBeforeResume)
[Console]::Out.WriteLine(([ordered]@{kind='aglit-native-compiler-result-v1';operationId=$r.operationId;originSha256=$r.originSha256;childPid=$result.ChildPid;childBirth=$result.ChildBirth;exitCode=$result.ExitCode;completionReason=$result.CompletionReason;jobEmptyVerified=$true;assignedBeforeResume=$true;helpersTerminationRequested=$result.HelpersTerminationRequested;stdout=[Convert]::ToBase64String($out);stderr=[Convert]::ToBase64String($err)}|ConvertTo-Json -Compress))
