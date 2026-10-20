/** Main-only fixed native admission. The shared collector enters the actual
 * admitted Node as UTF-8 stdin; no collector source appears on a command line. */
export const managedWindowsReleaseGuestProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$keys=if($r.action -ceq 'collect'){'action,binding,node,operationId,owner,program,programSha256'}elseif($r.action -ceq 'cancel'){'action,binding,operationId,owner'}else{throw 'Fixed managed collector action required'}
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne $keys -or $r.operationId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Closed fixed managed collector required'}
if($r.action -ceq 'collect' -and ((@($r.node.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,sha256' -or $r.node.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.node.bytes -lt 1 -or $r.node.bytes -gt 1GB -or $r.program -isnot [string] -or $r.program.Length -lt 1 -or $r.program.Length -gt 1MB -or $r.programSha256 -cnotmatch '^[a-f0-9]{64}$')){throw 'Closed fixed managed collector required'}
$e=$r.binding;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if((Get-CimInstance Win32_ComputerSystem).Model -cne 'VirtualBox' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $e.guestHardwareId -or $sid -cne $e.guestSid -or $e.vmId -cne $e.guestHardwareId){throw 'Actual original managed guest required'}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Linq;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Security.AccessControl;using System.Security.Principal;using System.Security.Cryptography;using System.Threading.Tasks;using Microsoft.Win32.SafeHandles;
public static class AglitManagedReleaseCustody {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,High,Low,Links,IndexHigh,IndexLow;}
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long ProcessTime,JobTime;public uint Flags;public UIntPtr MinWorking,MaxWorking;public uint Active;public UIntPtr Affinity;public uint Priority,Scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct Counters {public ulong ReadOperations,WriteOperations,OtherOperations,ReadBytes,WriteBytes,OtherBytes;}
 [StructLayout(LayoutKind.Sequential)] struct Extended {public Basic Basic;public Counters Counters;public UIntPtr ProcessMemory,JobMemory,PeakProcessMemory,PeakJobMemory;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string p,uint a,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder b,uint n,uint flags);
 [StructLayout(LayoutKind.Sequential)] struct Attributes {public int Length;public IntPtr Descriptor;public int Inherit;}
 [StructLayout(LayoutKind.Sequential)] struct Accounting {public long ProcessTime,JobTime,PeriodProcessTime,PeriodJobTime;public uint PageFaults,Total,Active,Terminated;}
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint revision,out IntPtr descriptor,out uint bytes);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(ref Attributes security,string name);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr OpenJobObject(uint access,bool inherit,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int info,out Accounting data,uint bytes,IntPtr returned);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int info,IntPtr data,uint bytes);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 static readonly List<SafeFileHandle> parents=new List<SafeFileHandle>();static readonly List<FileStream> files=new List<FileStream>();
 static string applicationRoot,applicationSecurity;
 static string Canonical(SafeFileHandle h){var b=new StringBuilder(32768);var n=GetFinalPathNameByHandle(h,b,(uint)b.Capacity,0);if(n==0||n>=b.Capacity)throw new IOException("Canonical native resource required");var p=b.ToString();if(!p.StartsWith(@"\\?\"))throw new IOException("Canonical native resource required");return p.Substring(4);}
 static Info Inspect(SafeFileHandle h,string p,bool directory){Info i;if(!GetFileInformationByHandle(h,out i)||(i.Attributes&0x400)!=0||((i.Attributes&0x10)!=0)!=directory||!String.Equals(Canonical(h),p,StringComparison.OrdinalIgnoreCase)||(!directory&&i.Links!=1))throw new IOException("Original native resource required");return i;}
 static string Security(string p,bool directory,string sid,bool privateMode){
  FileSystemSecurity a=directory?(FileSystemSecurity)Directory.GetAccessControl(p):(FileSystemSecurity)File.GetAccessControl(p);
  if(privateMode){
   // The canonical installer protects application root; its private baseline
   // descendants inherit that SID/SYSTEM DACL. This never exempts owner or ACE checks.
   bool inheritedPrivate=applicationRoot!=null&&p.StartsWith(applicationRoot+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase);
   if(a.GetOwner(typeof(SecurityIdentifier)).Value!=sid||(!a.AreAccessRulesProtected&&!inheritedPrivate))throw new IOException("Private original native resource required");
   foreach(FileSystemAccessRule r in a.GetAccessRules(true,true,typeof(SecurityIdentifier)))if(r.AccessControlType!=AccessControlType.Allow||(r.IdentityReference.Value!=sid&&r.IdentityReference.Value!="S-1-5-18"))throw new IOException("Private original native resource required");
   if(inheritedPrivate&&Security(applicationRoot,true,sid,true)!=applicationSecurity)throw new IOException("Protected native application root changed");
  }
  return a.GetSecurityDescriptorSddlForm(AccessControlSections.All);
 }
 public static void HoldDirectory(string p,string sid,bool privateMode){if(Path.GetFullPath(p)!=p)throw new IOException("Canonical native directory required");var h=CreateFile(p,0x20080,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);if(h.IsInvalid){h.Dispose();throw new IOException("Original native directory unavailable");}try{Inspect(h,p,true);Security(p,true,sid,privateMode);parents.Add(h);}catch{h.Dispose();throw;}}
 public static void HoldApplicationRoot(string p,string sid){if(applicationRoot!=null)throw new IOException("One protected native application root required");HoldDirectory(p,sid,true);var security=Security(p,true,sid,true);applicationRoot=p;applicationSecurity=security;}
 public static byte[] Read(string p,string sid,long maximum,long expected,string sha){var h=CreateFile(p,0x80020080,1,IntPtr.Zero,3,0x00200000,IntPtr.Zero);if(h.IsInvalid){h.Dispose();throw new IOException("Original native file unavailable");}FileStream f=null;try{Inspect(h,p,false);var security=Security(p,false,sid,true);f=new FileStream(h,FileAccess.Read);if(f.Length<1||f.Length>maximum||(expected>0&&f.Length!=expected))throw new IOException("Bounded original native file required");var bytes=new byte[(int)f.Length];int at=0,n;while(at<bytes.Length&&(n=f.Read(bytes,at,bytes.Length-at))>0)at+=n;if(at!=bytes.Length||f.ReadByte()!=-1)throw new IOException("Complete original native bytes required");using(var d=SHA256.Create()){var got=BitConverter.ToString(d.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();if(sha!=null&&got!=sha)throw new IOException("Admitted native bytes changed");}Inspect(h,p,false);if(Security(p,false,sid,true)!=security)throw new IOException("Native file security changed");files.Add(f);return bytes;}catch{if(f!=null)f.Dispose();else h.Dispose();throw;}}
 public static IntPtr Job(string name,string sid){IntPtr descriptor;uint bytes;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;;GA;;;"+sid+")(A;;GA;;;SY)",1,out descriptor,out bytes))throw new IOException("Private collector job required");IntPtr job;try{var a=new Attributes{Length=Marshal.SizeOf(typeof(Attributes)),Descriptor=descriptor};job=CreateJobObject(ref a,name);var error=Marshal.GetLastWin32Error();if(job==IntPtr.Zero||error==183){if(job!=IntPtr.Zero)CloseHandle(job);throw new IOException("Exclusive owned collector job required");}}finally{LocalFree(descriptor);}var value=new Extended();value.Basic.Flags=0x2000;var size=Marshal.SizeOf(value);var memory=Marshal.AllocHGlobal(size);try{Marshal.StructureToPtr(value,memory,false);if(!SetInformationJobObject(job,9,memory,(uint)size)){CloseHandle(job);throw new IOException("Owned collector job required");}}finally{Marshal.FreeHGlobal(memory);}return job;}
 public static void Cancel(string name){var job=OpenJobObject(0x0c,false,name);if(job==IntPtr.Zero){if(Marshal.GetLastWin32Error()==2)return;throw new IOException("Collector closure unavailable");}try{if(!TerminateJobObject(job,1))throw new IOException("Collector closure unavailable");var until=DateTime.UtcNow.AddSeconds(5);for(;;){Accounting value;if(!QueryInformationJobObject(job,1,out value,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))throw new IOException("Collector closure unconfirmed");if(value.Active==0)return;if(DateTime.UtcNow>=until)throw new IOException("Collector closure unconfirmed");System.Threading.Thread.Sleep(50);}}finally{CloseHandle(job);}}
 public static void Assign(IntPtr job,IntPtr process){if(!AssignProcessToJobObject(job,process))throw new IOException("Owned collector process required");}
 public static void CloseJob(IntPtr job){if(job!=IntPtr.Zero&&!CloseHandle(job))throw new IOException("Collector job closure unconfirmed");}
 public static async Task<string> Output(StreamReader source,int maximum){var b=new StringBuilder();var buffer=new char[4096];int n;while((n=await source.ReadAsync(buffer,0,buffer.Length))>0){if(b.Length+n>maximum)throw new IOException("Bounded collector output required");b.Append(buffer,0,n);}return b.ToString();}
 public static void Close(){foreach(var f in files)f.Dispose();files.Clear();foreach(var h in parents)h.Dispose();parents.Clear();applicationRoot=null;applicationSecurity=null;}
}
'@
$child=$null;$started=$false;$job=[IntPtr]::Zero;$programBytes=$null;$mutex=$null;$locked=$false
try{
 $parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
 for($at=$parent;$at;$at=Split-Path -Parent $at){[AglitManagedReleaseCustody]::HoldDirectory($at,$sid,($at -ceq $parent))}
 $nativeProfile=Join-Path $parent 'profile';[AglitManagedReleaseCustody]::HoldDirectory($nativeProfile,$sid,$true)
 $ownerBytes=[AglitManagedReleaseCustody]::Read((Join-Path $nativeProfile 'native-local-owner.json'),$sid,4096,0,$null)
 $actual=[Text.UTF8Encoding]::new($false,$true).GetString($ownerBytes)|ConvertFrom-Json
 $names='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'
 if((@($actual.PSObject.Properties.Name|Sort-Object)-join ',') -cne $names -or (@($r.owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne $names -or $actual.kind -cne 'customer-windows-local-guest-owner-v1'){throw 'Actual native owner required'}
 foreach($name in $names.Split(',')){if($actual.$name -cne $r.owner.$name){throw 'Actual native owner changed'}}
 foreach($name in @('installationId','hostBinding','guestSid','guestHardwareId','enrollmentRevision')){if($actual.$name -cne $e.$name){throw 'Actual managed native owner differs'}}
 if($actual.vmId -cne $e.vmName){throw 'Actual managed VM differs'}
 $checks=Join-Path $parent 'managed-release-checks-v1'
 if(!(Test-Path -LiteralPath $checks)){
  $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$acl.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,'S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
  [void]([IO.DirectoryInfo]::new($checks).Create($acl))
 }
 [AglitManagedReleaseCustody]::HoldDirectory($checks,$sid,$true)
 $cancelled=Join-Path $checks ($r.operationId+'.cancelled.json');$jobName='Local\AglitManagedRelease-'+$r.operationId
 $mutexAcl=[Security.AccessControl.MutexSecurity]::new();$mutexAcl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$mutexAcl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,'S-1-5-18')){$mutexAcl.AddAccessRule([Security.AccessControl.MutexAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','Allow'))}
 $created=$false;$mutex=[Threading.Mutex]::new($false,('Local\AglitManagedReleaseGate-'+$r.operationId),[ref]$created,$mutexAcl)
 $actualMutex=$mutex.GetAccessControl()
 if($actualMutex.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$actualMutex.AreAccessRulesProtected){throw 'Private collector closure gate required'}
 foreach($rule in $actualMutex.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private collector closure gate required'}}
 if($r.action -ceq 'cancel'){
  $bytes=[Text.UTF8Encoding]::new($false).GetBytes($r.operationId)
  if(!(Test-Path -LiteralPath $cancelled)){
   $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$acl.SetAccessRuleProtection($true,$false)
   foreach($who in @($sid,'S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','Allow'))}
   $stream=[IO.FileStream]::new($cancelled,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
   try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
  }
  $read=[AglitManagedReleaseCustody]::Read($cancelled,$sid,64,$bytes.Length,$null)
  if([Text.UTF8Encoding]::new($false,$true).GetString($read) -cne $r.operationId){throw 'Original collector cancellation differs'}
  if(!$mutex.WaitOne(30000)){throw 'Collector closure gate unavailable'};$locked=$true
  [AglitManagedReleaseCustody]::Cancel($jobName);[Console]::Write('closed');return
 }
 $application=Join-Path $parent 'application';[AglitManagedReleaseCustody]::HoldApplicationRoot($application,$sid)
 $at=$application;foreach($part in @('resources','app.asar.unpacked','dist-electron','runtime')){$at=Join-Path $at $part;[AglitManagedReleaseCustody]::HoldDirectory($at,$sid,$true)}
 $node=Join-Path $at 'node.exe';$nodeBytes=[AglitManagedReleaseCustody]::Read($node,$sid,1GB,$r.node.bytes,$r.node.sha256);[Array]::Clear($nodeBytes,0,$nodeBytes.Length)
 $programBytes=[Text.UTF8Encoding]::new($false,$true).GetBytes($r.program)
 $digest=[Security.Cryptography.SHA256]::Create();try{$programHash=([BitConverter]::ToString($digest.ComputeHash($programBytes))).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()}
 if($programHash -cne $r.programSha256){throw 'Fixed collector bytes changed'}
 $start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$node;$start.Arguments='--input-type=commonjs -';$start.WorkingDirectory=$application;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $start.StandardInputEncoding=[Text.UTF8Encoding]::new($false,$true);$start.StandardOutputEncoding=[Text.UTF8Encoding]::new($false,$true);$start.StandardErrorEncoding=[Text.UTF8Encoding]::new($false,$true)
 $start.EnvironmentVariables.Clear();foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','APPDATA','USERPROFILE','HOMEDRIVE','HOMEPATH','COMSPEC')){if([Environment]::GetEnvironmentVariable($name)){$start.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
 if(!$mutex.WaitOne(30000)){throw 'Collector launch gate unavailable'};$locked=$true
 if(Test-Path -LiteralPath $cancelled){throw 'Original collector cancelled'}
 $job=[AglitManagedReleaseCustody]::Job($jobName,$sid);$child=[Diagnostics.Process]::new();$child.StartInfo=$start
 if(!$child.Start()){throw 'Owned managed collector required'};$started=$true
 # Node has no program until assignment succeeds. Closing this job (including
 # native parent death) kills its exact process tree, never the Desktop or VM.
 [AglitManagedReleaseCustody]::Assign($job,$child.Handle)
 $output=[AglitManagedReleaseCustody]::Output($child.StandardOutput,65536);$errors=[AglitManagedReleaseCustody]::Output($child.StandardError,4096)
 $child.StandardInput.Write($r.program);$child.StandardInput.Close()
 $mutex.ReleaseMutex();$locked=$false
 $deadline=[DateTime]::UtcNow.AddSeconds(1020)
 while(!$child.WaitForExit(100)){if($output.IsFaulted -or $errors.IsFaulted -or [DateTime]::UtcNow -gt $deadline){throw 'Managed verification remains unresolved'}}
 if($child.ExitCode -ne 0 -or !$output.Wait(5000) -or !$errors.Wait(5000) -or $errors.Result.Length -ne 0){throw 'Managed verification remains unresolved'}
 [Console]::Write($output.Result)
}finally{
 if($job -ne [IntPtr]::Zero){[AglitManagedReleaseCustody]::CloseJob($job)}
 if($child){if($started -and !$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Managed collector closure unconfirmed'}};$child.Dispose()}
 if($locked){$mutex.ReleaseMutex()};if($mutex){$mutex.Dispose()}
 if($programBytes){[Array]::Clear($programBytes,0,$programBytes.Length)}
 [AglitManagedReleaseCustody]::Close()
}
`;
