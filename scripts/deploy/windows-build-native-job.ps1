# Fresh original package producer only; no arbitrary command/path CLI.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
trap {[Console]::Error.WriteLine('windows-original-build-job-unavailable');exit 1}
if(![Environment]::Is64BitProcess-or[Environment]::OSVersion.Platform-ne[PlatformID]::Win32NT){throw 'platform'}
$raw=[Console]::In.ReadToEnd();if($raw.Length-lt1-or$raw.Length-gt1048576){throw 'request'};$r=$raw|ConvertFrom-Json
Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($r.typeSource)))
function Need($v){[AglitPublicationRetirement]::Need([bool]$v)}
function Closed($v,[string[]]$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join','))}
Closed $r @('kind','capsule','originSha256','originalOperationSha256','operationId','owner','expectedNode','packageName','sourceRoot','policy','node','requesterPid','typeSource','sourceFiles','environment')
Need ($r.kind-ceq'aglit-original-windows-build-job-request-v1'-and$r.operationId-cmatch'^[a-f0-9-]{36}$'-and$r.originSha256-cmatch'^[a-f0-9]{64}$'-and$r.originalOperationSha256-cmatch'^[a-f0-9]{64}$'-and$r.packageName-cin@('desktop-app','host-app')-and$r.policy-cin@('signed','unsigned-user-accepted','unsigned-build-only'))
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules';Import-Module (Join-Path $env:PSModulePath 'CimCmdlets\CimCmdlets.psd1') -ErrorAction Stop
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
$owner=[AglitPublicationRetirement]::Process($r.requesterPid)
Need ($self.ParentProcessId-eq$r.requesterPid-and$owner.pid-eq$r.owner.pid-and$owner.birth-ceq$r.owner.birth-and$owner.sid-ceq$sid-and$owner.sid-ceq$r.owner.sid-and$owner.image-ceq$r.owner.image-and$owner.image-ieq$r.node)
$held=[Collections.Generic.List[IDisposable]]::new()
function Hold([string]$p,[bool]$d,[bool]$private){$h=[AglitPublicationRetirement+Held]::new($p,$sid,$d,$false,$private);$held.Add($h);return $h}
function Native($h){return [ordered]@{path=$h.Path;identity=$h.Identity;ino=$h.Ino;birthNs=$h.BirthNs;volume=$h.Volume;securitySha256=$h.SecuritySha256}}
function Verify([string]$p,[string]$sha){$h=Hold $p $false ($p.StartsWith($r.capsule+'\',[StringComparison]::OrdinalIgnoreCase));$length=(Get-Item -LiteralPath $p).Length;Need ($length-gt0-and$length-le1048576-and$h.Digest($length)-ceq$sha)}
try{
 $capsule=Hold $r.capsule $true $true
 Verify (Join-Path $r.capsule 'original-operation.json') $r.originalOperationSha256;Verify (Join-Path $r.capsule 'windows-output-origin.json') $r.originSha256
 $image=Hold $r.node $false $false;$imageLength=(Get-Item -LiteralPath $r.node).Length;Need ($imageLength-gt0-and$imageLength-le268435456)
 $nodeImage=[ordered]@{native=(Native $image);bytes=$imageLength;sha256=$image.Digest($imageLength)}
 Need (($nodeImage|ConvertTo-Json -Depth 10 -Compress)-ceq($r.expectedNode|ConvertTo-Json -Depth 10 -Compress))
 Need (@($r.sourceFiles).Count-eq17)
 foreach($q in $r.sourceFiles){Closed $q @('path','sha256');Verify $q.path $q.sha256}
 Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class AglitWindowsPackageBuildJob {
 [StructLayout(LayoutKind.Sequential)] struct SA{public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct SI{public int Size;public string Reserved,Desktop,Title;public uint X,Y,XSize,YSize,XChars,YChars,Fill,Flags;public short Show,ReservedSize;public IntPtr ReservedBytes,Input,Output,Error;}
 [StructLayout(LayoutKind.Sequential)] struct SIX{public SI Startup;public IntPtr Attributes;}
 [StructLayout(LayoutKind.Sequential)] struct PI{public IntPtr Process,Thread;public uint Pid,Tid;}
 [StructLayout(LayoutKind.Sequential)] struct BASIC{public long ProcessTime,JobTime;public uint Flags;public UIntPtr MinWorking,MaxWorking;public uint ActiveLimit;public UIntPtr Affinity;public uint Priority,Scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct IO{public ulong ReadOperations,WriteOperations,OtherOperations,ReadBytes,WriteBytes,OtherBytes;}
 [StructLayout(LayoutKind.Sequential)] struct EXTENDED{public BASIC Basic;public IO Io;public UIntPtr ProcessMemory,JobMemory,PeakProcessMemory,PeakJobMemory;}
 [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING{public long User,Kernel,PeriodUser,PeriodKernel;public uint Faults,Total,Active,Terminated;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int type,ref EXTENDED data,uint length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int type,out ACCOUNTING data,uint length,IntPtr returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int type,IntPtr data,uint length,IntPtr returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr file,byte[] bytes,uint count,out uint written,IntPtr overlapped);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint exit);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint exit);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr process,out long created,out long exited,out long kernel,out long user);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string path,uint access,uint share,ref SA attributes,uint creation,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string value,uint revision,out IntPtr descriptor,out uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileSizeEx(IntPtr handle,out long length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref IntPtr size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr ps,IntPtr ts,bool inherit,uint flags,IntPtr environment,string directory,ref SIX startup,out PI process);
 public sealed class Result{public uint ExitCode,ChildPid;public string ChildBirth,CompletionReason;public bool JobEmptyVerified,AssignedBeforeResume,HelpersTerminationRequested;}
 static void Need(bool v){if(!v)throw new InvalidOperationException("Original Windows package job unavailable");}
 static bool Valid(IntPtr h){return h!=IntPtr.Zero&&h!=new IntPtr(-1);}
 static void ReleaseChild(ref PI child){if(Valid(child.Thread)){Need(CloseHandle(child.Thread));child.Thread=IntPtr.Zero;}if(Valid(child.Process)){Need(CloseHandle(child.Process));child.Process=IntPtr.Zero;}}
 static uint Active(IntPtr job){ACCOUNTING a;Need(QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf(typeof(ACCOUNTING)),IntPtr.Zero));return a.Active;}
 static bool Drain(IntPtr job,int ms){var timer=Stopwatch.StartNew();do{if(Active(job)==0)return true;Thread.Sleep(25);}while(timer.ElapsedMilliseconds<ms);return false;}
 static void ObserveDrain(IntPtr job,IntPtr error){
  IntPtr buffer=Marshal.AllocHGlobal(65536);try{uint assigned=0,queryError=0;var members=new List<string>();if(QueryInformationJobObject(job,3,buffer,65536,IntPtr.Zero)){assigned=unchecked((uint)Marshal.ReadInt32(buffer));uint count=unchecked((uint)Marshal.ReadInt32(buffer,4));Need(count<=8191);for(int i=0;i<count;i++){long pid=Marshal.ReadIntPtr(buffer,8+i*IntPtr.Size).ToInt64();Need(pid>=0&&pid<=UInt32.MaxValue);string name="unavailable";if(pid>0&&pid<=Int32.MaxValue){try{using(var process=Process.GetProcessById((int)pid)){string value=process.ProcessName;if(System.Text.RegularExpressions.Regex.IsMatch(value,"^[A-Za-z0-9_. -]{1,128}$"))name=value;}}catch{}}members.Add("{\"pid\":"+pid+",\"name\":\""+name+"\"}");}}else queryError=unchecked((uint)Marshal.GetLastWin32Error());
   byte[] bytes=new UTF8Encoding(false).GetBytes("{\"kind\":\"aglit-native-job-drain-observation-v1\",\"active\":"+Active(job)+",\"assigned\":"+assigned+",\"members\":["+String.Join(",",members)+"],\"queryError\":"+queryError+"}\n");long length;Need(GetFileSizeEx(error,out length));if(length+bytes.Length<=65536){uint written;Need(WriteFile(error,bytes,(uint)bytes.Length,out written,IntPtr.Zero)&&written==bytes.Length);}
  }finally{Marshal.FreeHGlobal(buffer);}
 }
 static long Birth(IntPtr p){long c,e,k,u;Need(GetProcessTimes(p,out c,out e,out k,out u)&&e==0);return c;}
 static IntPtr PrivateCreate(string path,uint access,bool inherit){
  string sid=System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;IntPtr descriptor;uint size;
  Need(ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;;FA;;;"+sid+")(A;;FA;;;SY)",1,out descriptor,out size));
  try{SA attributes=new SA{Length=Marshal.SizeOf(typeof(SA)),Descriptor=descriptor,Inherit=inherit};IntPtr handle=CreateFile(path,access,0,ref attributes,1,0x80,IntPtr.Zero);Need(Valid(handle));return handle;}finally{LocalFree(descriptor);}
 }
 public static void WriteBytes(string path,byte[] bytes){using(var handle=new Microsoft.Win32.SafeHandles.SafeFileHandle(PrivateCreate(path,0x40000000,false),true))using(var f=new FileStream(handle,FileAccess.Write,4096,false)){f.Write(bytes,0,bytes.Length);f.Flush(true);}}
 static void Write(string path,string value){WriteBytes(path,new UTF8Encoding(false).GetBytes(value+"\n"));}
 public static Result Run(string app,string[] args,string directory,string capsule,Dictionary<string,string> environment,int ownerPid,long ownerBirth,string operationId,string originSha,bool normalPriority=false){
  return RunOwned(app,args,directory,capsule,environment,ownerPid,ownerBirth,operationId,originSha,false,normalPriority);
 }
 public static Result RunCompiler(string app,string[] args,string directory,string capsule,Dictionary<string,string> environment,int ownerPid,long ownerBirth,string operationId,string originSha){
  Need(String.Equals(Path.GetFileName(app),"cl.exe",StringComparison.OrdinalIgnoreCase));
  return RunOwned(app,args,directory,capsule,environment,ownerPid,ownerBirth,operationId,originSha,true);
 }
 static Result RunOwned(string app,string[] args,string directory,string capsule,Dictionary<string,string> environment,int ownerPid,long ownerBirth,string operationId,string originSha,bool compilerLifetime,bool normalPriority=false){
  IntPtr job=IntPtr.Zero,parent=IntPtr.Zero,attributes=IntPtr.Zero,handles=IntPtr.Zero,env=IntPtr.Zero,input=IntPtr.Zero,outFile=IntPtr.Zero,errFile=IntPtr.Zero;PI child=new PI();bool initialized=false,assigned=false,drained=false;
  try{
   parent=OpenProcess(0x101000,false,ownerPid);Need(Valid(parent)&&Birth(parent)==ownerBirth);
   job=CreateJobObject(IntPtr.Zero,null);EXTENDED limits=new EXTENDED();limits.Basic.Flags=0x2000;Need(Valid(job)&&SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(EXTENDED))));
   SA security=new SA{Length=Marshal.SizeOf(typeof(SA)),Inherit=true};input=CreateFile("NUL",0x80000000,3,ref security,3,0x80,IntPtr.Zero);outFile=PrivateCreate(Path.Combine(capsule,"windows-build.stdout"),0x40000080,true);errFile=PrivateCreate(Path.Combine(capsule,"windows-build.stderr"),0x40000080,true);Need(Valid(input)&&Valid(outFile)&&Valid(errFile));
   IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);Need(size.ToInt64()>0&&size.ToInt64()<=65536);attributes=Marshal.AllocHGlobal(size);Need(InitializeProcThreadAttributeList(attributes,1,0,ref size));initialized=true;
   handles=Marshal.AllocHGlobal(3*IntPtr.Size);Marshal.WriteIntPtr(handles,0,input);Marshal.WriteIntPtr(handles,IntPtr.Size,outFile);Marshal.WriteIntPtr(handles,2*IntPtr.Size,errFile);Need(UpdateProcThreadAttribute(attributes,0,new IntPtr(0x20002),handles,new IntPtr(3*IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
   var keys=new List<string>(environment.Keys);keys.Sort(StringComparer.OrdinalIgnoreCase);var block=new StringBuilder();foreach(string key in keys){Need(key.Length>0&&key.IndexOf('=')<0&&key.IndexOf('\0')<0&&environment[key].IndexOf('\0')<0);block.Append(key).Append('=').Append(environment[key]).Append('\0');}block.Append('\0');Need(block.Length<=262144);env=Marshal.StringToHGlobalUni(block.ToString());
   var command=new StringBuilder("\""+app+"\"");foreach(string arg in args){Need(arg.IndexOf('"')<0&&arg.IndexOf('\0')<0&&!arg.EndsWith("\\",StringComparison.Ordinal));command.Append(" \"").Append(arg).Append("\"");}Need(command.Length<=16384);
   SIX startup=new SIX();startup.Startup.Size=Marshal.SizeOf(typeof(SIX));startup.Startup.Flags=0x100;startup.Startup.Input=input;startup.Startup.Output=outFile;startup.Startup.Error=errFile;startup.Attributes=attributes;
   // Suspended + explicit inherited handle list. Neither breakaway flag is set.
   // The Host compiler verifies Normal priority on its canonical Windows queues.
   const uint NORMAL_PRIORITY_CLASS=0x20;
   uint creationFlags=0x08080404u | (normalPriority?NORMAL_PRIORITY_CLASS:0u);
   Need(CreateProcess(app,command,IntPtr.Zero,IntPtr.Zero,true,creationFlags,env,directory,ref startup,out child));
   Need(AssignProcessToJobObject(job,child.Process));assigned=true;long childBirth=Birth(child.Process);
   Write(Path.Combine(capsule,"windows-build-job-child.json"),"{\"kind\":\"aglit-original-windows-build-job-child-v1\",\"version\":1,\"operationId\":\""+operationId+"\",\"originSha256\":\""+originSha+"\",\"childPid\":"+child.Pid+",\"childBirth\":\""+childBirth+"\",\"assignedBeforeResume\":true}");
   Need(Birth(parent)==ownerBirth&&ResumeThread(child.Thread)==1);
   var timer=Stopwatch.StartNew();string reason="natural";uint code=1;
   for(;;){uint state=WaitForSingleObject(child.Process,100);Need(state==0||state==258);if(state==0){Need(GetExitCodeProcess(child.Process,out code));if(code!=0)reason="command-failure";break;}if(WaitForSingleObject(parent,0)==0){reason="owner-exited";break;}long a=0,b=0;Need(GetFileSizeEx(outFile,out a)&&GetFileSizeEx(errFile,out b));if(a+b>65536){reason="output-budget";break;}if(timer.ElapsedMilliseconds>=(compilerLifetime?180000:21600000)){reason="timeout";break;}}
   // After the exit witness and code are saved, release our process references
   // before requiring job accounting to reach zero. Keep the job handle held.
   bool helpersTerminationRequested=false;
   if(reason=="natural"||reason=="command-failure"){ReleaseChild(ref child);if(compilerLifetime){Need(TerminateJobObject(job,0));helpersTerminationRequested=true;}drained=Drain(job,10000);if(!drained){ObserveDrain(job,errFile);reason="descendants-held";}}
   if(!drained){Need(TerminateJobObject(job,1));if(Valid(child.Process))Need(WaitForSingleObject(child.Process,10000)==0);ReleaseChild(ref child);Need(Drain(job,10000));drained=true;if(reason=="natural")reason="native-error";code=1;}
   Need(Active(job)==0);return new Result{ExitCode=code,ChildPid=child.Pid,ChildBirth=childBirth.ToString(),CompletionReason=reason,JobEmptyVerified=true,AssignedBeforeResume=true,HelpersTerminationRequested=helpersTerminationRequested};
  }finally{
   bool failed=false;try{if(Valid(child.Process)&&!assigned){Need(TerminateProcess(child.Process,1)&&WaitForSingleObject(child.Process,10000)==0);ReleaseChild(ref child);}if(Valid(job)&&assigned&&!drained){Need(TerminateJobObject(job,1));if(Valid(child.Process))Need(WaitForSingleObject(child.Process,10000)==0);ReleaseChild(ref child);if(!Drain(job,10000))failed=true;}}catch{failed=true;}
   foreach(IntPtr h in new[]{child.Thread,child.Process,input,outFile,errFile,job,parent})if(Valid(h)&&!CloseHandle(h))failed=true;
   if(initialized)DeleteProcThreadAttributeList(attributes);if(attributes!=IntPtr.Zero)Marshal.FreeHGlobal(attributes);if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);if(env!=IntPtr.Zero)Marshal.FreeHGlobal(env);if(failed)throw new InvalidOperationException("Owned original Windows job closure unconfirmed");
  }
 }
}
'@
 $environment=New-Object 'Collections.Generic.Dictionary[string,string]' ([StringComparer]::OrdinalIgnoreCase)
 foreach($p in $r.environment.PSObject.Properties){Need ($p.Value-is[string]);$environment.Add($p.Name,$p.Value)}
 $arguments=@((Join-Path $r.sourceRoot 'scripts\deploy\with-heavy-deploy-lease.js'),'--label','github-package-build','--wait-ms','60000','--',$r.node,(Join-Path $r.sourceRoot 'scripts\dev\low-resource-run.js'),'--',$r.node,(Join-Path $r.sourceRoot 'scripts\deploy\build-github-package.cjs'),'--inside',$r.packageName,'win','--windows-signing-policy',$r.policy)
 $result=[AglitWindowsPackageBuildJob]::Run($r.node,[string[]]$arguments,$r.sourceRoot,$r.capsule,$environment,$r.requesterPid,[long]$owner.birth,$r.operationId,$r.originSha256,($r.packageName -ceq 'host-app'))
 Need ($result.JobEmptyVerified-and$result.AssignedBeforeResume)
 $logs=@();foreach($name in @('windows-build.stdout','windows-build.stderr')){$p=Join-Path $r.capsule $name;$h=Hold $p $false $true;$b=[IO.File]::ReadAllBytes($p);Need ($b.Length-le65536);if($b.Length){Need ($h.Digest($b.Length)-ceq[AglitPublicationRetirement]::Hash($b))}else{$h.Current()};$logs+=,$b}
 Need ($logs[0].Length+$logs[1].Length-le65536)
 $childPath=Join-Path $r.capsule 'windows-build-job-child.json';$child=Hold $childPath $false $true;$childBytes=[IO.File]::ReadAllBytes($childPath);Need ($childBytes.Length-le65536-and$child.Digest($childBytes.Length)-ceq[AglitPublicationRetirement]::Hash($childBytes))
 foreach($h in $held){$h.Current()}
 # Run held and verified the original owner handle/birth before launch, then
 # drained its own Job Object and queried Active=0. Owner-exited cannot reopen
 # that expected-dead PID; preserve the same birth recheck for every other exit.
 if($result.CompletionReason-cne'owner-exited'){Need ([AglitPublicationRetirement]::Process($r.requesterPid).birth-ceq$owner.birth)}
 $record=[ordered]@{kind='aglit-original-windows-build-job-complete-v1';version=1;operationId=$r.operationId;originSha256=$r.originSha256;originalOperationSha256=$r.originalOperationSha256;owner=$owner;nodeImage=$nodeImage;launchInputScope='fixed-package-launchers-only';childPid=$result.ChildPid;childBirth=$result.ChildBirth;childRecordSha256=[AglitPublicationRetirement]::Hash($childBytes);exitCode=$result.ExitCode;completionReason=$result.CompletionReason;assignedBeforeResume=$true;jobEmptyVerified=$true;stdoutSha256=[AglitPublicationRetirement]::Hash($logs[0]);stderrSha256=[AglitPublicationRetirement]::Hash($logs[1]);sourceRetirementAuthorized=$false;nativeDescendantClosureVerified=$false}
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($record|ConvertTo-Json -Depth 10 -Compress)+"`n");$p=Join-Path $r.capsule 'windows-build-job-complete.json';[AglitWindowsPackageBuildJob]::WriteBytes($p,$bytes)
 $completion=Hold $p $false $true;Need ($completion.Digest($bytes.Length)-ceq[AglitPublicationRetirement]::Hash($bytes));foreach($h in $held){$h.Current()}
 [Console]::Out.WriteLine(([ordered]@{kind='aglit-original-windows-build-job-result-v1';nativePid=$PID;completionSha256=[AglitPublicationRetirement]::Hash($bytes);stdout=[Convert]::ToBase64String($logs[0]);stderr=[Convert]::ToBase64String($logs[1])}|ConvertTo-Json -Compress))
}finally{foreach($h in $held){$h.Dispose()}}
