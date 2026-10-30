# Invoked only from admitted source buffers by the original waiting publisher.
# No legacy-stage adoption, process signalling, elevation or arbitrary path CLI.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$script:phase='admission'
trap {[Console]::Error.WriteLine('publication-windows-native-retirement-unavailable;phase='+$script:phase);exit 1}
if(![Environment]::Is64BitProcess -or [Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT){throw 'platform'}
$nativeSystem=[Environment]::SystemDirectory
$env:PSModulePath=Join-Path $nativeSystem 'WindowsPowerShell\v1.0\Modules'
Import-Module (Join-Path $env:PSModulePath 'CimCmdlets\CimCmdlets.psd1') -ErrorAction Stop
$script:phase='compilation'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
public static class AglitPublicationRetirement {
 [StructLayout(LayoutKind.Sequential,Pack=4)] struct Info {public uint Attr;public long Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [StructLayout(LayoutKind.Sequential)] struct IoStatus {public IntPtr Status;public UIntPtr Count;}
 [StructLayout(LayoutKind.Sequential,Pack=4)] struct UniqueProcess {public uint Pid;public long Birth;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode,Pack=4)] struct RmInfo {public UniqueProcess Process;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=256)]public string App;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=64)]public string Service;public uint Kind,Status,Session;[MarshalAs(UnmanagedType.Bool)]public bool Restartable;}
 [StructLayout(LayoutKind.Sequential)] struct WtsInfo {public uint Session,Pid;public IntPtr Name,Sid;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder result,uint length,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetLongPathName(string path,StringBuilder result,uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetShortPathName(string path,StringBuilder result,uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(SafeFileHandle h,byte[] bytes,uint length,out uint count,IntPtr overlapped);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFilePointerEx(SafeFileHandle h,long distance,out long position,uint method);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,byte[] bytes,uint length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",SetLastError=true)] static extern uint GetSecurityInfo(SafeFileHandle h,uint type,uint flags,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CommandLineToArgvW(string text,out int count);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern SafeFileHandle OpenProcess(uint access,bool inherit,int pid);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(SafeFileHandle h,out long created,out long exited,out long kernel,out long user);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool QueryFullProcessImageName(SafeFileHandle h,uint flags,StringBuilder path,ref uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(SafeFileHandle process,uint access,out SafeFileHandle token);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool ProcessIdToSessionId(uint pid,out uint session);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("wtsapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool WTSEnumerateProcessesExW(IntPtr server,ref uint level,uint session,out IntPtr rows,out uint count);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("wtsapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool WTSFreeMemoryExW(int type,IntPtr rows,uint count);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("rstrtmgr.dll",CharSet=CharSet.Unicode)] static extern uint RmStartSession(out uint session,uint flags,StringBuilder key);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("rstrtmgr.dll",CharSet=CharSet.Unicode)] static extern uint RmRegisterResources(uint session,uint files,string[] paths,uint applications,IntPtr processes,uint services,string[] names);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("rstrtmgr.dll")] static extern uint RmGetList(uint session,out uint needed,ref uint count,[In,Out]RmInfo[] rows,out uint reasons);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("rstrtmgr.dll")] static extern uint RmEndSession(uint session);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("ntdll.dll")] static extern int NtQueryDirectoryFile(SafeFileHandle file,IntPtr evt,IntPtr apc,IntPtr context,out IoStatus io,IntPtr buffer,uint length,int kind,[MarshalAs(UnmanagedType.U1)]bool single,IntPtr name,[MarshalAs(UnmanagedType.U1)]bool restart);
 public static void Need(bool value){if(!value)throw new InvalidOperationException("Native publication retirement unavailable");}
 public static string Hash(byte[] bytes){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();}
 public static void Canonical(string path){Need(!String.IsNullOrEmpty(path)&&path.Length<=4096&&System.Text.RegularExpressions.Regex.IsMatch(path,@"^[A-Za-z]:\\")&&String.Equals(Path.GetFullPath(path),path,StringComparison.OrdinalIgnoreCase));foreach(string part in path.Substring(3).Split('\\'))Need(part.Length>0&&part!="."&&part!=".."&&!part.EndsWith(".")&&!part.EndsWith(" "));}
 static Info Meta(SafeFileHandle h){Info v=default(Info);Need(!h.IsInvalid&&GetFileInformationByHandle(h,out v)&&(v.Attr&0x400)==0&&((v.Attr&0x10)!=0||v.Links==1));return v;}
 static string Native(SafeFileHandle h){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,b,32768,0);Need(n>0&&n<32768&&b.ToString().StartsWith(@"\\?\",StringComparison.Ordinal));return b.ToString().Substring(4);}
 static byte[] Security(SafeFileHandle h){IntPtr o,g,d,s,p;Need(GetSecurityInfo(h,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);Need(n>=20&&n<=65536);byte[] bytes=new byte[n];Marshal.Copy(p,bytes,0,(int)n);return bytes;}finally{LocalFree(p);}}
 static void Access(byte[] bytes,string sid,bool privateOnly,bool directory){var s=new RawSecurityDescriptor(bytes,0);Need(s.Owner!=null&&s.DiscretionaryAcl!=null);Need(privateOnly?s.Owner.Value==sid:s.Owner.Value==sid||s.Owner.Value=="S-1-5-18"||s.Owner.Value=="S-1-5-32-544");if(privateOnly&&directory)Need((s.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0);uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;foreach(GenericAce raw in s.DiscretionaryAcl){var a=raw as CommonAce;Need(a!=null&&!a.IsCallback&&a.OpaqueLength==0);if(privateOnly)Need(a.AceQualifier==AceQualifier.AccessAllowed&&(a.SecurityIdentifier.Value==sid||a.SecurityIdentifier.Value=="S-1-5-18"));else if(a.AceQualifier==AceQualifier.AccessAllowed&&((uint)a.AccessMask&writes)!=0)Need(a.SecurityIdentifier.Value==sid||a.SecurityIdentifier.Value=="S-1-5-18"||a.SecurityIdentifier.Value=="S-1-5-32-544");}}
 public sealed class Held:IDisposable {
  public readonly SafeFileHandle Handle;public readonly string Path,Identity,SecuritySha256;public readonly string Ino,BirthNs,Volume;public readonly bool Directory;readonly Info initial;readonly string sid;readonly bool privateOnly;
  public Held(string path,string who,bool directory,bool exclusive,bool privateScope){Canonical(path);Path=path;sid=who;Directory=directory;privateOnly=privateScope;Handle=CreateFile(path,(directory?0x20080u:0x80020000u)|(exclusive?0x110001u:0u),exclusive?0u:(directory?3u:1u),IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{initial=Meta(Handle);Need(((initial.Attr&0x10)!=0)==directory);var b=new StringBuilder(32768);uint n=GetLongPathName(path,b,32768);Need(n>0&&n<32768&&String.Equals(b.ToString(),path,StringComparison.OrdinalIgnoreCase)&&String.Equals(Native(Handle),path,StringComparison.OrdinalIgnoreCase));byte[] sec=Security(Handle);Access(sec,sid,privateOnly,directory);SecuritySha256=Hash(sec);Ino=(((ulong)initial.HighIndex<<32)|initial.LowIndex).ToString();BirthNs=((initial.Created-116444736000000000L)*100).ToString();Volume=initial.Volume.ToString("x8");Identity=Volume+":"+Ino+":"+initial.Created;Current();}catch{Handle.Dispose();throw;}}
  public void Current(){Info a=Meta(Handle);Need(a.Volume==initial.Volume&&a.HighIndex==initial.HighIndex&&a.LowIndex==initial.LowIndex&&a.Created==initial.Created&&a.Attr==initial.Attr&&String.Equals(Native(Handle),Path,StringComparison.OrdinalIgnoreCase)&&Hash(Security(Handle))==SecuritySha256);if(!Directory)Need(a.HighSize==initial.HighSize&&a.LowSize==initial.LowSize&&a.Written==initial.Written&&a.Links==1);}
  public string Digest(long expected){Current();Need(!Directory&&expected>0&&expected<=2147483648L&&(((long)initial.HighSize<<32)|initial.LowSize)==expected);long pos;Need(SetFilePointerEx(Handle,0,out pos,0)&&pos==0);using(var sha=SHA256.Create()){byte[] b=new byte[1048576];uint n=0;long total=0;var clock=Stopwatch.StartNew();do{Need(clock.ElapsedMilliseconds<120000&&ReadFile(Handle,b,(uint)b.Length,out n,IntPtr.Zero));total+=n;Need(total<=expected);if(n>0)sha.TransformBlock(b,0,(int)n,null,0);}while(n>0);Need(total==expected);sha.TransformFinalBlock(new byte[0],0,0);Current();return BitConverter.ToString(sha.Hash).Replace("-","").ToLowerInvariant();}}
  public string[] Names(){Need(Directory);Current();var result=new List<string>();IntPtr buffer=Marshal.AllocHGlobal(16384);try{bool restart=true;for(int page=0;;page++){Need(page<8);IoStatus io;int status=NtQueryDirectoryFile(Handle,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,out io,buffer,16384,12,false,IntPtr.Zero,restart);restart=false;if(unchecked((uint)status)==0x80000006)break;Need(status==0&&io.Count.ToUInt64()<=16384);int offset=0;for(;;){Need(offset+12<=(long)io.Count.ToUInt64());int next=Marshal.ReadInt32(buffer,offset),length=Marshal.ReadInt32(buffer,offset+8);Need(length>0&&length<=8192&&length%2==0&&offset+12+length<=(long)io.Count.ToUInt64());string name=Marshal.PtrToStringUni(IntPtr.Add(buffer,offset+12),length/2);if(name!="."&&name!=".."){Need(!result.Contains(name)&&result.Count<16);result.Add(name);}if(next==0)break;Need(next>=12+length&&offset+next<(long)io.Count.ToUInt64());offset+=next;}}Current();return result.ToArray();}finally{Marshal.FreeHGlobal(buffer);}}
  // Exact held copies only. No POSIX semantics and no readonly attribute rewrite.
  // The kernel must refuse an existing data/image mapping at this disposition.
  public void Disposition(){Current();Need(Directory?SetFileInformationByHandle(Handle,4,new byte[]{1},1):SetFileInformationByHandle(Handle,21,new byte[]{0x15,0,0,0},4));}
  public void Dispose(){Handle.Dispose();}
 }
 public sealed class Occurrence {public int pid;public string birth,sid,image;}
 public static Occurrence Process(int pid){Need(pid>1);using(var p=OpenProcess(0x1000,false,pid)){if(p.IsInvalid)throw new Win32Exception(Marshal.GetLastWin32Error());long c,e,k,u;Need(GetProcessTimes(p,out c,out e,out k,out u)&&e==0);var b=new StringBuilder(32768);uint n=32768;Need(QueryFullProcessImageName(p,0,b,ref n)&&n>0);SafeFileHandle token;Need(OpenProcessToken(p,8,out token));using(token){using(var identity=new WindowsIdentity(token.DangerousGetHandle())){Need(identity.User!=null);return new Occurrence{pid=pid,birth=c.ToString(),sid=identity.User.Value,image=b.ToString()};}}}}
 public static bool ExitedOrAbsent(int pid){Need(pid>1);using(var p=OpenProcess(0x1000,false,pid)){if(p.IsInvalid){Need(Marshal.GetLastWin32Error()==87);return true;}long c,e,k,u;Need(GetProcessTimes(p,out c,out e,out k,out u));return e!=0;}}
 public static bool Closed(int pid,long previousBirth){using(var p=OpenProcess(0x1000,false,pid)){if(p.IsInvalid){Need(Marshal.GetLastWin32Error()==87);return true;}long c,e,k,u;Need(GetProcessTimes(p,out c,out e,out k,out u));return e!=0||c>=previousBirth+10000L;}}
 public static string Alias(string path){var b=new StringBuilder(32768);uint n=GetShortPathName(path,b,32768);Need(n>0&&n<32768);return b.ToString();}
 public static string[] Arguments(string text){Need(text!=null&&text.Length<=32767);int count;IntPtr pointer=CommandLineToArgvW(text,out count);Need(pointer!=IntPtr.Zero);try{Need(count>=3&&count<=32);var args=new string[count];for(int i=0;i<count;i++){args[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer,i*IntPtr.Size));Need(args[i]!=null&&args[i].Length<=4096);}return args;}finally{LocalFree(pointer);}}
 public sealed class Observed {public int pid,session;public string sid;}
 public static int Session(int pid){uint value;Need(ProcessIdToSessionId((uint)pid,out value)&&value<=Int32.MaxValue);return (int)value;}
 public static Observed[] SidRows(bool allSessions,int session){uint level=0,count;IntPtr rows;if(!WTSEnumerateProcessesExW(IntPtr.Zero,ref level,allSessions?0xfffffffeu:(uint)session,out rows,out count))throw new Win32Exception(Marshal.GetLastWin32Error());try{Need(level==0&&count>0&&count<=4096&&rows!=IntPtr.Zero);int size=Marshal.SizeOf(typeof(WtsInfo));var result=new List<Observed>();var visited=new HashSet<uint>();for(int i=0;i<count;i++){var row=(WtsInfo)Marshal.PtrToStructure(IntPtr.Add(rows,i*size),typeof(WtsInfo));Need(row.Pid<=Int32.MaxValue&&row.Session<=Int32.MaxValue&&visited.Add(row.Pid));result.Add(new Observed{pid=(int)row.Pid,session=(int)row.Session,sid=row.Sid==IntPtr.Zero?null:new SecurityIdentifier(row.Sid).Value});}return result.ToArray();}finally{Need(WTSFreeMemoryExW(0,rows,count));}}
 public static void ProbeRestartManagerAvailability(string[] paths){CheckRestartManager(paths,0,0,false);}
 public static void ObserveRestartManagerUse(string[] paths,int allowedPid,long allowedBirth){CheckRestartManager(paths,allowedPid,allowedBirth,true);}
 static void CheckRestartManager(string[] paths,int allowedPid,long allowedBirth,bool copiedOutput){Need(paths.Length>0&&paths.Length<=5);uint session;Need(RmStartSession(out session,0,new StringBuilder(33))==0);try{Need(RmRegisterResources(session,(uint)paths.Length,paths,0,IntPtr.Zero,0,null)==0);uint needed,count=16,reasons;var rows=new RmInfo[16];uint status=RmGetList(session,out needed,ref count,rows,out reasons);Need(status==0&&reasons==0&&needed<=16&&count<=16);if(copiedOutput)for(int i=0;i<count;i++)Need(rows[i].Process.Pid==allowedPid&&rows[i].Process.Birth==allowedBirth);}finally{Need(RmEndSession(session)==0);}}
}
'@
function Need($value){[AglitPublicationRetirement]::Need([bool]$value)}
function Closed($value,[string[]]$keys){Need ($null-ne$value -and (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -ceq (@($keys|Sort-Object)-join ','))}
$raw=[Console]::In.ReadToEnd();Need ($raw.Length-gt0 -and $raw.Length-le65536)
$r=$raw|ConvertFrom-Json
Closed $r @('mode','role','sourceRoot','workspace','output','evidence','stageId','expected','assets','originalDirectory','operationSha256','completion','oldOccurrences','evidenceFiles','sourceFiles','requesterPid','node')
Need ($r.mode-cin@('preflight','capture','complete') -and $r.requesterPid-is[int] -and $r.requesterPid-gt1)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
$owner=[AglitPublicationRetirement]::Process($r.requesterPid)
Need ($self.ParentProcessId-eq$r.requesterPid -and $owner.sid-ceq$sid -and $owner.image-ieq$r.node)
Closed $r.role @('purpose','packageName','source','version','channel','signingPolicy')
Need ($r.role.purpose-cin@('deploy','verify') -and ($r.mode-ceq'preflight'-or$r.role.purpose-ceq'deploy') -and $r.role.packageName-cin@('desktop-app','host-app') -and $r.role.source-cmatch'^[a-f0-9]{40}$' -and $r.role.version-cmatch'^\d+\.\d+\.\d+$' -and $r.role.channel-cin@('canary','stable') -and $r.role.signingPolicy-cin@('signed','unsigned-user-accepted'))
$parentRow=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.requesterPid) -OperationTimeoutSec 5
$parentArgs=[AglitPublicationRetirement]::Arguments($parentRow.CommandLine)
$publisher=Join-Path $r.sourceRoot 'scripts\deploy\github-package-release.cjs'
Need (($parentArgs[0]-ieq$r.node-or$parentArgs[0]-cin@('node','node.exe')) -and [IO.Path]::GetFullPath($parentArgs[1])-ieq$publisher -and $parentArgs[2]-ceq$r.role.packageName)
$options=@{};for($n=3;$n-lt$parentArgs.Count;$n+=2){Need ($n+1-lt$parentArgs.Count -and $parentArgs[$n]-cin@('--platform','--release-dir','--source','--version','--mode','--windows-signing-policy','--channel','--resume-authority','--resume-release-id') -and !$options.ContainsKey($parentArgs[$n]));$options[$parentArgs[$n]]=$parentArgs[$n+1]}
$channel=if($options.ContainsKey('--channel')){$options['--channel']}else{'stable'};$signing=if($options.ContainsKey('--windows-signing-policy')){$options['--windows-signing-policy']}else{'signed'}
if($options.ContainsKey('--resume-authority')-or$options.ContainsKey('--resume-release-id')){Need ($r.role.purpose-ceq'deploy'-and$r.role.packageName-ceq'desktop-app'-and$channel-ceq'canary'-and$options['--resume-authority']-cmatch'^[A-Za-z]:\\'-and$options['--resume-release-id']-cmatch'^[1-9][0-9]{0,15}$')}
Need ($options['--platform']-ceq'win' -and $options['--release-dir']-ieq$r.originalDirectory -and $options['--source']-ceq$r.role.source -and $options['--version']-ceq$r.role.version -and $options['--mode']-ceq$r.role.purpose -and $channel-ceq$r.role.channel -and $signing-ceq$r.role.signingPolicy)
$held=[Collections.Generic.List[IDisposable]]::new()
function Hold([string]$p,[bool]$directory,[bool]$exclusive,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($p,$sid,$directory,$exclusive,$private);$held.Add($h);return $h}
function Read-Bounded([string]$p,[int]$maximum=65536){$h=Hold $p $false $false $true;$bytes=[IO.File]::ReadAllBytes($p);Need ($bytes.Length-gt0 -and $bytes.Length-le$maximum -and $h.Digest($bytes.Length)-ceq[AglitPublicationRetirement]::Hash($bytes));return ,$bytes}
function Write-New([string]$p,[byte[]]$bytes){Need ($bytes.Length-gt0 -and $bytes.Length-le65536);$s=[IO.FileStream]::new($p,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough);try{$s.Write($bytes,0,$bytes.Length);$s.Flush($true)}finally{$s.Dispose()};Need ([AglitPublicationRetirement]::Hash((Read-Bounded $p))-ceq[AglitPublicationRetirement]::Hash($bytes))}
function Json-Bytes($v){return [Text.UTF8Encoding]::new($false,$true).GetBytes(($v|ConvertTo-Json -Depth 32 -Compress)+"`n")}
function Census([string]$workspace){
 $priorPhase=$script:phase;$script:phase='process-census-header'
 $session=[AglitPublicationRetirement]::Session($r.requesterPid);$scope='sid-identified-all-sessions'
 try{$observed=[AglitPublicationRetirement]::SidRows($true,$session)}catch{if($_.Exception.InnerException-isnot[ComponentModel.Win32Exception] -or $_.Exception.InnerException.NativeErrorCode-ne5){throw};$observed=[AglitPublicationRetirement]::SidRows($false,$session);$scope='current-original-session'}
 $rows=@(Get-CimInstance Win32_Process -OperationTimeoutSec 10);Need ($rows.Count-gt0 -and $rows.Count-le4096)
 $byPid=@{};foreach($row in $rows){Need (!$byPid.ContainsKey([int]$row.ProcessId));$byPid[[int]$row.ProcessId]=$row}
 $aliases=@();if($workspace){$aliases=@($workspace,[AglitPublicationRetirement]::Alias($workspace))}
 $script:phase='process-census-rows';$owned=0;$unknown=0;$argvUnavailable=0;$imageAvailable=0;$cimImageMismatch=0;$provenExitedRows=0;$seenSelf=$false;$seenOwner=$false
 foreach($seen in $observed){if(!$seen.sid){$unknown++;continue};if($seen.sid-cne$sid){continue};$owned++;$seenSelf=$seenSelf-or$seen.pid-eq$PID;$seenOwner=$seenOwner-or$seen.pid-eq$r.requesterPid;if($seen.pid-cin@($PID,$r.requesterPid)){continue};if(!$byPid.ContainsKey([int]$seen.pid)){Need ([AglitPublicationRetirement]::ExitedOrAbsent([int]$seen.pid));$provenExitedRows++;continue};$row=$byPid[[int]$seen.pid];try{$p=[AglitPublicationRetirement]::Process([int]$seen.pid)}catch{if([AglitPublicationRetirement]::ExitedOrAbsent([int]$seen.pid)){$provenExitedRows++;continue};throw};Need ($p.sid-ceq$sid -and [AglitPublicationRetirement]::Session([int]$seen.pid)-eq$seen.session -and $p.image-is[string] -and $p.image.Length-gt0);$imageAvailable++;if($row.ExecutablePath-and$row.ExecutablePath-ine$p.image){$cimImageMismatch++};if($null-eq$row.CommandLine -or ($row.CommandLine-is[string]-and$row.CommandLine.Length-eq0)){$argvUnavailable++}else{Need ($row.CommandLine-is[string] -and $row.CommandLine.Length-le32767)};foreach($alias in $aliases){Need ($p.image.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0);if($row.ExecutablePath){Need ($row.ExecutablePath.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0)};if($row.CommandLine){Need ($row.CommandLine.IndexOf($alias,[StringComparison]::OrdinalIgnoreCase)-lt0)}}}
 $script:phase='process-census-self';Need ($seenSelf-and$seenOwner)
 $script:phase='process-census-profile'
 $profile.observationScope=$scope;$profile.ownerSession=$session
 if($r.mode-cne'preflight'){Need ($scope-ceq$r.expected.observationScope -and $session-eq$r.expected.ownerSession)}
 $script:observation=[ordered]@{scope=$scope;ownerSession=$session;totalRows=$observed.Count;sidIdentifiedRows=$owned;unknownSidRows=$unknown;argvUnavailable=$argvUnavailable;nativeImageAvailable=$imageAvailable;cimNativeImageMismatch=$cimImageMismatch;provenExitedRows=$provenExitedRows;perFileKernelDispositionIsAuthoritative=$true;globalProcessCompletenessClaimed=$false;restartManagerIsSupplementary=$true}
 $script:phase=$priorPhase
}
try{
 $script:phase='source-custody'
 $source=Hold $r.sourceRoot $true $false $false;$original=Hold $r.originalDirectory $true $false $false
 $image=Hold $r.node $false $false $false;$imageBytes=(Get-Item -LiteralPath $r.node).Length;$imageSha=$image.Digest($imageBytes)
 Need ($r.sourceFiles-is[array] -and $r.sourceFiles.Count-ge4 -and $r.sourceFiles.Count-le32)
 foreach($q in $r.sourceFiles){Closed $q @('path','sha256');Need ($q.sha256-cmatch'^[a-f0-9]{64}$' -and [IO.Path]::GetDirectoryName($q.path)-ieq(Join-Path $r.sourceRoot 'scripts\deploy'));$h=Hold $q.path $false $false $false;Need ($h.Digest((Get-Item -LiteralPath $q.path).Length)-ceq$q.sha256)}
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID;Need ($hardware-cmatch'^[A-Fa-f0-9]{8}-(?:[A-Fa-f0-9]{4}-){3}[A-Fa-f0-9]{12}$')
 $profile=[ordered]@{ownerPid=$r.requesterPid;ownerBirth=$owner.birth;ownerSid=$sid;ownerImage=$owner.image;ownerImageSha256=$imageSha;hardwareUuid=$hardware;volume=$source.Volume;sourceIdentity=$source.Identity;sourceSecurity=$source.SecuritySha256;originalIdentity=$original.Identity;workspaceIdentity='';outputIdentity='';observationScope='';ownerSession=[AglitPublicationRetirement]::Session($r.requesterPid)}
 if($r.mode-ceq'preflight'){
  Need ($null-eq$r.workspace -and $null-eq$r.output -and $null-eq$r.evidence -and $null-eq$r.expected -and $r.assets.Count-eq3)
  $paths=@();foreach($asset in $r.assets){Closed $asset @('name','size','sha256');Need ([IO.Path]::GetFileName($asset.name)-ceq$asset.name -and $asset.size-gt0 -and $asset.size-le2147483648 -and $null-eq$asset.sha256);$paths+=Join-Path $r.originalDirectory $asset.name}
  Census '';$script:phase='restart-manager-observation';[AglitPublicationRetirement]::ProbeRestartManagerAvailability($paths)
 }else{
  $script:phase='capture'
  Need ($r.stageId-cmatch'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -and $r.workspace-ieq(Join-Path ([Environment]::GetFolderPath('UserProfile')) ('.aglit-ai\pipelines\staging\desktop-app-win\'+$r.stageId)) -and $r.output-ieq(Join-Path $r.workspace 'artifacts'))
  $capsule=Join-Path ([Environment]::GetFolderPath('UserProfile')) ('.aglit-ai\pipelines\release-artifacts\.package-publication-staging\'+$r.stageId)
  Need ($r.evidence-ieq(Join-Path $capsule 'operation.json'))
  $capsuleHeld=Hold $capsule $true $false $true
  $workspace=Hold $r.workspace $true $false $true;$output=Hold $r.output $true $false $true
  foreach($key in @('ownerPid','ownerBirth','ownerSid','ownerImage','ownerImageSha256','hardwareUuid','volume','sourceIdentity','sourceSecurity','originalIdentity')){Need ([string]$profile[$key]-ceq[string]$r.expected.$key)}
  $profile.workspaceIdentity=$workspace.Identity;$profile.outputIdentity=$output.Identity
  $operationBytes=Read-Bounded $r.evidence;Need ([AglitPublicationRetirement]::Hash($operationBytes)-ceq$r.operationSha256)
  $operation=[Text.UTF8Encoding]::new($false,$true).GetString($operationBytes)|ConvertFrom-Json
  Need ($operation.id-ceq$r.stageId -and $operation.owner.pid-eq$r.requesterPid -and $operation.workspace-ieq$r.workspace -and $operation.output-ieq$r.output)
  Need ($operation.packageName-ceq$r.role.packageName -and $operation.requestedSource-ceq$r.role.source -and $operation.releaseVersion-ceq$r.role.version)
  if($r.mode-ceq'capture'){
   Need ($operation.state-ceq'staging' -and $operation.nativeChildren.Count-eq0 -and $r.assets.Count-eq0 -and @(Get-ChildItem -LiteralPath $r.output -Force).Count-eq0)
   Census $r.workspace
  }else{
   $script:phase='completion'
   Need ($operation.state-ceq'published' -and $operation.publication.published-eq$true -and $r.assets.Count-eq5 -and $r.completion.kind-ceq'aglit-package-publication-stage-complete-v1' -and $r.completion.id-ceq$r.stageId -and $r.completion.policy-ceq'fresh-original-publisher-v1' -and $r.completion.nativeDescendantClosureVerified-eq$false)
   Need ($workspace.Identity-ceq$r.expected.workspaceIdentity -and $output.Identity-ceq$r.expected.outputIdentity)
   Need ($r.evidenceFiles-is[array]-and$r.evidenceFiles.Count-eq6)
   $seenEvidence=@{};foreach($proof in $r.evidenceFiles){Closed $proof @('path','sha256');$leaf=[IO.Path]::GetFileName($proof.path);Need ($leaf-cin@('publication-input.json','publication-authority.json','publication-verification-result.json','publication-writer-result.json','publication-verification-child.json','publication-child.json') -and !$seenEvidence.ContainsKey($leaf) -and [IO.Path]::GetDirectoryName($proof.path)-ieq$r.workspace -and $proof.sha256-cmatch'^[a-f0-9]{64}$');$seenEvidence[$leaf]=$true;Need ([AglitPublicationRetirement]::Hash((Read-Bounded $proof.path))-ceq$proof.sha256)}
   # Observe before our exclusive file handles produce Restart Manager self-use.
   $paths=@($r.assets|ForEach-Object{Join-Path $r.output $_.name})
   Census $r.workspace;$script:phase='restart-manager-observation';[AglitPublicationRetirement]::ObserveRestartManagerUse($paths,$PID,[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToFileTimeUtc());$script:phase='completion'
   $all=[Collections.Generic.List[object]]::new();$paths=@();$names=@();$total=[long]0
   foreach($asset in $r.assets){Closed $asset @('name','size','sha256','ino','birthNs');Need ([IO.Path]::GetFileName($asset.name)-ceq$asset.name -and $asset.size-gt0 -and $asset.size-le2147483648 -and $asset.sha256-cmatch'^[a-f0-9]{64}$');$file=Join-Path $r.output $asset.name;$h=Hold $file $false $true $true;Need ($h.Ino-ceq$asset.ino -and $h.BirthNs-ceq$asset.birthNs -and $h.Digest($asset.size)-ceq$asset.sha256);$all.Add($h);$paths+=$file;$names+=$asset.name;$total+=$asset.size}
   for($n=0;$n-lt3;$n++){$asset=$r.assets[$n];$h=Hold (Join-Path $r.originalDirectory $asset.name) $false $false $false;Need ($h.Digest($asset.size)-ceq$asset.sha256)}
   foreach($old in $r.oldOccurrences){Closed $old @('pid','birth');Need ($old.pid-is[int] -and $old.pid-gt1 -and [AglitPublicationRetirement]::Closed($old.pid,[DateTime]::Parse($old.birth).ToUniversalTime().ToFileTimeUtc()))}
   Need ($r.oldOccurrences.Count-eq5)
   # Canonical child admission uses parent enumeration. Take the exclusive parent
   # handles last, then rejoin their exact captured identities and ACLs.
   $outputPrior=@($output.Identity,$output.SecuritySha256);$workspacePrior=@($workspace.Identity,$workspace.SecuritySha256)
   $output.Dispose();$workspace.Dispose();$output=Hold $r.output $true $true $true;$workspace=Hold $r.workspace $true $true $true
   Need ($output.Identity-ceq$outputPrior[0] -and $output.SecuritySha256-ceq$outputPrior[1] -and $workspace.Identity-ceq$workspacePrior[0] -and $workspace.SecuritySha256-ceq$workspacePrior[1])
   Need ((@($output.Names()|Sort-Object)-join "`n")-ceq(@($names|Sort-Object)-join "`n"))
   Census $r.workspace;foreach($h in $held){if(!$h.Handle.IsClosed){$h.Current()}};Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)
   $intent=[ordered]@{kind='aglit-windows-publication-stage-delete-v1';id=$r.stageId;policy='fresh-original-publisher-v1';operationSha256=$r.operationSha256;profile=$profile;files=$r.assets;publicSnapshotSha256=$r.completion.publicSnapshotSha256;nativeDescendantClosureVerified=$false}
   Write-New (Join-Path $capsule 'delete-intent.json') (Json-Bytes $intent)
   $journal=[IO.FileStream]::new((Join-Path $capsule 'deletion.jsonl'),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough)
   try{
    for($n=0;$n-lt5;$n++){
     Census $r.workspace;foreach($h in $held){if(!$h.Handle.IsClosed){$h.Current()}};Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)
     $script:phase='disposition';$file=$all[$n];$file.Disposition();$file.Dispose()
     $bytes=Json-Bytes ([ordered]@{name=$r.assets[$n].name;sha256=$r.assets[$n].sha256;bytes=$r.assets[$n].size;identity=$file.Identity;disposition='unlinked'})
     $journal.Write($bytes,0,$bytes.Length);$journal.Flush($true)
    }
   }finally{$journal.Dispose()}
   Need ($output.Names().Count-eq0);Census $r.workspace;$output.Disposition();$output.Dispose()
   Need (!(Test-Path -LiteralPath $r.output))
   $r.completion|Add-Member -NotePropertyName completedAt -NotePropertyValue ([DateTimeOffset]::UtcNow.ToString('o'))
   $r.completion|Add-Member -NotePropertyName processObservation -NotePropertyValue $script:observation
   $bytes=Json-Bytes $r.completion;Write-New (Join-Path $capsule 'completion.json') $bytes
   $completionSha=[AglitPublicationRetirement]::Hash($bytes)
  }
 }
 Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)
 $answer=@{nativePid=$PID;nativeClosed=$true;profile=$profile};if($r.mode-ceq'complete'){$answer.removed=$true;$answer.completionSha256=$completionSha}
 [Console]::WriteLine(($answer|ConvertTo-Json -Depth 20 -Compress))
}finally{foreach($h in $held){$h.Dispose()}}
