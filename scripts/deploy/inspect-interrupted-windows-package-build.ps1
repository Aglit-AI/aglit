$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$PSModuleAutoloadingPreference='None'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
foreach($name in @('Microsoft.PowerShell.Utility','Microsoft.PowerShell.Management','Microsoft.PowerShell.Security','CimCmdlets')){Import-Module ('C:\Windows\System32\WindowsPowerShell\v1.0\Modules\'+$name+'\'+$name+'.psd1') -Global -ErrorAction Stop}
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
function Need($v){if(!$v){throw 'Unavailable'}}
function Closed($v,[string[]]$keys){Need ($null-ne$v-and((@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join',')))}
Closed $r @('request','requestFile','requestSha256','sourceRoot','sourceRevision','sourceFiles','inputFiles','workspace','typeSource','requesterPid','node')
$treeSource=@'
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
public sealed class AglitInterruptedCurrentTree : System.IDisposable {
 [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)] struct Io {public System.IntPtr Status;public System.UIntPtr Count;}
 [System.Runtime.InteropServices.DllImport("ntdll.dll")] static extern int NtQueryDirectoryFile(Microsoft.Win32.SafeHandles.SafeFileHandle file,System.IntPtr evt,System.IntPtr apc,System.IntPtr context,out Io io,System.IntPtr buffer,uint length,int kind,[System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.U1)]bool single,System.IntPtr name,[System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.U1)]bool restart);
 readonly System.Collections.Generic.List<AglitPublicationRetirement.Held> held=new System.Collections.Generic.List<AglitPublicationRetirement.Held>();
 readonly System.Collections.Generic.List<AglitPublicationRetirement.Held> directories=new System.Collections.Generic.List<AglitPublicationRetirement.Held>();
 readonly System.Diagnostics.Stopwatch clock=System.Diagnostics.Stopwatch.StartNew();
 public int Directories,Files;public string Blocker;
 void Need(bool v,string code){if(!v){Blocker=code;throw new System.InvalidOperationException();}}
 string[] Names(AglitPublicationRetirement.Held directory){
  var names=new System.Collections.Generic.List<string>();var seen=new System.Collections.Generic.HashSet<string>(System.StringComparer.OrdinalIgnoreCase);System.IntPtr buffer=System.Runtime.InteropServices.Marshal.AllocHGlobal(65536);
  try{bool restart=true;for(int page=0;;page++){Need(page<4096&&clock.ElapsedMilliseconds<45000,"inventory-budget");Io io;int status=NtQueryDirectoryFile(directory.Handle,System.IntPtr.Zero,System.IntPtr.Zero,System.IntPtr.Zero,out io,buffer,65536,12,false,System.IntPtr.Zero,restart);restart=false;if(unchecked((uint)status)==0x80000006)break;Need(status==0&&io.Count.ToUInt64()<=65536,"directory-or-output-in-use");int offset=0;for(;;){Need(offset+12<=(long)io.Count.ToUInt64(),"directory-or-output-in-use");int next=System.Runtime.InteropServices.Marshal.ReadInt32(buffer,offset),length=System.Runtime.InteropServices.Marshal.ReadInt32(buffer,offset+8);Need(length>0&&length<=8192&&length%2==0&&offset+12+length<=(long)io.Count.ToUInt64(),"directory-or-output-in-use");string name=System.Runtime.InteropServices.Marshal.PtrToStringUni(System.IntPtr.Add(buffer,offset+12),length/2);if(name!="."&&name!=".."){Need(seen.Add(name)&&names.Count<262144&&name.IndexOfAny(new char[]{'\\','/'})<0,"inventory-budget");names.Add(name);}if(next==0)break;Need(next>=12+length&&offset+next<(long)io.Count.ToUInt64(),"directory-or-output-in-use");offset+=next;}}directory.Current();return names.ToArray();}finally{System.Runtime.InteropServices.Marshal.FreeHGlobal(buffer);}
 }
 public void Inspect(string root,string workspace,string sid){
  var pending=new System.Collections.Generic.Stack<string>();pending.Push(root);
  while(pending.Count>0){Need(Directories<65536&&Files<262144&&clock.ElapsedMilliseconds<45000,"inventory-budget");string directory=pending.Pop();AglitPublicationRetirement.Held h;
   try{h=new AglitPublicationRetirement.Held(directory,sid,true,false,System.String.Equals(directory,System.IO.Path.Combine(root,".deploy-state"),System.StringComparison.OrdinalIgnoreCase));held.Add(h);directories.Add(h);}catch{Blocker="directory-or-output-in-use";throw;}Directories++;
   foreach(string name in Names(h)){Need(Directories+pending.Count<65536&&Files<262144&&clock.ElapsedMilliseconds<45000,"inventory-budget");string file=System.IO.Path.Combine(directory,name);var attr=System.IO.File.GetAttributes(file);Need((attr&System.IO.FileAttributes.ReparsePoint)==0,"reparse-projection-unavailable");
    if((attr&System.IO.FileAttributes.Directory)!=0)pending.Push(file);else{Files++;if(file.StartsWith(workspace+"\\",System.StringComparison.OrdinalIgnoreCase)){try{held.Add(new AglitPublicationRetirement.Held(file,sid,false,true,false));}catch{Blocker="directory-or-output-in-use";throw;}}}
   }
  }
  // Admit children before closing parent sharing; otherwise our own parent
  // handle prevents the child's normalized-path query. Upgrade deepest first.
  for(int i=directories.Count-1;i>=0;i--){var before=directories[i];before.Current();int at=held.IndexOf(before);before.Dispose();AglitPublicationRetirement.Held next=null;try{next=new AglitPublicationRetirement.Held(before.Path,sid,true,true,String.Equals(before.Path,System.IO.Path.Combine(root,".deploy-state"),StringComparison.OrdinalIgnoreCase));Need(next.Identity==before.Identity&&next.SecuritySha256==before.SecuritySha256,"directory-or-output-in-use");held[at]=next;}catch{if(next!=null)next.Dispose();Blocker="directory-or-output-in-use";throw;}}
  Current();
 }
 public void Current(){foreach(var h in held)h.Current();}
 public void Dispose(){for(int i=held.Count-1;i>=0;i--)held[i].Dispose();held.Clear();}
}
'@
Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.typeSource))+$treeSource)
$held=[Collections.Generic.List[IDisposable]]::new()
$tree=$null
$phase='original-identity-unavailable'
$result=[ordered]@{kind='aglit-interrupted-windows-package-build-current-quiescence-v1';nativePid=$PID;checkedAt='';ready=$false;blocker=$null;ownedProcesses=0;unknownSidRows=0;provenExitedRows=0;directories=0;files=0;ownedJunctions=0;historicalDescendantClosureVerified=$false;sourceFileHandleClosureVerified=$false;dataMappingClosureVerified=$false;globalProcessCompletenessClaimed=$false;stateMutationPerformed=$false;publicationAuthority=$false;applySupported=$false}
function Hold([string]$file,[bool]$directory,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($file,$script:sid,$directory,$false,$private);$held.Add($h);return $h}
function Recheck{foreach($h in $held){$h.Current()};if($tree){$tree.Current()}}
function Parents([string]$file,[bool]$private){$parent=[IO.Path]::GetDirectoryName($file);$first=$true;while($parent-and$parent-ine[IO.Path]::GetPathRoot($parent)){if($parent-ine$r.request.sourceRoot-and!$parent.StartsWith($r.request.sourceRoot+'\',[StringComparison]::OrdinalIgnoreCase)){$null=Hold $parent $true ($private-and$first)};$first=$false;$next=[IO.Path]::GetDirectoryName($parent);if($next-ceq$parent){break};$parent=$next}}
function TaskBinding{
 $service=New-Object -ComObject 'Schedule.Service';$service.Connect();$task=$service.GetFolder('\').GetTask('Aglit-Package-CD');Need (!$task.Enabled-and$task.GetInstances(0).Count-eq0-and$task.Definition.Actions.Count-eq1)
 $principal=$task.Definition.Principal;Need ([int]$principal.LogonType-eq3-and[int]$principal.RunLevel-eq0)
 $user=[string]$principal.UserId;if($user.StartsWith('S-')){$principalSid=$user}else{$principalSid=([Security.Principal.NTAccount]::new($user)).Translate([Security.Principal.SecurityIdentifier]).Value};Need ($principalSid-ceq$sid)
 $a=$task.Definition.Actions.Item(1);Need ([int]$a.Type-eq0-and$a.Path-ieq'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe')
 $action=[ordered]@{type=0;execute=[string]$a.Path;arguments=[string]$a.Arguments;workingDirectory=[string]$a.WorkingDirectory};$actionText=$action|ConvertTo-Json -Compress;Need ([AglitPublicationRetirement]::Hash([Text.Encoding]::UTF8.GetBytes($actionText))-ceq$r.request.taskActionSha256)
 Need ([string]$a.Arguments-cmatch'^-NoLogo -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/]+=*)$');$script=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]));Need ($script-cmatch"\A\`$data = \[Text.Encoding\]::UTF8.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/]+=*)'\)\) \| ConvertFrom-Json")
 $encoded=$Matches[1];$data=[Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($encoded))|ConvertFrom-Json;Closed $data @('config','cwd','log','node','path','runner')
 $expected='$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('''+$encoded+''')) | ConvertFrom-Json'+"`n"+'$env:PATH = $data.path'+"`n"+'Set-Location -LiteralPath $data.cwd'+"`n"+'& $data.node $data.runner --config $data.config *>> $data.log'+"`n"+'exit $LASTEXITCODE'+"`n"
 Need ($script-ceq$expected-and$data.config-ceq$r.request.configPath-and$data.node-ieq$r.node-and$data.runner-ieq(Join-Path $data.cwd 'packages\pipeline-app\scripts\package-cd.cjs'))
}
function ReferenceFree([string]$image,[string]$arguments,[string[]]$aliases){foreach($alias in $aliases){Need ($image.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0-and$arguments.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0)}}
function Census{
 $script:phase='process-census-unavailable';$seen=[AglitPublicationRetirement]::SidRows($true,[AglitPublicationRetirement]::Session($r.requesterPid));$rows=@(Get-CimInstance Win32_Process -OperationTimeoutSec 10);Need ($rows.Count-gt0-and$rows.Count-le4096);$byPid=@{};foreach($p in $rows){Need (!$byPid.ContainsKey([int]$p.ProcessId));$byPid[[int]$p.ProcessId]=$p}
 $session=[AglitPublicationRetirement]::Session($r.requesterPid);$aliases=@($r.request.sourceRoot,$r.workspace,[AglitPublicationRetirement]::Alias($r.request.sourceRoot),[AglitPublicationRetirement]::Alias($r.workspace));$owned=0;$unknown=0;$exited=0
 foreach($p in $seen){if(!$p.sid){$unknown++;$result.unknownSidRows=$unknown;$script:phase='original-session-owner-unavailable';Need ($p.session-ne$session);continue};if($p.sid-cne$sid){continue};$owned++;$result.ownedProcesses=$owned;if($p.pid-eq$PID-or$p.pid-eq$r.requesterPid){continue};$script:phase='owned-process-unavailable';if(!$byPid.ContainsKey($p.pid)){Need ([AglitPublicationRetirement]::ExitedOrAbsent($p.pid));$exited++;continue};try{$native=[AglitPublicationRetirement]::Process($p.pid)}catch{if([AglitPublicationRetirement]::ExitedOrAbsent($p.pid)){$exited++;continue};throw};Need ($native.sid-ceq$sid-and[AglitPublicationRetirement]::Session($p.pid)-eq$p.session);$row=$byPid[$p.pid];$script:phase='owned-argv-unavailable';Need ($row.CommandLine-is[string]-and$row.CommandLine.Length-gt0-and$row.CommandLine.Length-le32767);$script:phase='root-reference-active';ReferenceFree $native.image $row.CommandLine $aliases;$after=[AglitPublicationRetirement]::Process($p.pid);Need ($after.birth-ceq$native.birth-and$after.sid-ceq$sid)}
 $result.ownedProcesses=$owned;$result.unknownSidRows=$unknown;$result.provenExitedRows=$exited
}
try{
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;Need ($sid-ceq$r.request.runtimeSid-and[Environment]::MachineName-ceq$r.request.hostname-and$r.requesterPid-is[int]-and$r.requesterPid-gt1)
 $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5;Need ($self.ParentProcessId-eq$r.requesterPid);$owner=[AglitPublicationRetirement]::Process($r.requesterPid);Need ($owner.sid-ceq$sid-and$owner.image-ieq$r.node)
 Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToUpperInvariant()-ceq$r.request.hardwareUuid);TaskBinding
 $phase='source-custody-unavailable';foreach($q in $r.sourceFiles){Closed $q @('path','sha256');Parents $q.path $false;$h=Hold $q.path $false $false;Need ($h.Digest((Get-Item -LiteralPath $q.path).Length)-ceq$q.sha256)}
 foreach($q in $r.inputFiles){Closed $q @('path','sha256');Parents $q.path $true;$h=Hold $q.path $false $true;Need ($h.Digest((Get-Item -LiteralPath $q.path).Length)-ceq$q.sha256)}
 $phase='queue-lease-unavailable';$queue=Join-Path ([IO.Path]::GetDirectoryName($r.request.configPath)) 'state\runner-lock.sqlite';$held.Add([AglitInterruptedEmptyLease]::new($queue,$sid))
 $operationFile=Join-Path ([Environment]::GetFolderPath('UserProfile')) ('.aglit-ai\release-artifacts\.package-operations-desktop-app\'+$r.request.operationId+'\operation.json');$operation=[Text.UTF8Encoding]::new($false,$true).GetString([IO.File]::ReadAllBytes($operationFile))|ConvertFrom-Json
 $phase='known-occurrence-live-or-unavailable';foreach($pidValue in @($operation.owner.pid,$operation.owner.parentPid)){Need ([AglitPublicationRetirement]::ExitedOrAbsent([int]$pidValue))}
 Census
 $phase='directory-or-output-in-use';$tree=[AglitInterruptedCurrentTree]::new();try{$tree.Inspect($r.request.sourceRoot,$r.workspace,$sid)}catch{if($tree.Blocker){$phase=$tree.Blocker};throw}
 Census;$phase='input-changed';Recheck;Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth);TaskBinding;Recheck;$result.ready=$true
}catch{$result.blocker=$phase}finally{if($tree){$result.directories=$tree.Directories;$result.files=$tree.Files;$tree.Dispose()};for($i=$held.Count-1;$i-ge0;$i--){$held[$i].Dispose()}}
$result.checkedAt=[DateTime]::UtcNow.ToString('o');$result|ConvertTo-Json -Depth 4 -Compress
