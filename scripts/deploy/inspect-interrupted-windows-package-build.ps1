$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$PSModuleAutoloadingPreference='None'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
foreach($name in @('Microsoft.PowerShell.Utility','Microsoft.PowerShell.Management','Microsoft.PowerShell.Security','CimCmdlets')){Import-Module ('C:\Windows\System32\WindowsPowerShell\v1.0\Modules\'+$name+'\'+$name+'.psd1') -Global -ErrorAction Stop}
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
function Need($v){if(!$v){throw 'Unavailable'}}
function Closed($v,[string[]]$keys){Need ($null-ne$v-and((@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join',')))}
Closed $r @('mode','request','sourceFiles','inputFiles','archiveRoot','typeSource','newConfig','newState','intent','requesterPid','node')
Need ($r.mode-cin@('inspect','apply'))
$metadataSource=@'
public sealed class AglitInterruptedEmptyLease : IDisposable {
 [StructLayout(LayoutKind.Sequential,Pack=4)] struct Info {public uint Attr;public long Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder result,uint length,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",SetLastError=true)] static extern uint GetSecurityInfo(SafeFileHandle h,int type,uint requested,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
 readonly SafeFileHandle handle;readonly string path,sid,security;readonly Info initial;
 Info Meta(){Info i=default(Info);AglitPublicationRetirement.Need(!handle.IsInvalid&&GetFileInformationByHandle(handle,out i)&&(i.Attr&0x410)==0&&i.Links==1&&i.HighSize==0&&i.LowSize==0);var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(handle,b,32768,0);AglitPublicationRetirement.Need(n>0&&n<32768&&String.Equals(b.ToString(),@"\\?\"+path,StringComparison.OrdinalIgnoreCase));return i;}
 string Security(){IntPtr o,g,d,s,p;AglitPublicationRetirement.Need(GetSecurityInfo(handle,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);AglitPublicationRetirement.Need(n>=20&&n<=65536);var bytes=new byte[n];Marshal.Copy(p,bytes,0,(int)n);var acl=new RawSecurityDescriptor(bytes,0);AglitPublicationRetirement.Need(acl.Owner!=null&&acl.Owner.Value==sid&&acl.DiscretionaryAcl!=null);foreach(GenericAce raw in acl.DiscretionaryAcl){var ace=raw as CommonAce;AglitPublicationRetirement.Need(ace!=null&&!ace.IsCallback&&ace.OpaqueLength==0&&ace.AceQualifier==AceQualifier.AccessAllowed&&(ace.SecurityIdentifier.Value==sid||ace.SecurityIdentifier.Value=="S-1-5-18"));}return AglitPublicationRetirement.Hash(bytes);}finally{LocalFree(p);}}
 public AglitInterruptedEmptyLease(string file,string who){AglitPublicationRetirement.Canonical(file);path=file;sid=who;handle=CreateFile(file,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{initial=Meta();security=Security();Current();}catch{handle.Dispose();throw;}}
 public void Current(){var i=Meta();AglitPublicationRetirement.Need(i.Volume==initial.Volume&&i.HighIndex==initial.HighIndex&&i.LowIndex==initial.LowIndex&&i.Created==initial.Created&&Security()==security);}
 public void Dispose(){handle.Dispose();}
}
public sealed class AglitInterruptedMetadata : IDisposable {
 [StructLayout(LayoutKind.Sequential,Pack=4)] struct Info {public uint Attr;public long Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info value);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder value,uint length,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle handle,int type,uint flags,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle handle,int kind,byte[] value,uint bytes);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFileAttributes(string path);
 readonly SafeFileHandle handle;readonly FileStream stream;readonly string sid,sha256,security;readonly Info initial;string path;
 public static void Absent(string path){AglitPublicationRetirement.Canonical(path);uint value=GetFileAttributes(path);int error=Marshal.GetLastWin32Error();AglitPublicationRetirement.Need(value==0xffffffffu&&(error==2||error==3));}
 Info Meta(){Info value=default(Info);AglitPublicationRetirement.Need(!handle.IsInvalid&&GetFileInformationByHandle(handle,out value)&&(value.Attr&0x410)==0&&value.Links==1&&value.HighSize==0&&value.LowSize>0&&value.LowSize<=65536);var name=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(handle,name,32768,0);AglitPublicationRetirement.Need(n>0&&n<32768&&String.Equals(name.ToString(),@"\\?\"+path,StringComparison.OrdinalIgnoreCase));return value;}
 string Security(){IntPtr o,g,d,s,p;AglitPublicationRetirement.Need(GetSecurityInfo(handle,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);AglitPublicationRetirement.Need(n>=20&&n<=65536);var bytes=new byte[n];Marshal.Copy(p,bytes,0,(int)n);var acl=new RawSecurityDescriptor(bytes,0);AglitPublicationRetirement.Need(acl.Owner!=null&&acl.Owner.Value==sid&&acl.DiscretionaryAcl!=null);foreach(GenericAce raw in acl.DiscretionaryAcl){var ace=raw as CommonAce;AglitPublicationRetirement.Need(ace!=null&&!ace.IsCallback&&ace.OpaqueLength==0&&ace.AceQualifier==AceQualifier.AccessAllowed&&(ace.SecurityIdentifier.Value==sid||ace.SecurityIdentifier.Value=="S-1-5-18"));}return AglitPublicationRetirement.Hash(bytes);}finally{LocalFree(p);}}
 public AglitInterruptedMetadata(string file,string who,string expected){AglitPublicationRetirement.Canonical(file);path=file;sid=who;sha256=expected;handle=CreateFile(file,0x80030000u,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{initial=Meta();security=Security();stream=new FileStream(handle,FileAccess.Read,4096,false);Current();}catch{handle.Dispose();throw;}}
 public void Current(){var value=Meta();AglitPublicationRetirement.Need(value.Volume==initial.Volume&&value.HighIndex==initial.HighIndex&&value.LowIndex==initial.LowIndex&&value.Created==initial.Created&&value.Written==initial.Written&&value.LowSize==initial.LowSize&&Security()==security);stream.Position=0;using(var hash=SHA256.Create())AglitPublicationRetirement.Need(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==sha256);}
 public void Rename(string destination){Current();Absent(destination);AglitPublicationRetirement.Canonical(destination);byte[] name=Encoding.Unicode.GetBytes(destination),value=new byte[20+name.Length];Buffer.BlockCopy(BitConverter.GetBytes(name.Length),0,value,16,4);Buffer.BlockCopy(name,0,value,20,name.Length);if(!SetFileInformationByHandle(handle,3,value,(uint)value.Length))throw new Win32Exception(Marshal.GetLastWin32Error());path=destination;Current();}
 public void Dispose(){if(stream!=null)stream.Dispose();else handle.Dispose();}
}

'@

Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.typeSource))+$metadataSource)
$held=[Collections.Generic.List[IDisposable]]::new()
$metadata=@{}
$phase='original-identity-unavailable'
$newConfig=[Convert]::FromBase64String($r.newConfig)
$newState=[Convert]::FromBase64String($r.newState)
$intent=[Convert]::FromBase64String($r.intent)
Need ($newConfig.Length-gt0-and$newConfig.Length-le65536-and$newState.Length-gt0-and$newState.Length-le65536-and$intent.Length-gt0-and$intent.Length-le65536)
$result=[ordered]@{kind='aglit-interrupted-windows-new-source-native-v1';nativePid=$PID;custodyRole=$null;custodyIndex=$null;custodyStep=$null;custodyParentDepth=$null;nativeErrorClass=$null;nativeErrorCode=$null;checkedAt='';ready=$false;blocker=$null;applied=$false;archiveRoot=$null;newConfigSha256=[AglitPublicationRetirement]::Hash($newConfig);newStateSha256=[AglitPublicationRetirement]::Hash($newState);handoffSha256=$null;oldOutcome='interrupted-unsettled';oldFailureCommandClosed=$false;historicalDescendantClosureVerified=$false;oldSourceMutationPerformed=$false;publicationAuthority=$false;taskEnablePerformed=$false}
function Hold([string]$file,[bool]$directory,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($file,$sid,$directory,$false,$private);$held.Add($h);return $h}
function Parents([string]$file,[bool]$private){$parent=[IO.Path]::GetDirectoryName($file);$first=$true;$depth=0;while($parent-and$parent-ine[IO.Path]::GetPathRoot($parent)){$result.custodyStep='parent';$result.custodyParentDepth=$depth;$null=Hold $parent $true ($private-and$first);$first=$false;$depth++;$parent=[IO.Path]::GetDirectoryName($parent)}}
function Recheck{foreach($h in $held){$h.Current()};foreach($h in $metadata.Values){$h.Current()}}
function Fresh{[AglitInterruptedMetadata]::Absent((Join-Path $r.request.nextSourceRoot '.deploy-state\desktop-app-package.json'))}
function WriteNew([string]$file,[byte[]]$bytes){
 $proof=[AglitControllerBuildCustody]::WritePrivateFile($file,$sid,$bytes)
 Need ($proof.sha256-ceq[AglitPublicationRetirement]::Hash($bytes))
 $h=Hold $file $false $true
 Need ($h.Digest($bytes.Length)-ceq$proof.sha256)
 return $proof.sha256
}
function NewPrivateDirectory([string]$directory){
 if([IO.Directory]::Exists($directory)){$null=Hold $directory $true $true}
 else{[AglitInterruptedMetadata]::Absent($directory);$null=[AglitControllerBuildCustody]::NewDirectory($directory,$sid);$null=Hold $directory $true $true}
}
function TaskBinding{
 $service=New-Object -ComObject 'Schedule.Service';$service.Connect();$task=$service.GetFolder('\').GetTask('Aglit-Package-CD');Need (!$task.Enabled-and$task.GetInstances(0).Count-eq0-and$task.Definition.Actions.Count-eq1)
 $principal=$task.Definition.Principal;Need ([int]$principal.LogonType-eq3-and[int]$principal.RunLevel-eq0)
 $user=[string]$principal.UserId;if($user.StartsWith('S-')){$principalSid=$user}else{$principalSid=([Security.Principal.NTAccount]::new($user)).Translate([Security.Principal.SecurityIdentifier]).Value};Need ($principalSid-ceq$sid)
  $a=$task.Definition.Actions.Item(1);Need ([int]$a.Type-eq0)
 $action=[ordered]@{type=0;execute=[string]$a.Path;arguments=[string]$a.Arguments;workingDirectory=[string]$a.WorkingDirectory};$actionText=$action|ConvertTo-Json -Compress;Need ([AglitPublicationRetirement]::Hash([Text.Encoding]::UTF8.GetBytes($actionText))-ceq$r.request.taskActionSha256)
  if($r.request.kind-ceq'aglit-interrupted-windows-package-build-running-attempt-request-v1'){
   $base=[IO.Path]::GetDirectoryName($r.request.configPath);$launcher=Join-Path $base 'no-console-launcher.py';$dataFile=Join-Path $base 'no-console-launch.json'
   Need ($a.Path-ieq'C:\Python314\pythonw.exe'-and$a.Arguments-ceq('"'+$launcher+'"')-and$a.WorkingDirectory-ieq$base)
   foreach($binding in @(@('task-launcher',$launcher,$r.request.taskLauncherSha256),@('task-data',$dataFile,$r.request.taskDataSha256))){
    $q=@($r.inputFiles|Where-Object role -CEQ $binding[0]);Need ($q.Count-eq1);Closed $q[0] @('role','path','sha256');Need ($q[0].path-ceq$binding[1]-and$q[0].sha256-ceq$binding[2])
    Parents $q[0].path $true;$h=Hold $q[0].path $false $true;Need ($h.Digest((Get-Item -LiteralPath $q[0].path).Length)-ceq$binding[2])
   }
   $dataBytes=[IO.File]::ReadAllBytes($dataFile);Need ([AglitPublicationRetirement]::Hash($dataBytes)-ceq$r.request.taskDataSha256)
   $launch=[Text.UTF8Encoding]::new($false,$true).GetString($dataBytes)|ConvertFrom-Json;Closed $launch @('kind','powershell','arguments','cwd')
   Need ($launch.kind-ceq'aglit-local-package-cd-no-console-v1'-and$launch.powershell-ceq'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'-and$launch.arguments-is[array]-and$launch.arguments.Count-eq7)
   $flags=@('-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand');for($i=0;$i-lt$flags.Count;$i++){Need ($launch.arguments[$i]-is[string]-and$launch.arguments[$i]-ceq$flags[$i])}
   Need ($launch.arguments[6]-is[string]-and$launch.arguments[6]-cmatch'^[A-Za-z0-9+/]+=*$');$script=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($launch.arguments[6]))
  }else{
   Need ($a.Path-ieq'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'-and[string]$a.Arguments-cmatch'^-NoLogo -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/]+=*)$');$script=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
  }
  Need ($script-cmatch"\A\`$data = \[Text.Encoding\]::UTF8.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/]+=*)'\)\) \| ConvertFrom-Json")
 $encoded=$Matches[1];$data=[Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($encoded))|ConvertFrom-Json;Closed $data @('config','cwd','log','node','path','runner')
 $expected='$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('''+$encoded+''')) | ConvertFrom-Json'+"`n"+'$env:PATH = $data.path'+"`n"+'Set-Location -LiteralPath $data.cwd'+"`n"+'& $data.node $data.runner --config $data.config *>> $data.log'+"`n"+'exit $LASTEXITCODE'+"`n"
 Need ($script-ceq$expected-and$data.config-ceq$r.request.configPath-and$data.node-ieq$r.node-and$data.runner-ieq(Join-Path $data.cwd 'packages\pipeline-app\scripts\package-cd.cjs'))
  if($r.request.kind-ceq'aglit-interrupted-windows-package-build-running-attempt-request-v1'){Need ($launch.cwd-ceq$data.cwd);Recheck}
}

try{
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 Need ($sid-ceq$r.request.runtimeSid-and[Environment]::MachineName-ceq$r.request.hostname-and$r.requesterPid-is[int]-and$r.requesterPid-gt1)
 $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
 Need ($self.ParentProcessId-eq$r.requesterPid)
 $owner=[AglitPublicationRetirement]::Process($r.requesterPid)
 Need ($owner.sid-ceq$sid-and$owner.image-ieq$r.node)
 Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToUpperInvariant()-ceq$r.request.hardwareUuid)
 TaskBinding
 $phase='source-custody-unavailable'
  $index=0
 foreach($q in $r.sourceFiles){Closed $q @('path','sha256');$result.custodyRole='source';$result.custodyIndex=$index;Parents $q.path $false;$result.custodyStep='file';$result.custodyParentDepth=$null;$h=Hold $q.path $false $false;$result.custodyStep='digest';Need ($h.Digest((Get-Item -LiteralPath $q.path).Length)-ceq$q.sha256);$index++}
 $index=0
 foreach($q in $r.inputFiles){
  Closed $q @('role','path','sha256');$result.custodyRole=$q.role;$result.custodyIndex=$index;Parents $q.path $true;$result.custodyStep='file';$result.custodyParentDepth=$null
  if($r.mode-ceq'apply'-and$q.role-cin@('config','state')){$metadata[$q.role]=[AglitInterruptedMetadata]::new($q.path,$sid,$q.sha256)}
  else{$h=Hold $q.path $false $true;$result.custodyStep='digest';Need ($h.Digest((Get-Item -LiteralPath $q.path).Length)-ceq$q.sha256)}
  $index++
 }
 $result.custodyRole=$null;$result.custodyIndex=$null;$result.custodyStep=$null;$result.custodyParentDepth=$null
 $phase='queue-lease-unavailable'
 $stateRoot=Join-Path ([IO.Path]::GetDirectoryName($r.request.configPath)) 'state'
 $held.Add([AglitInterruptedEmptyLease]::new((Join-Path $stateRoot 'runner-lock.sqlite'),$sid))
 $phase='fresh-source-unavailable'
 Parents $r.request.nextSourceRoot $false
 $null=Hold $r.request.nextSourceRoot $true $false
 Fresh
 $phase='input-changed'
 Recheck;TaskBinding
 Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)
 if($r.mode-ceq'apply'){
  $phase='handoff-partial'
  $result.archiveRoot=$r.archiveRoot
  NewPrivateDirectory (Join-Path $stateRoot 'interrupted-build-handoffs')
  [AglitInterruptedMetadata]::Absent($r.archiveRoot)
  NewPrivateDirectory $r.archiveRoot
  $null=WriteNew (Join-Path $r.archiveRoot 'intent.json') $intent
  Recheck;TaskBinding;Fresh
  $metadata.config.Rename((Join-Path $r.archiveRoot 'original-config.json'))
  $null=WriteNew $r.request.configPath $newConfig
  Recheck;TaskBinding
  $statePath=Join-Path $stateRoot ($r.request.targetId+'.json')
  $metadata.state.Rename((Join-Path $r.archiveRoot 'original-state.json'))
  $null=WriteNew $statePath $newState
  Recheck;TaskBinding;Fresh
  $record=[ordered]@{kind='aglit-interrupted-windows-new-source-handoff-v1';requestSha256=[AglitPublicationRetirement]::Hash([IO.File]::ReadAllBytes(($r.inputFiles|Where-Object role -CEQ 'request').path));intentSha256=[AglitPublicationRetirement]::Hash($intent);oldConfigSha256=$r.request.configSha256;oldStateSha256=$r.request.stateSha256;newConfigSha256=$result.newConfigSha256;newStateSha256=$result.newStateSha256;oldSourceRoot=$r.request.sourceRoot;oldSource=$r.request.sourceCommit;newSourceRoot=$r.request.nextSourceRoot;newSource=$r.request.nextSource;targetId=$r.request.targetId;taskActionSha256=$r.request.taskActionSha256;oldOutcome='interrupted-unsettled';oldFailureCommandClosed=$false;historicalDescendantClosureVerified=$false;oldSourceMutationPerformed=$false;publicationAuthority=$false;taskEnablePerformed=$false;appliedAt=[DateTime]::UtcNow.ToString('o')}
  $recordBytes=[Text.UTF8Encoding]::new($false,$true).GetBytes(($record|ConvertTo-Json -Depth 4 -Compress)+"`n")
  $result.handoffSha256=WriteNew (Join-Path $r.archiveRoot 'handoff.json') $recordBytes
  Recheck;TaskBinding
  $result.applied=$true
 }
 $result.ready=$true
}catch{$result.blocker=$phase;$errorValue=$_.Exception;while($errorValue.InnerException){$errorValue=$errorValue.InnerException};$errorName=$errorValue.GetType().Name;$result.nativeErrorClass=if($errorName-cin@('InvalidOperationException','Win32Exception','UnauthorizedAccessException','IOException','RuntimeException')){$errorName}else{'Other'};if($errorValue-is[ComponentModel.Win32Exception]){$result.nativeErrorCode=$errorValue.NativeErrorCode}}finally{
 foreach($h in $metadata.Values){$h.Dispose()}
 for($i=$held.Count-1;$i-ge0;$i--){$held[$i].Dispose()}
}
$result.checkedAt=[DateTime]::UtcNow.ToString('o')
$result|ConvertTo-Json -Depth 4 -Compress
