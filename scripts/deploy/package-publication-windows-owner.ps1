$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$child=$null;$job=$null;$assigned=$false;$settled=$false;$started=$false;$gateSent=$false
try {
  $line=[Console]::In.ReadLine();if(!$line-or$line.Length-gt32768){throw 'request'};$r=$line|ConvertFrom-Json
  if((@($r.PSObject.Properties.Name|Sort-Object)-join ',')-cne'authority,input,mode,node,ownerPid,script'-or$r.ownerPid-isnot[int]-or$r.ownerPid-lt2-or$r.mode-cnotin@('verify','write')-or($r.mode-ceq'verify'-and$null-ne$r.authority)){throw 'request'}
  $paths=@($r.node,$r.script,$r.input);if($r.mode-ceq'write'){$paths+=@($r.authority)}
  foreach($file in $paths){
    if($file-isnot[string]-or$file.Length-gt4096-or$file-notmatch'^[A-Za-z]:\\'-or$file-match'[\x00-\x1f\x7f"]'-or[IO.Path]::GetFullPath($file)-ine$file-or!(Test-Path -LiteralPath $file -PathType Leaf)){throw 'path'}
  }
  if([IO.Path]::GetFileName($r.script)-cne'package-publication-owner.cjs'-or[IO.Path]::GetFileName($r.input)-cne'publication-input.json'){throw 'path'}
  if($r.mode-ceq'write'-and([IO.Path]::GetFileName($r.authority)-cne'publication-authority.json'-or[IO.Path]::GetDirectoryName($r.input)-ine[IO.Path]::GetDirectoryName($r.authority))){throw 'path'}
  $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID);$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.ownerPid)
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if(!$self-or!$parent-or$self.ParentProcessId-ne$r.ownerPid-or$parent.ExecutablePath-ine$r.node-or(Invoke-CimMethod -InputObject $parent -MethodName GetOwnerSid).Sid-cne$sid){throw 'owner'}
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;
public sealed class AglitPublicationJob : IDisposable {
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
 public AglitPublicationJob(){handle=CreateJobObject(IntPtr.Zero,null);Extended data=new Extended();data.Limits.Flags=0x2000;if(handle.IsInvalid||!SetInformationJobObject(handle,9,ref data,(uint)Marshal.SizeOf(typeof(Extended)))){Dispose();throw new InvalidOperationException("job");}}
 public void Assign(Process child){if(!AssignProcessToJobObject(handle,child.Handle))throw new InvalidOperationException("assign");}
 public void Settle(bool terminate){if(terminate&&!TerminateJobObject(handle,1))throw new InvalidOperationException("terminate");Stopwatch timer=Stopwatch.StartNew();for(;;){Accounting data;if(!QueryInformationJobObject(handle,1,out data,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))throw new InvalidOperationException("observe");if(data.ActiveProcesses==0)return;if(terminate&&timer.ElapsedMilliseconds>=10000)throw new InvalidOperationException("held");Thread.Sleep(50);}}
 public static async Task<long> Drain(Stream stream){byte[] buffer=new byte[4096];long bytes=0;for(;;){int count=await stream.ReadAsync(buffer,0,buffer.Length).ConfigureAwait(false);if(count==0)return bytes;bytes=Math.Min(131073,bytes+count);Array.Clear(buffer,0,count);}}
 public sealed class Diagnostic {public long Bytes;public string Category;}
 public static async Task<Diagnostic> DrainDiagnostic(Stream stream){
  byte[] buffer=new byte[4096],captured=new byte[131072];long bytes=0;int length=0;
  try {
   for(;;){
    int count=await stream.ReadAsync(buffer,0,buffer.Length).ConfigureAwait(false);
    if(count==0)break;
    bytes=Math.Min(131073,bytes+count);
    if(bytes<=131072){Buffer.BlockCopy(buffer,0,captured,length,count);length+=count;}
    Array.Clear(buffer,0,count);
   }
   Diagnostic result=new Diagnostic();result.Bytes=bytes;
   if(bytes<=131072){
    try {
     string text=new UTF8Encoding(false,true).GetString(captured,0,length);
     MatchCollection lines=Regex.Matches(text,@"^Release check: ([^\r\n]*)\r?$",RegexOptions.Multiline);
     if(lines.Count==1&&Regex.IsMatch(lines[0].Groups[1].Value,@"\A(?:(?:native|package)-publication-[a-z-]{1,44}|release-source-superseded)\z"))result.Category=lines[0].Groups[1].Value;
    }catch(DecoderFallbackException){}
   }
   return result;
  }finally{Array.Clear(buffer,0,buffer.Length);Array.Clear(captured,0,captured.Length);}
 }
 public void Dispose(){if(handle!=null){handle.Dispose();handle=null;}}
}
'@
  $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$r.node
  # Closed file paths cannot contain quotes or end in a backslash.
  if($r.mode-ceq'verify'){$start.Arguments='"'+$r.script+'" --verify-gate "'+$r.input+'"'}else{$start.Arguments='"'+$r.script+'" --writer-gate "'+$r.input+'" "'+$r.authority+'"'}
  $start.WorkingDirectory=[IO.Path]::GetDirectoryName($r.script);$start.UseShellExecute=$false;$start.CreateNoWindow=$true
  $start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
  $child=New-Object Diagnostics.Process;$child.StartInfo=$start;$job=New-Object AglitPublicationJob
  if(!$child.Start()){throw 'start'};$started=$true;$job.Assign($child);$assigned=$true
  # Match the CIM creation-time observer used by publication ancestry checks.
  # Process.StartTime retains 100ns ticks that CIM cannot represent.
  $childNative=Get-CimInstance Win32_Process -Filter ('ProcessId='+$child.Id)
  if(!$childNative-or$childNative.ParentProcessId-ne$PID-or$childNative.ExecutablePath-ine$r.node){throw 'child'}
  $birth=$childNative.CreationDate.ToUniversalTime().ToString('o');$childId=$child.Id
  $out=[AglitPublicationJob]::Drain($child.StandardOutput.BaseStream);$err=[AglitPublicationJob]::DrainDiagnostic($child.StandardError.BaseStream)
  $intent=@{kind='aglit-native-package-publication-child-v1';ownerPid=$r.ownerPid;nativeOwnerPid=$PID;nativeOwnerBirth=$self.CreationDate.ToUniversalTime().ToString('o');writerPid=$childId;writerBirth=$birth;platform='win32';group=$null}
  $intentBytes=[Text.UTF8Encoding]::new($false).GetBytes(($intent|ConvertTo-Json -Compress)+"`n")
  $intentName=if($r.mode-ceq'verify'){'publication-verification-child.json'}else{'publication-child.json'}
  $intentFile=Join-Path ([IO.Path]::GetDirectoryName($r.input)) $intentName
  $stream=[IO.FileStream]::new($intentFile,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough)
  try{$stream.Write($intentBytes,0,$intentBytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
  $gateSent=$true;$child.StandardInput.Write("run`n");$child.StandardInput.Close()
  # The source-owned writer has bounded commands; keep its job through natural closure.
  $child.WaitForExit();$job.Settle($false);$settled=$true
  if(!$out.Wait(5000)-or!$err.Wait(5000)){throw 'streams'}
  $outputBytes=$out.GetAwaiter().GetResult();$diagnostic=$err.GetAwaiter().GetResult()
  $code=$child.ExitCode;if($outputBytes-gt131072-or$diagnostic.Bytes-gt131072){$code=1}
  if($code-ne0-and$outputBytes-le131072-and$diagnostic.Category){[Console]::Error.Write('Release check: '+$diagnostic.Category+"`n")}
  [Console]::Write((@{kind='aglit-package-publication-windows-child-v1';writerPid=$childId;writerBirth=$birth;exitCode=$code;nativeOwnerClosed=$true}|ConvertTo-Json -Compress));exit $code
} catch { [Console]::Error.WriteLine('package-publication-windows-child-held');exit 1 }
finally {
  if($started-and!$settled){
    if($assigned){$job.Settle(!$gateSent);$settled=$true}
    elseif(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'package-publication-windows-child-held'}}
  }
  if($job){$job.Dispose()};if($child){$child.Dispose()}
}
