# Read-only occurrence and original-host proof. No process signals or retirement.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
function Need($v){if(!$v){throw 'package-publication-windows-recovery-denied'}}
function Closed($v,$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join','))}
Need ([Environment]::Is64BitProcess-and[Environment]::OSVersion.Platform-eq[PlatformID]::Win32NT)
$raw=[Console]::In.ReadToEnd();Need ($raw.Length-gt0-and$raw.Length-le32768);$r=$raw|ConvertFrom-Json
Closed $r @('hardwareUuid','sid','node','nodeSha256','sourceRoot','sourceIdentity','sourceSecurity','requesterPid','occurrences')
Need ($r.hardwareUuid-cmatch'^[A-Fa-f0-9]{8}-(?:[A-Fa-f0-9]{4}-){3}[A-Fa-f0-9]{12}$'-and$r.sid-cmatch'^S-1-5-21-(?:[0-9]+-){3}[0-9]+$'-and$r.nodeSha256-cmatch'^[a-f0-9]{64}$'-and$r.sourceSecurity-cmatch'^[a-f0-9]{64}$'-and$r.sourceIdentity-is[string]-and$r.sourceIdentity.Length-le128-and$r.requesterPid-is[int]-and$r.requesterPid-gt1)
foreach($p in @($r.node,$r.sourceRoot)){Need ($p-is[string]-and$p.Length-le4096-and$p-cmatch'^[A-Za-z]:\\'-and$p-notmatch'[\x00-\x1f\x7f]'-and[IO.Path]::GetFullPath($p)-ieq$p)}
Need ($r.occurrences-is[Array]-and$r.occurrences.Count-ge5-and$r.occurrences.Count-le6)
foreach($p in $r.occurrences){Closed $p @('pid','birth');Need ($p.pid-is[int]-and$p.pid-gt1-and$p.birth-is[string]-and$p.birth-cmatch'^[0-9]{1,19}$')}
Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID-ieq$r.hardwareUuid-and[Security.Principal.WindowsIdentity]::GetCurrent().User.Value-ceq$r.sid)
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
Need ($self.ParentProcessId-eq$r.requesterPid)
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Runtime.InteropServices;using System.Security.Cryptography;using Microsoft.Win32.SafeHandles;
public static class AglitRecoveryOccurrence {
 [StructLayout(LayoutKind.Sequential,Pack=4)]struct Info{public uint Attr;public long Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern SafeFileHandle OpenProcess(uint access,bool inherit,int pid);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(SafeFileHandle h,out long c,out long e,out long k,out long u);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageName(SafeFileHandle h,uint flags,StringBuilder b,ref uint n);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint access,uint share,IntPtr sec,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll",SetLastError=true)]static extern uint GetSecurityInfo(SafeFileHandle h,uint type,uint flags,out IntPtr o,out IntPtr g,out IntPtr d,out IntPtr s,out IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityDescriptorLength(IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
 public static SafeFileHandle Source(string path,string identity,string security){var h=CreateFile(path,0x20080,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);try{Info i;if(h.IsInvalid||!GetFileInformationByHandle(h,out i)||(i.Attr&0x400)!=0||(i.Attr&0x10)==0||i.Volume.ToString("x8")+":"+(((ulong)i.HighIndex<<32)|i.LowIndex).ToString()+":"+i.Created!=identity)throw new InvalidOperationException("source-identity");IntPtr o,g,d,s,p;if(GetSecurityInfo(h,1,7,out o,out g,out d,out s,out p)!=0||p==IntPtr.Zero)throw new InvalidOperationException("source-security");try{uint n=GetSecurityDescriptorLength(p);if(n<20||n>65536)throw new InvalidOperationException("source-security");byte[] bytes=new byte[n];Marshal.Copy(p,bytes,0,(int)n);using(var sha=SHA256.Create()){if(BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant()!=security)throw new InvalidOperationException("source-security");}}finally{LocalFree(p);}return h;}catch{h.Dispose();throw;}}
 public static bool Closed(int pid,string birth){using(var h=OpenProcess(0x1000,false,pid)){if(h.IsInvalid){if(Marshal.GetLastWin32Error()==87)return true;throw new InvalidOperationException("process-unavailable");}long c,e,k,u;if(!GetProcessTimes(h,out c,out e,out k,out u))throw new InvalidOperationException("times-unavailable");return c/10!=Int64.Parse(birth)/10||e!=0;}}
 public static bool Parent(int pid,string path){using(var h=OpenProcess(0x1000,false,pid)){if(h.IsInvalid)return false;var b=new StringBuilder(32768);uint n=32768;return QueryFullProcessImageName(h,0,b,ref n)&&String.Equals(b.ToString(),path,StringComparison.OrdinalIgnoreCase);}}
}
'@
Need ([AglitRecoveryOccurrence]::Parent($r.requesterPid,$r.node))
# The caller holds the exact admitted source and executable with native custody;
# repeat their byte proof and occurrence checks before every remote snapshot/settle.
$sourceHandle=[AglitRecoveryOccurrence]::Source($r.sourceRoot,$r.sourceIdentity,$r.sourceSecurity)
$nodeStream=[IO.File]::Open($r.node,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{$sha=[Security.Cryptography.SHA256]::Create();try{Need (([BitConverter]::ToString($sha.ComputeHash($nodeStream))).Replace('-','').ToLowerInvariant()-ceq$r.nodeSha256)}finally{$sha.Dispose()};foreach($p in $r.occurrences){Need ([AglitRecoveryOccurrence]::Closed($p.pid,$p.birth))}}finally{$nodeStream.Dispose();$sourceHandle.Dispose()}
[Console]::Write('{"kind":"aglit-windows-publication-occurrences-closed-v1","recordedOccurrencesClosed":true}')
