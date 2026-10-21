# Internal fixed-path retirement primitive used by enroll-windows-hyperv -Retire.
# Archives only the exact stale administrative selector. Never removes a VM,
# disk, profile, credential or registration and never enrolls a replacement.
# May initialize only the fixed maintenance directory and lock after admission.
param(
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedEnrollmentSha256,
 [Parameter(Mandatory=$true)][string]$ExpectedHostBinding,
 [Parameter(Mandatory=$true)][string]$ExpectedOriginalHostDns,
 [Parameter(Mandatory=$true)][string]$ExpectedRuntimeSid,
 [Parameter(Mandatory=$true)][string]$ExpectedDeviceId,
 [Parameter(Mandatory=$true)][string]$ExpectedPublicKeyFingerprint,
 [Parameter(Mandatory=$true)][string]$ExpectedVmName
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
$nativeSystem=[Environment]::SystemDirectory
$env:PSModulePath=Join-Path $nativeSystem 'WindowsPowerShell\v1.0\Modules'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if(![Environment]::Is64BitProcess -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Same-user elevated Windows x64 retirement required'}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Security.AccessControl;using System.Security.Principal;using System.Security.Cryptography;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public sealed class AglitHyperVEnrollmentRetirement:IDisposable {
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [StructLayout(LayoutKind.Sequential)]struct SecurityAttributes{public uint Length;public IntPtr Descriptor;public bool Inherit;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr d,uint c,uint f,IntPtr t);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]static extern SafeFileHandle CreateProtectedFile(string p,uint a,uint s,ref SecurityAttributes d,uint c,uint f,IntPtr t);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",EntryPoint="CreateDirectoryW",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]static extern bool CreateProtectedDirectory(string p,ref SecurityAttributes d);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint n,uint f);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityInfo(SafeFileHandle h,uint t,uint f,out IntPtr o,out IntPtr g,out IntPtr d,out IntPtr s,out IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityDescriptorLength(IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string s,uint r,out IntPtr p,out uint n);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool WriteFile(SafeFileHandle h,byte[] b,uint n,out uint w,IntPtr o);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool FlushFileBuffers(SafeFileHandle h);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool SetFileInformationByHandle(SafeFileHandle h,int c,IntPtr b,uint n);
 readonly List<SafeFileHandle> parents=new List<SafeFileHandle>();readonly List<string> parentNames=new List<string>();readonly string sid,expected,path,destination;readonly SafeFileHandle source;readonly string maintenancePath,maintenanceLockPath;readonly FileStream stream;readonly Info original;readonly string securityHash;SafeFileHandle maintenanceDirectory,maintenanceLock,renameSource;Info lockIdentity;string lockSecurityHash;bool moved;
 static void Need(bool ok){if(!ok)throw new IOException("Original enrollment custody unavailable; retain both fixed names");}
 static string Hash(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
 static Info Meta(SafeFileHandle h){Info i=default(Info);Need(!h.IsInvalid&&GetFileInformationByHandle(h,out i)&&(i.Attributes&0x400)==0);return i;}
 static string Name(SafeFileHandle h){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,b,32768,0);Need(n>0&&n<32768&&b.ToString().StartsWith(@"\\?\",StringComparison.Ordinal));return b.ToString().Substring(4);}
 static SafeFileHandle Open(string p,bool directory,bool rename,bool allowMissing=false){var h=CreateFile(p,0x20080u|(directory?0u:1u)|(rename?0x10000u:0u),directory?3u:(rename?1u:5u),IntPtr.Zero,3,0x2200000,IntPtr.Zero);if(h.IsInvalid&&allowMissing){int error=Marshal.GetLastWin32Error();h.Dispose();Need(error==2);return null;}try{Info i=Meta(h);Need(((i.Attributes&0x10)!=0)==directory&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));return h;}catch{h.Dispose();throw;}}
 static byte[] Security(SafeFileHandle h){IntPtr o,g,d,s,p;Need(GetSecurityInfo(h,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);Need(n>=20&&n<=65536);var b=new byte[n];Marshal.Copy(p,b,0,(int)n);return b;}finally{LocalFree(p);}}
 void Protected(SafeFileHandle h){var sd=new RawSecurityDescriptor(Security(h),0);Need(sd.Owner!=null&&(sd.Owner.Value=="S-1-5-32-544"||sd.Owner.Value=="S-1-5-18")&&(sd.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0&&sd.DiscretionaryAcl!=null);uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;foreach(GenericAce raw in sd.DiscretionaryAcl){var a=raw as CommonAce;Need(a!=null&&a.AceQualifier==AceQualifier.AccessAllowed);string who=a.SecurityIdentifier.Value;Need(who=="S-1-5-32-544"||who=="S-1-5-18"||who==sid&&((uint)a.AccessMask&writes)==0);}}
 static bool Same(Info a,Info b){return a.Volume==b.Volume&&a.HighIndex==b.HighIndex&&a.LowIndex==b.LowIndex&&a.HighSize==b.HighSize&&a.LowSize==b.LowSize&&a.Attributes==b.Attributes&&a.Links==b.Links&&a.Creation.dwHighDateTime==b.Creation.dwHighDateTime&&a.Creation.dwLowDateTime==b.Creation.dwLowDateTime&&a.Write.dwHighDateTime==b.Write.dwHighDateTime&&a.Write.dwLowDateTime==b.Write.dwLowDateTime;}
 public AglitHyperVEnrollmentRetirement(string runtimeSid,string sha){Need(!String.IsNullOrEmpty(sha)&&sha.Length==64&&Array.TrueForAll(sha.ToCharArray(),c=>c>='0'&&c<='9'||c>='a'&&c<='f'));sid=runtimeSid;expected=sha;string parent=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"Aglit AI Host Controller","managed");path=Path.Combine(parent,"host-vm-enrollment.json");destination=Path.Combine(parent,"host-vm-enrollment.retired-"+sha+".json");try{string at=parent;while(!String.IsNullOrEmpty(at)){var h=Open(at,true,false);parents.Add(h);parentNames.Add(at);string next=Path.GetDirectoryName(at);if(next==at)break;at=next;}Need(parents.Count>=3);Protected(parents[0]);Protected(parents[1]);maintenancePath=Path.Combine(Path.GetDirectoryName(parent),"customer-qualification-maintenance");maintenanceDirectory=Open(maintenancePath,true,false,true);if(maintenanceDirectory!=null)Protected(maintenanceDirectory);maintenanceLockPath=Path.Combine(maintenancePath,"maintenance.lock");source=Open(path,false,false);Protected(source);original=Meta(source);long length=((long)original.HighSize<<32)|original.LowSize;Need(original.Links==1&&length>0&&length<=32768);securityHash=Hash(Security(source));stream=new FileStream(source,FileAccess.Read,4096,false);BeforeLock();}catch{Dispose();throw;}}
 public byte[] Bytes(){Need(stream!=null);stream.Position=0;var b=new byte[stream.Length];int at=0;while(at<b.Length){int n=stream.Read(b,at,b.Length-at);Need(n>0);at+=n;}Need(Hash(b)==expected);return b;}
 void CurrentSource(){for(int i=0;i<parents.Count;i++)Need(String.Equals(Name(parents[i]),parentNames[i],StringComparison.OrdinalIgnoreCase)&&(Meta(parents[i]).Attributes&0x10)!=0);Protected(parents[0]);Protected(parents[1]);if(maintenanceDirectory==null){using(var unexpected=Open(maintenancePath,true,false,true))Need(unexpected==null);}else{Need(String.Equals(Name(maintenanceDirectory),maintenancePath,StringComparison.OrdinalIgnoreCase)&&(Meta(maintenanceDirectory).Attributes&0x10)!=0);Protected(maintenanceDirectory);}Need(Same(original,Meta(source))&&Hash(Security(source))==securityHash&&String.Equals(Name(source),moved?destination:path,StringComparison.OrdinalIgnoreCase));byte[] b=Bytes();Array.Clear(b,0,b.Length);}
 public void BeforeLock(){Need(maintenanceLock==null&&renameSource==null&&!moved);CurrentSource();}
 void LockAdmission(SafeFileHandle h){Info i=Meta(h);Need((i.Attributes&0x10)==0&&i.Links==1&&i.HighSize==0&&i.LowSize==1&&String.Equals(Name(h),maintenanceLockPath,StringComparison.OrdinalIgnoreCase));Protected(h);}
 public void AcquireMaintenanceLock(){
  BeforeLock();
  if(maintenanceDirectory==null){
   // The caller has now admitted the real original host, SID, absent VM,
   // absent workers and inactive qualification. Never repair an existing child.
   CurrentSource();IntPtr sd;uint size;Need(ConvertStringSecurityDescriptorToSecurityDescriptor("O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)",1,out sd,out size));
   try{var attributes=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=sd,Inherit=false};Need(CreateProtectedDirectory(maintenancePath,ref attributes));}finally{LocalFree(sd);}
   maintenanceDirectory=Open(maintenancePath,true,false);Protected(maintenanceDirectory);CurrentSource();
  }
  SafeFileHandle h=CreateFile(maintenanceLockPath,0x20081,0,IntPtr.Zero,3,0x2200000,IntPtr.Zero);
  try{
   if(h.IsInvalid){
    int error=Marshal.GetLastWin32Error();h.Dispose();h=null;Need(error==2);
    // CREATE_NEW is the only creation path. The held protected parent and
    // creation-time DACL exclude a writable interval or an existing-file repair.
    CurrentSource();IntPtr sd;uint size;Need(ConvertStringSecurityDescriptorToSecurityDescriptor("O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)",1,out sd,out size));
    try{var attributes=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=sd,Inherit=false};h=CreateProtectedFile(maintenanceLockPath,0xC0020000,0,ref attributes,1,0x2200000,IntPtr.Zero);}finally{LocalFree(sd);}
    Need(!h.IsInvalid);uint written;Need(WriteFile(h,new byte[]{1},1,out written,IntPtr.Zero)&&written==1&&FlushFileBuffers(h));
   }
   LockAdmission(h);lockIdentity=Meta(h);lockSecurityHash=Hash(Security(h));maintenanceLock=h;
   // Until the lock was acquired the observation handle allowed the existing
   // qualification owner to rename normally. Rename authority is reserved now.
   renameSource=Open(path,false,true);Need(Same(original,Meta(renameSource))&&Hash(Security(renameSource))==securityHash);Current();
  }catch{if(maintenanceLock==null&&h!=null)h.Dispose();throw;}
 }
 public void Current(){CurrentSource();Need(maintenanceLock!=null&&renameSource!=null);LockAdmission(maintenanceLock);Need(Same(lockIdentity,Meta(maintenanceLock))&&Hash(Security(maintenanceLock))==lockSecurityHash&&Same(original,Meta(renameSource))&&Hash(Security(renameSource))==securityHash&&String.Equals(Name(renameSource),moved?destination:path,StringComparison.OrdinalIgnoreCase));}
 public string Retire(){
  Need(!moved);Current();Need(!File.Exists(destination)&&!Directory.Exists(destination));
  // The Win32 wrapper requires a NUL-terminated full path with RootDirectory
  // null. All canonical destination parents remain held against replacement.
  byte[] name=Encoding.Unicode.GetBytes(destination);int bytes=checked(22+name.Length);IntPtr buffer=Marshal.AllocHGlobal(bytes);
  try{
   for(int i=0;i<bytes;i++)Marshal.WriteByte(buffer,i,0);
   Marshal.WriteInt32(buffer,16,name.Length);Marshal.Copy(name,0,IntPtr.Add(buffer,20),name.Length);
   if(!SetFileInformationByHandle(renameSource,3,buffer,(uint)bytes))throw new IOException("Original enrollment archive rename failed; retain both fixed names",new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()));
   moved=true;
  }finally{Marshal.FreeHGlobal(buffer);}
  Current();using(var named=Open(destination,false,false)){Need(Same(original,Meta(named))&&Hash(Security(named))==securityHash);}return Path.GetFileName(destination);
 }
 public static void UniqueKeys(string raw){var stack=new Stack<HashSet<string>>();for(int i=0;i<raw.Length;i++){if(raw[i]=='{')stack.Push(new HashSet<string>(StringComparer.OrdinalIgnoreCase));else if(raw[i]=='}'){Need(stack.Count>0);stack.Pop();}else if(raw[i]=='"'){int start=++i;bool escaped=false;for(;i<raw.Length;i++){if(raw[i]=='\\'){escaped=true;i++;continue;}if(raw[i]=='"')break;}Need(i<raw.Length);int end=i+1;while(end<raw.Length&&Char.IsWhiteSpace(raw[end]))end++;if(end<raw.Length&&raw[end]==':')Need(stack.Count>0&&!escaped&&stack.Peek().Add(raw.Substring(start,i-start)));}}Need(stack.Count==0);}
 public void Dispose(){if(renameSource!=null)renameSource.Dispose();if(stream!=null)stream.Dispose();else if(source!=null)source.Dispose();if(maintenanceLock!=null)maintenanceLock.Dispose();if(maintenanceDirectory!=null)maintenanceDirectory.Dispose();foreach(var h in parents)h.Dispose();parents.Clear();}
}
'@
$scope=$null;$raw=$null
try{
 $sid=$identity.User.Value
 $scope=[AglitHyperVEnrollmentRetirement]::new($sid,$ExpectedEnrollmentSha256)
 $raw=$scope.Bytes();$text=[Text.UTF8Encoding]::new($false,$true).GetString($raw);[AglitHyperVEnrollmentRetirement]::UniqueKeys($text);$record=$text|ConvertFrom-Json
 $fields=@('kind','hostBinding','originalHostDns','runtimeSid','vmId','vmName','deviceId','publicKeyFingerprint','registrySha256')
 if($null -ne $record.PSObject.Properties['transport']){
  $fields+='transport';$t=$record.transport;$keys=@('kind','guestSid','guestHardwareId','guestNodePath','guestNodeSha256','devicePublicKey')
  if($t.kind -ceq 'existing-pinned-ssh-v1'){$keys+=@('guestAddress','sshUser','sshHostKeyAlias','sshIdentityFile','sshIdentitySha256','sshKnownHostsFile','sshKnownHostsSha256')}
  elseif($t.kind -ceq 'existing-powershell-direct-v1'){$keys+=@('credentialFile','credentialSha256')}else{throw 'Closed original transport metadata required'}
  if((@($t.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($keys|Sort-Object)-join ',')){throw 'Closed original transport metadata required'}
  foreach($k in $keys){if($t.$k -isnot [string] -or !$t.$k -or $t.$k.Length -gt 8192){throw 'Bounded original transport metadata required'}}
 }
 if((@($record.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($fields|Sort-Object)-join ',') -or $record.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $record.runtimeSid -cne $sid -or $sid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or $record.vmId -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$' -or $record.deviceId -cnotmatch '^[a-f0-9]{16}$' -or $record.vmName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$' -or $record.originalHostDns -cnotmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$' -or $record.publicKeyFingerprint -cnotmatch '^[a-f0-9]{64}$' -or $record.registrySha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact same-user original enrollment required'}
 foreach($pair in @(@('hostBinding',$ExpectedHostBinding),@('originalHostDns',$ExpectedOriginalHostDns),@('runtimeSid',$ExpectedRuntimeSid),@('deviceId',$ExpectedDeviceId),@('publicKeyFingerprint',$ExpectedPublicKeyFingerprint),@('vmName',$ExpectedVmName))){if($record.($pair[0]) -cne $pair[1]){throw 'Protected original enrollment differs from reviewed registry/native scope'}}
 function Assert-RetiredOriginal {
  param([switch]$BeforeLock)
  $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -ErrorAction Stop).UUID
  if(!$hardware -or $hardware -eq '00000000-0000-0000-0000-000000000000'){throw 'Original physical hardware required'}
  $sha=[Security.Cryptography.SHA256]::Create();try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
  if($record.hostBinding -cne $binding -or [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $record.runtimeSid){throw 'Original physical host and runtime SID required'}
  $local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($record.originalHostDns)|ForEach-Object {$_.IPAddressToString})
  if(!@($assigned|Where-Object {$local -contains $_}).Count){throw 'Original registered host address required'}
  $old=@(Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter ("Name='"+$record.vmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop)
  if($old.Count -ne 0){throw 'Original Hyper-V object still exists; enrollment preserved'}
  $workers=@(Get-CimInstance Win32_Process -Filter "Name='vmwp.exe' OR Name='vmconnect.exe'" -OperationTimeoutSec 5 -ErrorAction Stop)
  if($workers.Count -ne 0){throw 'Hyper-V consumer remains; enrollment preserved'}
  $active=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\customer-qualification-maintenance\active.json'
  if(Test-Path -LiteralPath $active -ErrorAction Stop){throw 'Original qualification scope remains active; enrollment preserved'}
  if($BeforeLock){$scope.BeforeLock()}else{$scope.Current()}
 }
 # Initial creation is permitted only after the real original-host checks.
 # Recheck them under the same exclusive lock before any selector rename.
 Assert-RetiredOriginal -BeforeLock
 $scope.AcquireMaintenanceLock()
 Assert-RetiredOriginal
 $archive=$scope.Retire()
 Assert-RetiredOriginal
 [pscustomobject]@{kind='aglit-managed-windows-hyperv-enrollment-retired-v1';enrollmentSha256=$ExpectedEnrollmentSha256;retainedFileName=$archive;deviceId=$record.deviceId;vmId=$record.vmId;originalObjectState='absent';replacementEnrolled=$false;vmChanged=$false;profileChanged=$false}|ConvertTo-Json -Compress
}finally{if($null -ne $raw){[Array]::Clear($raw,0,$raw.Length)};if($null -ne $scope){$scope.Dispose()}}
