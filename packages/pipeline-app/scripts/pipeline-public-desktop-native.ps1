$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$child=$null;$job=$null;$started=$false;$assigned=$false;$settled=$false;$files=@();$gate=$false
function Need([bool]$Ok){if(!$Ok){throw 'Original public Desktop native custody unavailable'}}
function WriteOwned([string]$File,$Value){
 $bytes=[Text.Encoding]::UTF8.GetBytes(($Value|ConvertTo-Json -Depth 8 -Compress)+"`n")
 $output=[IO.FileStream]::new($File,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$output.Write($bytes,0,$bytes.Length);$output.Flush($true)}finally{$output.Dispose()}
}
try{
 $line=[Console]::In.ReadToEnd();Need ($line.Length-ge1-and$line.Length-le32768);$r=$line|ConvertFrom-Json
 Need ((@($r.PSObject.Properties.Name|Sort-Object)-join',')-ceq'input,jobId,node,ownerPid,script')
 Need ($r.ownerPid-is[int]-and$r.ownerPid-gt1-and$r.jobId-cmatch'^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$')
 foreach($file in @($r.node,$r.script,$r.input,$PSCommandPath)){
  Need ($file-is[string]-and$file.Length-le4096-and$file-cmatch'^[A-Za-z]:\\'-and$file-notmatch'[\x00-\x1f\x7f"]'-and[IO.Path]::GetFullPath($file)-ceq$file)
  $item=Get-Item -LiteralPath $file -Force;Need (!$item.PSIsContainer-and!($item.Attributes-band[IO.FileAttributes]::ReparsePoint))
  $files+=,[IO.FileStream]::new($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 }
 Need ([IO.Path]::GetFileName($r.script)-ceq'pipeline-public-desktop-producer.cjs'-and[IO.Path]::GetFileName($r.input)-ceq'public-desktop-input.json')
 $directory=[IO.Path]::GetDirectoryName($r.input);Need ([IO.Path]::GetFileName($directory)-ceq$r.jobId)
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent();Need ($identity.User.Value-ceq'S-1-5-21-1778931381-4266543411-850914771-1001')
 Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToLowerInvariant()-ceq'89a8789a-a446-7914-ad3d-d843ae4e4089')
 $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
 $parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.ownerPid) -OperationTimeoutSec 5
 Need ($self.ParentProcessId-eq$r.ownerPid-and$parent.ExecutablePath-ieq$r.node-and(Invoke-CimMethod -InputObject $parent -MethodName GetOwnerSid -OperationTimeoutSec 5).Sid-ceq$identity.User.Value)
 Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
public sealed class AglitPublicDesktopJob : IDisposable {
 [StructLayout(LayoutKind.Sequential)] struct Limits {public long ProcessTime,JobTime;public uint Flags;public UIntPtr MinWorkingSet,MaxWorkingSet;public uint ActiveLimit;public UIntPtr Affinity;public uint Priority,Scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct Io {public ulong ReadOperations,WriteOperations,OtherOperations,ReadBytes,WriteBytes,OtherBytes;}
 [StructLayout(LayoutKind.Sequential)] struct Extended {public Limits Limits;public Io Io;public UIntPtr ProcessMemory,JobMemory,PeakProcessMemory,PeakJobMemory;}
 [StructLayout(LayoutKind.Sequential)] struct Accounting {public long UserTime,KernelTime,PeriodUserTime,PeriodKernelTime;public uint PageFaults,TotalProcesses,ActiveProcesses,TerminatedProcesses;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateJobObject(IntPtr security,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(SafeFileHandle job,int kind,ref Extended data,uint length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(SafeFileHandle job,IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(SafeFileHandle job,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(SafeFileHandle job,int kind,out Accounting data,uint length,IntPtr returned);
 SafeFileHandle handle;
 public AglitPublicDesktopJob(){handle=CreateJobObject(IntPtr.Zero,null);Extended data=new Extended();data.Limits.Flags=0x2000;if(handle.IsInvalid||!SetInformationJobObject(handle,9,ref data,(uint)Marshal.SizeOf(typeof(Extended)))){Dispose();throw new InvalidOperationException("job");}}
 public void Assign(Process child){if(!AssignProcessToJobObject(handle,child.Handle))throw new InvalidOperationException("assign");}
 public void Settle(bool terminate){if(terminate&&!TerminateJobObject(handle,1))throw new InvalidOperationException("terminate");Stopwatch timer=Stopwatch.StartNew();for(;;){Accounting data;if(!QueryInformationJobObject(handle,1,out data,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))throw new InvalidOperationException("observe");if(data.ActiveProcesses==0)return;if(timer.ElapsedMilliseconds>=10000)throw new InvalidOperationException("held");Thread.Sleep(50);}}
 public static async Task<long> Drain(Stream stream){byte[] buffer=new byte[4096];long bytes=0;for(;;){int count=await stream.ReadAsync(buffer,0,buffer.Length).ConfigureAwait(false);if(count==0)return bytes;bytes=Math.Min(131073,bytes+count);Array.Clear(buffer,0,count);}}
 public void Dispose(){if(handle!=null){handle.Dispose();handle=null;}}
}
'@
 $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$r.node
 $start.Arguments='"'+$r.script+'" --native-child "'+$r.input+'"'
 $start.WorkingDirectory=[IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetDirectoryName($r.script)) '..\..\..'))
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $child=New-Object Diagnostics.Process;$child.StartInfo=$start;$job=New-Object AglitPublicDesktopJob
 Need ($child.Start());$started=$true;$job.Assign($child);$assigned=$true
 $birth=$child.StartTime.ToUniversalTime().ToString('o');$childId=$child.Id
 $out=[AglitPublicDesktopJob]::Drain($child.StandardOutput.BaseStream);$err=[AglitPublicDesktopJob]::Drain($child.StandardError.BaseStream)
 WriteOwned (Join-Path $directory 'public-desktop-native-intent.json') @{kind='aglit-pipeline-public-desktop-native-intent-v1';jobId=$r.jobId;pid=$childId;birth=$birth;ownerPid=$r.ownerPid;sourceInput=$r.input;killOnClose=$true}
 $child.StandardInput.Write("run`n");$child.StandardInput.Close();$gate=$true
 Need ($child.WaitForExit(7400000));$job.Settle($false);$settled=$true
 Need ($out.Wait(5000)-and$err.Wait(5000));$code=$child.ExitCode
 Need ($out.GetAwaiter().GetResult()-le131072-and$err.GetAwaiter().GetResult()-le131072)
 $receipt=@{kind='aglit-pipeline-public-desktop-native-closed-v1';jobId=$r.jobId;pid=$childId;birth=$birth;ownerPid=$r.ownerPid;childrenClosed=$true;exitCode=$code}
 WriteOwned (Join-Path $directory 'public-desktop-native-closed.json') $receipt
 [Console]::Out.Write(($receipt|ConvertTo-Json -Compress));exit $code
}catch{[Console]::Error.WriteLine('public-desktop-native-build-held');exit 1}
finally{
 if($started-and!$settled){
  if($assigned){$job.Settle($true);$settled=$true}
  elseif(!$child.HasExited){$child.Kill();Need ($child.WaitForExit(5000))}
 }
 if($job){$job.Dispose()};if($child){$child.Dispose()};foreach($held in $files){$held.Dispose()}
}
