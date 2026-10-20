# Fixed-path administrative qualification maintenance, never acceptance proof.
# Stage reviewed bytes under the protected helpers/<sha256>.ps1 path before an
# explicitly authorized elevated invocation. This script never elevates itself,
# installs an app, starts/stops a VM, signals a process, or deletes a profile.
# Native PowerShell/handle qualification is a separate required release gate.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
$maintenancePhase='admission'
trap { [Console]::Error.WriteLine('Customer qualification maintenance stopped; phase='+$maintenancePhase+'; original custody remains protected.'); exit 1 }
if([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or ![Environment]::Is64BitProcess){throw 'Native Windows x64 required'}
$nativeSystem=[Environment]::SystemDirectory
$nativeModules=Join-Path $nativeSystem 'WindowsPowerShell\v1.0\Modules'
$env:PSModulePath=$nativeModules
$PSModuleAutoLoadingPreference='None'
foreach($name in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security','CimCmdlets')){
 Import-Module (Join-Path $nativeModules ($name+'\'+$name+'.psd1')) -ErrorAction Stop
}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$callerSid=$identity.User.Value
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and $callerSid -cne 'S-1-5-18'){throw 'Existing elevated OS authorization required'}
$maintenanceRoot=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\customer-qualification-maintenance'
$sourceItem=Get-Item -LiteralPath $PSCommandPath -Force
if($sourceItem.PSIsContainer -or ($sourceItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $sourceItem.Length -lt 1 -or $sourceItem.Length -gt 262144){throw 'Fixed reviewed helper required'}
$helperHash=(Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
if([IO.Path]::GetFullPath($PSCommandPath) -ine (Join-Path $maintenanceRoot ('helpers\'+$helperHash+'.ps1'))){throw 'Protected reviewed helper staging required'}
$sourceAcl=Get-Acl -LiteralPath $PSCommandPath
if(!$sourceAcl.AreAccessRulesProtected -or $sourceAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin @('S-1-5-32-544','S-1-5-18')){throw 'Administrative helper ownership required'}
$sourceWrites=[uint32]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership) -bor 0x50000000
foreach($ace in $sourceAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or $ace.IdentityReference.Value -cnotin @('S-1-5-32-544','S-1-5-18') -and ([uint32]$ace.FileSystemRights -band $sourceWrites) -ne 0){throw 'Administrative helper write custody required'}}

# Held native identities and ACLs, including same-parent rename without a copy.
# No caller path is admitted by these primitives: all callers below use fixed
# paths derived from the OS profile registry and original protected checkpoint.
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AglitQualificationCustody {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes {public uint Length;public IntPtr Descriptor;public bool Inherit;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint length,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(SafeFileHandle handle,byte[] bytes,uint length,out uint read,IntPtr overlapped);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle handle,uint type,uint flags,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr pointer);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint version,out IntPtr descriptor,out uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectory(string path,ref SecurityAttributes attributes);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle file,int informationClass,IntPtr buffer,uint length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] public static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint processId);
 public sealed class Proof {public string identity,owner,securitySha256,sha256,created,written;public long bytes;public uint attributes;public bool directory;}
 static void Need(bool value){if(!value)throw new InvalidOperationException("Native qualification custody unavailable");}
 public static string Hash(byte[] bytes){using(SHA256 hash=SHA256.Create())return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();}
 static string Native(SafeFileHandle handle){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(handle,b,32768,0);Need(n>0&&n<32768&&b.ToString().StartsWith(@"\\?\",StringComparison.Ordinal));return b.ToString().Substring(4);}
 static Info Meta(SafeFileHandle handle){Info value=default(Info);Need(!handle.IsInvalid&&GetFileInformationByHandle(handle,out value)&&(value.Attributes&0x400)==0);Need((value.Attributes&0x10)!=0||value.Links==1);return value;}
 static byte[] Security(SafeFileHandle handle){IntPtr o,g,d,s,p;Need(GetSecurityInfo(handle,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);Need(n>=20&&n<=65536);byte[] raw=new byte[n];Marshal.Copy(p,raw,0,(int)n);return raw;}finally{LocalFree(p);}}
 // kind0: protected public/native paths; kind1: opaque private runtime profile;
 // kind2: admin-only state; kind3: admin state readable by the original runtime.
 static bool StandardProgramDataParent(string nativePath,RawSecurityDescriptor sd){
  string expected=Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
  return nativePath!=null&&Path.IsPathRooted(expected)&&String.Equals(Path.GetFullPath(expected),expected,StringComparison.OrdinalIgnoreCase)&&String.Equals(nativePath,expected,StringComparison.OrdinalIgnoreCase)&&sd.Owner.Value=="S-1-5-18"&&(sd.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0;
 }
 static string Access(byte[] raw,string sid,int kind,bool publicParent,string nativeParentPath=null){
  var sd=new RawSecurityDescriptor(raw,0);Need(sd.Owner!=null&&sd.DiscretionaryAcl!=null);string owner=sd.Owner.Value;bool admin=owner=="S-1-5-32-544"||owner=="S-1-5-18";
  Need((kind==2||kind==3)?admin:owner==sid||kind==0&&admin||kind==0&&owner=="S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");if(kind>0&&kind!=4)Need((sd.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0);
  uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;
  bool programData=kind==0&&publicParent&&StandardProgramDataParent(nativeParentPath,sd),own=false,system=false;int publicWrites=0,standardWrites=0;
  foreach(GenericAce rawAce in sd.DiscretionaryAcl){
   var ace=rawAce as CommonAce;Need(ace!=null&&(ace.AceQualifier==AceQualifier.AccessAllowed||kind==0&&ace.AceQualifier==AceQualifier.AccessDenied));if(ace.AceQualifier!=AceQualifier.AccessAllowed)continue;
   string who=ace.SecurityIdentifier.Value;bool inherit=(ace.AceFlags&AceFlags.InheritOnly)!=0;
   if(kind==1||kind==4){Need((who==sid||who=="S-1-5-18")&&ace.AccessMask==(int)FileSystemRights.FullControl);if(!inherit){own|=who==sid;system|=who=="S-1-5-18";}}
   else if(kind>=2){Need(who=="S-1-5-32-544"||who=="S-1-5-18"||kind==3&&who==sid&&((uint)ace.AccessMask&writes)==0);}
   else if(!inherit&&((uint)ace.AccessMask&writes)!=0&&(who!=sid||programData)&&who!="S-1-5-32-544"&&who!="S-1-5-18"&&who!="S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"){
    publicWrites++;
    // Only a held canonical OS ProgramData ancestor may carry this standard
    // explicit Users ACE. Protected children never inherit or use the exception.
    if(programData&&who=="S-1-5-32-545"&&ace.AccessMask==(int)FileSystemRights.Write&&ace.AceFlags==AceFlags.ContainerInherit&&!ace.IsCallback&&ace.OpaqueLength==0){Need(++standardWrites==1);}
    else Need(publicParent&&(who=="S-1-5-11"||who=="S-1-5-32-545")&&ace.AccessMask==(int)FileSystemRights.AppendData);
   }
  }
  if(standardWrites!=0)Need(publicWrites==1);if(kind==1||kind==4)Need(owner==sid&&own&&system);return owner;
 }
 static SafeFileHandle Open(string path,bool directory,bool deleteShare,bool rename=false){Need(Path.IsPathRooted(path)&&String.Equals(Path.GetFullPath(path),path,StringComparison.OrdinalIgnoreCase));var h=CreateFile(path,(directory?0x20080u:0x20081u)|(rename?0x10000u:0u),deleteShare?7u:1u,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{var m=Meta(h);Need(((m.Attributes&0x10)!=0)==directory&&String.Equals(Native(h),path,StringComparison.OrdinalIgnoreCase));return h;}catch{h.Dispose();throw;}}
 static bool Same(Info a,Info b){return a.Volume==b.Volume&&a.HighIndex==b.HighIndex&&a.LowIndex==b.LowIndex&&a.HighSize==b.HighSize&&a.LowSize==b.LowSize&&a.Attributes==b.Attributes&&a.Links==b.Links&&a.Written.dwHighDateTime==b.Written.dwHighDateTime&&a.Written.dwLowDateTime==b.Written.dwLowDateTime;}
 static Proof Inspect(SafeFileHandle h,string path,bool directory,string sid,int kind,long maximum,bool publicParent){Info before=Meta(h);byte[] security=Security(h);string owner=Access(security,sid,kind,publicParent);long length=((long)before.HighSize<<32)|before.LowSize;Need(directory||length>0&&length<=maximum);string digest=null;if(!directory){using(SHA256 sha=SHA256.Create()){byte[] buffer=new byte[65536];uint count;long total=0;do{Need(ReadFile(h,buffer,(uint)buffer.Length,out count,IntPtr.Zero));total+=count;Need(total<=maximum);if(count>0)sha.TransformBlock(buffer,0,(int)count,null,0);}while(count>0);sha.TransformFinalBlock(new byte[0],0,0);Need(total==length);digest=BitConverter.ToString(sha.Hash).Replace("-","").ToLowerInvariant();}}Need(Same(before,Meta(h))&&Hash(security)==Hash(Security(h))&&String.Equals(Native(h),path,StringComparison.OrdinalIgnoreCase));using(var named=Open(path,directory,true)){Need(Same(before,Meta(named)));}return new Proof{identity=before.Volume.ToString("x8")+":"+before.HighIndex.ToString("x8")+before.LowIndex.ToString("x8"),owner=owner,securitySha256=Hash(security),sha256=digest,bytes=directory?0:length,attributes=before.Attributes,directory=directory,created=before.Created.dwHighDateTime.ToString("x8")+before.Created.dwLowDateTime.ToString("x8"),written=before.Written.dwHighDateTime.ToString("x8")+before.Written.dwLowDateTime.ToString("x8")};}
 public static Proof Read(string path,bool directory,string sid,int kind,long maximum){using(var parent=PrivateParent(path,directory,sid,kind)){using(var h=Open(path,directory,true)){var result=Inspect(h,path,directory,sid,kind==1&&!directory?4:kind,maximum,false);if(parent!=null)Access(Security(parent),sid,1,false);return result;}}}
 static SafeFileHandle PrivateParent(string path,bool directory,string sid,int kind){if(kind!=1||directory)return null;var h=Open(Path.GetDirectoryName(path),true,false);try{Access(Security(h),sid,1,false);return h;}catch{h.Dispose();throw;}}
 public static byte[] Bytes(string path,string sid,int kind,int maximum){using(var parent=PrivateParent(path,false,sid,kind)){using(var h=Open(path,false,true)){Info before=Meta(h);byte[] security=Security(h);Access(security,sid,kind==1?4:kind,false);long n=((long)before.HighSize<<32)|before.LowSize;Need(n>0&&n<=maximum);byte[] raw=new byte[n];uint at=0;while(at<n){byte[] part=new byte[Math.Min(65536,(int)n-(int)at)];uint count;Need(ReadFile(h,part,(uint)part.Length,out count,IntPtr.Zero)&&count>0);Buffer.BlockCopy(part,0,raw,(int)at,(int)count);at+=count;}Need(Same(before,Meta(h))&&Hash(security)==Hash(Security(h)));using(var named=Open(path,false,true)){Need(Same(before,Meta(named)));}if(parent!=null)Access(Security(parent),sid,1,false);return raw;}}}
 public static long PrivateLength(string path,string sid,int maximum){using(var parent=PrivateParent(path,false,sid,1)){using(var h=Open(path,false,true)){Info before=Meta(h);Access(Security(h),sid,4,false);long n=((long)before.HighSize<<32)|before.LowSize;Need(n>=0&&n<=maximum);using(var named=Open(path,false,true)){Need(Same(before,Meta(named)));}Access(Security(parent),sid,1,false);return n;}}}
 public sealed class Chain:IDisposable {readonly List<SafeFileHandle> held=new List<SafeFileHandle>();readonly List<string> names=new List<string>();readonly string sid;public Chain(string path,string owner){sid=owner;try{string p=Path.GetDirectoryName(path);while(!String.IsNullOrEmpty(p)){var h=Open(p,true,false);held.Add(h);names.Add(p);Access(Security(h),sid,0,true,Native(h));string next=Path.GetDirectoryName(p);if(next==p)break;p=next;}}catch{Dispose();throw;}}public void Current(){for(int i=0;i<held.Count;i++){Meta(held[i]);string native=Native(held[i]);Need(String.Equals(native,names[i],StringComparison.OrdinalIgnoreCase));Access(Security(held[i]),sid,0,true,native);}}public void Dispose(){foreach(var h in held)h.Dispose();held.Clear();}}
 public static void NewAdminDirectory(string path,string sid,bool readable){using(var guard=new Chain(path,sid)){Need(!Directory.Exists(path)&&!File.Exists(path));string sddl="O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"+(readable?"(A;OICI;GRGX;;;"+sid+")":"");IntPtr sd;uint size;Need(ConvertStringSecurityDescriptorToSecurityDescriptor(sddl,1,out sd,out size));try{var a=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=sd,Inherit=false};Need(CreateDirectory(path,ref a));}finally{LocalFree(sd);}Read(path,true,sid,readable?3:2,1);guard.Current();}}
 public static void Move(string from,string to,string sid,Proof expected,int kind){Need(String.Equals(Path.GetDirectoryName(from),Path.GetDirectoryName(to),StringComparison.OrdinalIgnoreCase));using(var guard=new Chain(from,sid)){using(var source=Open(from,expected.directory,true,true)){var actual=Inspect(source,from,expected.directory,sid,kind,expected.directory?1:65536,false);Need(actual.identity==expected.identity&&actual.created==expected.created&&actual.securitySha256==expected.securitySha256&&actual.sha256==expected.sha256);Need(!Directory.Exists(to)&&!File.Exists(to));byte[] name=Encoding.Unicode.GetBytes(to);IntPtr rename=Marshal.AllocHGlobal(20+name.Length);try{for(int i=0;i<20+name.Length;i++)Marshal.WriteByte(rename,i,0);Marshal.WriteIntPtr(rename,8,IntPtr.Zero);Marshal.WriteInt32(rename,16,name.Length);Marshal.Copy(name,0,IntPtr.Add(rename,20),name.Length);Need(SetFileInformationByHandle(source,3,rename,(uint)(20+name.Length)));}finally{Marshal.FreeHGlobal(rename);}var after=Read(to,expected.directory,sid,kind,expected.directory?1:65536);Need(after.identity==expected.identity&&after.created==expected.created&&after.securitySha256==expected.securitySha256&&after.sha256==expected.sha256);guard.Current();}}}
 public static void UniqueObjectKeys(string raw){var stack=new Stack<HashSet<string>>();for(int i=0;i<raw.Length;i++){char c=raw[i];if(c=='{')stack.Push(new HashSet<string>(StringComparer.OrdinalIgnoreCase));else if(c=='}'){Need(stack.Count>0);stack.Pop();}else if(c=='"'){int start=++i;bool escaped=false;for(;i<raw.Length;i++){if(raw[i]=='\\'){escaped=true;i++;continue;}if(raw[i]=='"')break;}Need(i<raw.Length);int end=i+1;while(end<raw.Length&&Char.IsWhiteSpace(raw[end]))end++;if(end<raw.Length&&raw[end]==':'){Need(stack.Count>0&&!escaped&&stack.Peek().Add(raw.Substring(start,i-start)));}}}Need(stack.Count==0);}
}
'@

function Need([bool]$value){if(!$value){throw 'Original fixed maintenance scope unavailable'}}
function Hash-Bytes([byte[]]$bytes){return [AglitQualificationCustody]::Hash($bytes)}
function Canonical($value){
 if($null -eq $value -or $value -is [string] -or $value -is [ValueType]){return $value}
 if($value -is [System.Collections.IDictionary]){$result=[ordered]@{};foreach($key in @($value.Keys|Sort-Object)){$result[$key]=Canonical $value[$key]};return $result}
 if($value -is [array]){return ,@($value|ForEach-Object {Canonical $_})}
 $result=[ordered]@{};foreach($property in @($value.PSObject.Properties|Sort-Object Name)){$result[$property.Name]=Canonical $property.Value};return $result
}
function Json-Bytes($value){return [Text.UTF8Encoding]::new($false,$true).GetBytes(((Canonical $value)|ConvertTo-Json -Depth 32 -Compress)+"`n")}
function Read-Json([string]$file,[int]$kind=2,[int]$maximum=65536){$bytes=[AglitQualificationCustody]::Bytes($file,$requestValue.owner.sid,$kind,$maximum);$text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes);[AglitQualificationCustody]::UniqueObjectKeys($text);return ($text|ConvertFrom-Json)}
function Closed($value,[string[]]$fields){Need ($null -ne $value -and (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -ceq (@($fields|Sort-Object)-join ','))}
function Hex($value){return $value -is [string] -and $value -cmatch '^[a-f0-9]{64}$'}
function Commit($value){return $value -is [string] -and $value -cmatch '^[a-f0-9]{40}$'}
function Uuid($value){return $value -is [string] -and $value -cmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'}
function Positive($value){return ($value -is [int] -or $value -is [long]) -and $value -gt 1 -and $value -le 2147483647}
function Same-Json($a,$b){return (Json-Bytes $a).Length -eq (Json-Bytes $b).Length -and [Convert]::ToBase64String((Json-Bytes $a)) -ceq [Convert]::ToBase64String((Json-Bytes $b))}
function Set-AdminFileAcl([string]$file,[bool]$readable){$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'));$acl.SetAccessRuleProtection($true,$false);foreach($who in @('S-1-5-32-544','S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))};if($readable){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($requestValue.owner.sid),[Security.AccessControl.FileSystemRights]::ReadAndExecute,[Security.AccessControl.AccessControlType]::Allow))};[IO.File]::SetAccessControl($file,$acl)}
function Write-Json([string]$file,$value,[bool]$exclusive=$false,[bool]$readable=$false){
 $bytes=Json-Bytes $value;Need ($bytes.Length -le 65536)
 $temporary=$file+'.'+[guid]::NewGuid().ToString()+'.tmp'
 $guard=[AglitQualificationCustody+Chain]::new($temporary,$requestValue.owner.sid)
 try{$stream=[IO.FileStream]::new($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()};Set-AdminFileAcl $temporary $readable
  if($exclusive){[IO.File]::Move($temporary,$file)}else{if([IO.File]::Exists($file)){$null=[AglitQualificationCustody]::Read($file,$false,$requestValue.owner.sid,2,65536);[IO.File]::Replace($temporary,$file,$null)}else{[IO.File]::Move($temporary,$file)}}
  $held=[AglitQualificationCustody]::Bytes($file,$requestValue.owner.sid,([int](2+[int]$readable)),65536);Need ([Convert]::ToBase64String($held) -ceq [Convert]::ToBase64String($bytes));$guard.Current();return (Hash-Bytes $bytes)
 }finally{$guard.Dispose()}
}
function Native-Occurrence([int]$nativePid,[string]$sid){
 $first=Get-CimInstance Win32_Process -Filter ('ProcessId='+$nativePid) -OperationTimeoutSec 5
 Need ($null -ne $first -and $first.ExecutablePath -is [string] -and (Invoke-CimMethod -InputObject $first -MethodName GetOwnerSid -OperationTimeoutSec 5).Sid -ceq $sid)
 $birth=$first.CreationDate.ToUniversalTime().ToString('o');$binary=[AglitQualificationCustody]::Read([IO.Path]::GetFullPath($first.ExecutablePath),$false,$requestValue.owner.sid,0,268435456)
 $second=Get-CimInstance Win32_Process -Filter ('ProcessId='+$nativePid) -OperationTimeoutSec 5
 Need ($null -ne $second -and $second.CreationDate.ToUniversalTime().ToString('o') -ceq $birth -and $second.ExecutablePath -ieq $first.ExecutablePath)
 return [pscustomobject][ordered]@{pid=$nativePid;birthDigest=Hash-Bytes ([Text.Encoding]::UTF8.GetBytes($birth));executableSha256=$binary.sha256}
}
function Assert-Coordinator {Need (Same-Json (Native-Occurrence $requestValue.coordinator.pid $requestValue.owner.sid) $requestValue.coordinator)}

# Request properties have no paths, commands, credentials or override switches.
$rawBuilder=[Text.StringBuilder]::new();$characters=New-Object char[] 4096
while(($count=[Console]::In.Read($characters,0,$characters.Length)) -gt 0){Need ($rawBuilder.Length+$count -le 65536);$null=$rawBuilder.Append($characters,0,$count)}
$rawRequest=$rawBuilder.ToString();[AglitQualificationCustody]::UniqueObjectKeys($rawRequest)
$requestValue=$rawRequest|ConvertFrom-Json
Closed $requestValue @('version','kind','action','scopeId','platform','owner','candidate','original','coordinator')
Need ($requestValue.version -is [int] -and $requestValue.version -eq 1 -and $requestValue.kind -ceq 'aglit-customer-qualification-maintenance-request-v1' -and $requestValue.platform -ceq 'win' -and $requestValue.action -cin @('checkpoint','status','restore') -and (Uuid $requestValue.scopeId))
Closed $requestValue.owner @('sid','hostBinding')
Need ($requestValue.owner.sid -is [string] -and $requestValue.owner.sid -cmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$' -and ($callerSid -ceq $requestValue.owner.sid -or $callerSid -ceq 'S-1-5-18'))
Need ($requestValue.owner.hostBinding -is [string] -and $requestValue.owner.hostBinding -cmatch '^[A-Fa-f0-9]{8}-(?:[A-Fa-f0-9]{4}-){3}[A-Fa-f0-9]{12}$')
Closed $requestValue.candidate @('jobId','resourceId','sourceCommit','sourceTree','versionString','inputSha256','installerSha256','executableSha256','asarSha256','entrySha256')
Need ((Uuid $requestValue.candidate.jobId) -and $requestValue.candidate.resourceId -ceq 'customer-download-win' -and (Commit $requestValue.candidate.sourceCommit) -and (Commit $requestValue.candidate.sourceTree) -and $requestValue.candidate.versionString -is [string] -and $requestValue.candidate.versionString -cmatch '^\d+\.\d+\.\d+$')
foreach($name in @('inputSha256','installerSha256','executableSha256','asarSha256','entrySha256')){Need (Hex $requestValue.candidate.$name)}
Closed $requestValue.original @('deviceId','deviceFingerprint','vmId','installedSourceCommit')
Need ($requestValue.original.deviceId -is [string] -and $requestValue.original.deviceId -cmatch '^[a-f0-9]{16}$' -and (Hex $requestValue.original.deviceFingerprint) -and (Uuid $requestValue.original.vmId) -and (Commit $requestValue.original.installedSourceCommit))
Closed $requestValue.coordinator @('pid','birthDigest','executableSha256')
Need ((Positive $requestValue.coordinator.pid) -and (Hex $requestValue.coordinator.birthDigest) -and (Hex $requestValue.coordinator.executableSha256))
$actualUuid=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID
Need ($actualUuid -ieq $requestValue.owner.hostBinding)
$profileKey=[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\'+$requestValue.owner.sid,$false)
Need ($null -ne $profileKey)
try{$runtimeHome=$profileKey.GetValue('ProfileImagePath',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}finally{$profileKey.Dispose()}
Need ($runtimeHome -is [string]);$osDrive=[IO.Path]::GetPathRoot($nativeSystem).TrimEnd('\');$osRoot=[IO.Directory]::GetParent($nativeSystem).FullName
$runtimeHome=[regex]::Replace($runtimeHome,'(?i)%SystemDrive%',{param($m)$osDrive});$runtimeHome=[regex]::Replace($runtimeHome,'(?i)%SystemRoot%',{param($m)$osRoot});Need (!$runtimeHome.Contains('%'))
Need ([IO.Path]::IsPathRooted($runtimeHome) -and [IO.Path]::GetFullPath($runtimeHome) -ieq $runtimeHome -and $runtimeHome -cmatch '^[A-Za-z]:\\[^\x00-\x1f\x7f]+$')
$appParent=Join-Path $runtimeHome 'AppData\Local\Programs';$profileParent=Join-Path $runtimeHome 'AppData\Roaming'
$enrollmentParent=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed'
$scopePaths=[ordered]@{app=Join-Path $appParent 'Aglit AI';profile=Join-Path $profileParent 'Aglit Customer Host';appBackup=Join-Path $appParent ('.Aglit AI.'+$requestValue.scopeId+'.original');profileBackup=Join-Path $profileParent ('.Aglit Customer Host.'+$requestValue.scopeId+'.original');freshApp=Join-Path $appParent ('.Aglit AI.'+$requestValue.scopeId+'.qualified');freshProfile=Join-Path $profileParent ('.Aglit Customer Host.'+$requestValue.scopeId+'.qualified');enrollment=Join-Path $enrollmentParent 'host-vm-enrollment.json';enrollmentBackup=Join-Path $enrollmentParent ('.host-vm-enrollment.'+$requestValue.scopeId+'.checkpoint.json')}
$maintenancePhase='custody'
foreach($path in @($maintenanceRoot,(Join-Path $maintenanceRoot 'helpers'))){$null=[AglitQualificationCustody]::Read($path,$true,$requestValue.owner.sid,3,1)}
Need (([AglitQualificationCustody]::Read($PSCommandPath,$false,$requestValue.owner.sid,3,262144)).sha256 -ceq $helperHash)
foreach($name in @('scopes','receipts')){$directory=Join-Path $maintenanceRoot $name;if(![IO.Directory]::Exists($directory)){[AglitQualificationCustody]::NewAdminDirectory($directory,$requestValue.owner.sid,($name -ceq 'receipts'))};$null=[AglitQualificationCustody]::Read($directory,$true,$requestValue.owner.sid,([int](2+[int]($name -ceq 'receipts'))),1)}
$scopeDirectory=Join-Path (Join-Path $maintenanceRoot 'scopes') $requestValue.scopeId
$checkpointFile=Join-Path $scopeDirectory 'checkpoint.json';$journalFile=Join-Path $scopeDirectory 'journal.json'
$activeFile=Join-Path $maintenanceRoot 'active.json';$terminalFile=Join-Path (Join-Path $maintenanceRoot 'receipts') ($requestValue.scopeId+'.json')

function Proof([string]$path,[bool]$directory,[int]$kind,[long]$maximum=65536){return [AglitQualificationCustody]::Read($path,$directory,$requestValue.owner.sid,$kind,$maximum)}
function Exists([string]$path){return [IO.Directory]::Exists($path) -or [IO.File]::Exists($path)}
function Same-Identity($a,$b){return $a.identity -ceq $b.identity -and $a.securitySha256 -ceq $b.securitySha256 -and $a.owner -ceq $b.owner -and $a.created -ceq $b.created -and $a.directory -eq $b.directory -and $a.attributes -eq $b.attributes -and $a.sha256 -ceq $b.sha256 -and $a.bytes -eq $b.bytes}
function Move-Original([string]$from,[string]$to,$expected,[int]$kind){
 $a=Exists $from;$b=Exists $to;Need ($a -ne $b)
 $selected=if($a){$from}else{$to};Need (Same-Identity (Proof $selected $expected.directory $kind) $expected)
 if($a){$native=[AglitQualificationCustody+Proof]::new();foreach($field in @('identity','owner','securitySha256','sha256','created','written','bytes','attributes','directory')){$native.$field=$expected.$field};[AglitQualificationCustody]::Move($from,$to,$requestValue.owner.sid,$native,$kind)}
 Need (Same-Identity (Proof $to $expected.directory $kind) $expected)
}
function App-Admission([string]$app,[string]$source,$candidate=$null){
 $null=Proof $app $true 0
 $entryPath=Join-Path $app 'resources\customer-host-entry.json';$entryBytes=[AglitQualificationCustody]::Bytes($entryPath,$requestValue.owner.sid,0,16384)
 $entry=[Text.Encoding]::UTF8.GetString($entryBytes)|ConvertFrom-Json
 Need ($entry.kind -ceq 'aglit-customer-controller-entry-v1' -and $entry.sourceCommit -ceq $source)
 $executable=Join-Path $app 'Aglit AI.exe'
 $result=[ordered]@{executableSha256=(Proof $executable $false 0 268435456).sha256;asarSha256=(Proof (Join-Path $app 'resources\app.asar') $false 0 1073741824).sha256;entrySha256=Hash-Bytes $entryBytes}
 if($null -ne $candidate){Need (!$entry.PSObject.Properties['buildFlavor'] -and $entry.version -ceq $candidate.versionString);foreach($key in @('executableSha256','asarSha256','entrySha256')){Need ($result[$key] -ceq $candidate.$key)}}
 return [pscustomobject]$result
}
function Native-Rows {$rows=@(Get-CimInstance Win32_Process -OperationTimeoutSec 10);Need ($rows.Count -le 8192);return ,$rows}
function Assert-ConsumersClosed([string[]]$paths){
 foreach($row in (Native-Rows)){
  if($row.ProcessId -eq $PID){continue}
  foreach($path in $paths){
   if($row.ExecutablePath -and ($row.ExecutablePath -ieq $path -or $row.ExecutablePath.StartsWith($path+'\',[StringComparison]::OrdinalIgnoreCase))){throw 'Native app consumer remains active'}
   if($row.CommandLine -and $row.CommandLine.IndexOf($path,[StringComparison]::OrdinalIgnoreCase) -ge 0){throw 'Native profile consumer remains active'}
  }
  if($row.Name -ieq 'Aglit AI.exe' -and !$row.ExecutablePath){throw 'Native app consumer ownership is unknown'}
 }
}
function Vm-Admission([string]$enrollmentPath){
 $enrollmentProof=Proof $enrollmentPath $false 3
 $value=Read-Json $enrollmentPath 3
 $fields=@('kind','hostBinding','originalHostDns','runtimeSid','vmId','vmName','deviceId','publicKeyFingerprint','registrySha256')
 if($null -ne $value.PSObject.Properties['transport']){
  $fields+='transport';$transport=$value.transport
  # Preserve canonical transport metadata as opaque enrollment bytes. This
  # maintenance transaction never opens its paths or invokes either transport.
  $transportFields=@('kind','guestSid','guestHardwareId','guestNodePath','guestNodeSha256','devicePublicKey')
  Need ($null -ne $transport -and $null -ne $transport.PSObject.Properties['kind'])
  if($transport.kind -ceq 'existing-pinned-ssh-v1'){$transportFields+=@('guestAddress','sshUser','sshHostKeyAlias','sshIdentityFile','sshIdentitySha256','sshKnownHostsFile','sshKnownHostsSha256')}
  elseif($transport.kind -ceq 'existing-powershell-direct-v1'){$transportFields+=@('credentialFile','credentialSha256')}
  else{throw 'Closed existing enrollment transport required'}
  Closed $transport $transportFields
  foreach($field in $transportFields){Need ($transport.$field -is [string] -and $transport.$field.Length -gt 0 -and $transport.$field.Length -le 8192)}
 }
 Closed $value $fields
 $binding='customer-windows:'+(Hash-Bytes ([Text.Encoding]::UTF8.GetBytes($actualUuid.ToLowerInvariant())))
 Need ($value.kind -ceq 'aglit-managed-windows-hyperv-enrollment-v1' -and $value.hostBinding -ceq $binding -and $value.runtimeSid -ceq $requestValue.owner.sid -and $value.vmId -ceq $requestValue.original.vmId -and $value.deviceId -ceq $requestValue.original.deviceId -and $value.publicKeyFingerprint -ceq $requestValue.original.deviceFingerprint -and (Hex $value.registrySha256))
 Need ($value.originalHostDns -is [string] -and $value.originalHostDns -cmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$' -and $value.vmName -is [string] -and $value.vmName -cmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$')
 # Read the exact original VM only. A failed native query is never absence.
 # Retained enrollment remains the identity authority when its original object
 # was removed by separately authorized migration. This does not prove disk
 # deletion/retirement or bind a replacement VM, and grants no recovery action.
 $machine=@(Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter ("Name='"+$value.vmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop)
 Need ($machine.Count -le 1)
 if($machine.Count -eq 0){
  # With no native object to attribute a consumer to, refuse every Hyper-V
  # worker/viewer. The same exact absence is re-admitted during restoration.
  $workers=Vm-Workers;Need ($workers.Count -eq 0)
  $state='object-absent';$enabledState=$null
 }else{
  Need ($machine[0].ElementName -ceq $value.vmName)
  $state='registered';$enabledState=[int]$machine[0].EnabledState
 }
 return [pscustomobject][ordered]@{enrollment=$enrollmentProof;enrollmentSha256=$enrollmentProof.sha256;vmId=$value.vmId;vmName=$value.vmName;state=$state;enabledState=$enabledState}
}
function Vm-Workers {
 $result=@();foreach($row in (Native-Rows)){
  if($row.Name -iin @('vmwp.exe','vmconnect.exe')){
   Need ($row.ExecutablePath -is [string]);$sid=(Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid -OperationTimeoutSec 5).Sid
   Need ($sid -cin @($requestValue.owner.sid,'S-1-5-18'))
   $result+=Native-Occurrence ([int]$row.ProcessId) $sid
  }
 };Need ($result.Count -le 128);return ,$result
}
function Assert-NoNewVmConsumer($before){foreach($current in (Vm-Workers)){Need (@($before|Where-Object {Same-Json $_ $current}).Count -eq 1)}}
function Quiesce-Original($app){
 $running=@((Native-Rows)|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($scopePaths.app+'\',[StringComparison]::OrdinalIgnoreCase)})
 if(!$running.Count){Assert-ConsumersClosed @($scopePaths.app,$scopePaths.profile);return $null}
 $descriptor=Join-Path $scopePaths.profile 'managed-update-owner.json';$descriptorBytes=[AglitQualificationCustody]::Bytes($descriptor,$requestValue.owner.sid,1,4096)
 $owner=[Text.Encoding]::UTF8.GetString($descriptorBytes)|ConvertFrom-Json
 Closed $owner @('broker','capability','endpoint','executable','installedSource','instanceId','kind','owner','pid');Closed $owner.owner @('sid');Closed $owner.broker @('creationTicks','executable','pid')
 $expectedExecutable=Join-Path $scopePaths.app 'Aglit AI.exe';$expectedBroker=Join-Path $nativeSystem 'WindowsPowerShell\v1.0\powershell.exe'
 Need ($owner.kind -ceq 'aglit-host-update-owner-v1' -and $owner.owner.sid -ceq $requestValue.owner.sid -and $owner.installedSource -ceq $requestValue.original.installedSourceCommit -and $owner.executable -ieq $expectedExecutable -and (Positive $owner.pid) -and (Positive $owner.broker.pid) -and (Hex $owner.capability) -and (Uuid $owner.instanceId) -and $owner.endpoint -is [string] -and $owner.endpoint -cmatch '^\\\\\.\\pipe\\aglit-host-update-[a-f0-9]{64}$')
 Need ($owner.broker.executable -ieq $expectedBroker -and $owner.broker.creationTicks -is [string] -and $owner.broker.creationTicks -cmatch '^[0-9]{1,19}$')
 $native=Native-Occurrence $owner.pid $requestValue.owner.sid;Need ($native.executableSha256 -ceq $app.executableSha256)
 $main=[Diagnostics.Process]::GetProcessById($owner.pid);$null=$main.Handle;$mainBirth=$main.StartTime.ToUniversalTime().Ticks
 $pipe=$null;$brokerProcess=$null
 try{
  $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$owner.endpoint.Substring('\\.\pipe\'.Length),[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::Asynchronous,[Security.Principal.TokenImpersonationLevel]::Identification);$pipe.Connect(5000)
  [uint32]$serverPid=0;Need ([AglitQualificationCustody]::GetNamedPipeServerProcessId($pipe.SafePipeHandle,[ref]$serverPid) -and $serverPid -eq $owner.broker.pid)
  $broker=Get-CimInstance Win32_Process -Filter ('ProcessId='+$serverPid) -OperationTimeoutSec 5
  Need ($null -ne $broker -and $broker.ExecutablePath -ieq $expectedBroker -and $broker.ParentProcessId -eq $owner.pid -and (Invoke-CimMethod -InputObject $broker -MethodName GetOwnerSid -OperationTimeoutSec 5).Sid -ceq $requestValue.owner.sid)
  $brokerProcess=[Diagnostics.Process]::GetProcessById([int]$serverPid);$null=$brokerProcess.Handle
  Need ($brokerProcess.StartTime.ToUniversalTime().Ticks.ToString() -ceq $owner.broker.creationTicks -and $brokerProcess.StartTime.ToUniversalTime().Ticks -ge $mainBirth -and !$main.HasExited -and (Hash-Bytes ([AglitQualificationCustody]::Bytes($descriptor,$requestValue.owner.sid,1,4096))) -ceq (Hash-Bytes $descriptorBytes))
  $requestId=[guid]::NewGuid().ToString();$message=Json-Bytes ([ordered]@{action='prepare-update';capability=$owner.capability;installedSource=$owner.installedSource;instanceId=$owner.instanceId;requestId=$requestId})
  try{$pipe.Write($message,0,$message.Length);$pipe.Flush()}finally{[Array]::Clear($message,0,$message.Length);$owner.capability=$null}
  $buffer=New-Object byte[] 4097;$at=0;$watch=[Diagnostics.Stopwatch]::StartNew();$ended=$false
  while(!$ended -and $at -lt $buffer.Length){$read=$pipe.ReadAsync($buffer,$at,1);Need ($read.Wait([Math]::Max(1,20000-[int]$watch.ElapsedMilliseconds)));if($read.Result -ne 1){break};$ended=$buffer[$at] -eq 10;$at++;Need ($watch.ElapsedMilliseconds -lt 20000)}
  Need ($ended -and $at -le 4096);$ack=[Text.UTF8Encoding]::new($false,$true).GetString($buffer,0,$at)|ConvertFrom-Json
  Closed $ack @('instanceId','installedSource','kind','pid','requestId','status')
  Need ($ack.kind -ceq 'aglit-host-update-ack-v1' -and $ack.status -ceq 'quiescent' -and $ack.installedSource -ceq $owner.installedSource -and $ack.instanceId -ceq $owner.instanceId -and $ack.requestId -ceq $requestId -and $ack.pid -eq $owner.pid)
  $pipe.Dispose();$pipe=$null;Need ($main.WaitForExit(20000) -and $brokerProcess.WaitForExit(5000))
 }finally{if($null -ne $pipe){$pipe.Dispose()};if($null -ne $brokerProcess){$brokerProcess.Dispose()};$main.Dispose()}
 Assert-ConsumersClosed @($scopePaths.app,$scopePaths.profile);return $native
}
function Publish-Receipt($checkpoint,[string]$checkpointHash,[string]$phase,$journal){
 $value=[ordered]@{version=1;kind='aglit-customer-qualification-maintenance-receipt-v1';scopeId=$requestValue.scopeId;platform='win';phase=$phase;owner=$requestValue.owner;candidate=$requestValue.candidate;coordinator=$requestValue.coordinator;profilePath=$scopePaths.profile;appPath=$scopePaths.app;checkpointSha256=$checkpointHash;helperSourceSha256=$helperHash;createdAt=$checkpoint.createdAt;updatedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();originalRestored=$phase -ceq 'restored';freshProfilePreserved=$phase -ceq 'restored' -and $null -ne $journal.freshProfile}
 if($phase -ceq 'restored' -and $null -ne $journal.nativeEventJournalSha256){$value.nativeEventJournalSha256=$journal.nativeEventJournalSha256}
 $file=if($phase -ceq 'active'){$activeFile}else{$terminalFile}
 $null=Write-Json $file $value $true $true;return [pscustomobject]$value
}
function Read-Receipt([string]$file,[string]$phase,[string]$checkpointHash){
 $value=Read-Json $file 3
 $fields=@('version','kind','scopeId','platform','phase','owner','candidate','coordinator','profilePath','appPath','checkpointSha256','helperSourceSha256','createdAt','updatedAt','originalRestored','freshProfilePreserved')
 if($null -ne $value.PSObject.Properties['nativeEventJournalSha256']){Need ($phase -ceq 'restored' -and (Hex $value.nativeEventJournalSha256));$fields+='nativeEventJournalSha256'}
 Closed $value $fields
 Need ($value.version -eq 1 -and $value.kind -ceq 'aglit-customer-qualification-maintenance-receipt-v1' -and $value.scopeId -ceq $requestValue.scopeId -and $value.platform -ceq 'win' -and $value.phase -ceq $phase -and $value.checkpointSha256 -ceq $checkpointHash -and $value.helperSourceSha256 -ceq $helperHash)
 foreach($field in @('owner','candidate','coordinator')){Need (Same-Json $value.$field $requestValue.$field)}
 Need ($value.appPath -ieq $scopePaths.app -and $value.profilePath -ieq $scopePaths.profile -and $value.createdAt -eq $checkpoint.createdAt -and ($value.updatedAt -is [long] -or $value.updatedAt -is [int]) -and $value.updatedAt -ge $value.createdAt)
 Need ($value.originalRestored -is [bool] -and $value.originalRestored -eq ($phase -ceq 'restored') -and $value.freshProfilePreserved -is [bool] -and $value.freshProfilePreserved -eq ($phase -ceq 'restored' -and $null -ne $journal.freshProfile))
 if($null -ne $value.PSObject.Properties['nativeEventJournalSha256']){Need ($value.nativeEventJournalSha256 -ceq $journal.nativeEventJournalSha256)}else{Need ($null -eq $journal.nativeEventJournalSha256)}
 return $value
}
function Save-Journal([string]$phase){$journal.phase=$phase;$null=Write-Json $journalFile $journal}

$maintenancePhase='lock'
$lockPath=Join-Path $maintenanceRoot 'maintenance.lock'
if(![IO.File]::Exists($lockPath)){$createdLock=[IO.FileStream]::new($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$createdLock.WriteByte(1);$createdLock.Flush($true)}finally{$createdLock.Dispose()};Set-AdminFileAcl $lockPath $false}
$null=Proof $lockPath $false 2
$lock=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try{
 if($requestValue.action -ceq 'checkpoint'){
  $maintenancePhase='checkpoint-admission'
  Need (!(Exists $activeFile) -and !(Exists $scopeDirectory) -and !(Exists $terminalFile));Assert-Coordinator
  foreach($name in @('appBackup','profileBackup','freshApp','freshProfile','enrollmentBackup')){Need (!(Exists $scopePaths[$name]))}
  $app=App-Admission $scopePaths.app $requestValue.original.installedSourceCommit
  $profileProof=Proof $scopePaths.profile $true 1;$appProof=Proof $scopePaths.app $true 0
  $vm=Vm-Admission $scopePaths.enrollment;$workers=Vm-Workers
  $closedHost=Quiesce-Original $app
  Need (Same-Json (Vm-Admission $scopePaths.enrollment) $vm);Assert-NoNewVmConsumer $workers
  Need ((Same-Identity (Proof $scopePaths.profile $true 1) $profileProof) -and (Same-Identity (Proof $scopePaths.app $true 0) $appProof) -and (Same-Json (App-Admission $scopePaths.app $requestValue.original.installedSourceCommit) $app));Assert-Coordinator
  [AglitQualificationCustody]::NewAdminDirectory($scopeDirectory,$requestValue.owner.sid,$false)
  $checkpoint=[ordered]@{version=1;kind='aglit-customer-qualification-maintenance-checkpoint-v1';request=$requestValue;helperSourceSha256=$helperHash;createdAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();paths=$scopePaths;profile=$profileProof;app=$appProof;appAdmission=$app;vm=$vm;vmWorkers=$workers;closedHost=$closedHost}
  $checkpointHash=Write-Json $checkpointFile $checkpoint $true
  $journal=[pscustomobject][ordered]@{version=1;checkpointSha256=$checkpointHash;phase='prepared';freshApp=$null;freshProfile=$null;nativeEventJournalSha256=$null}
  $null=Write-Json $journalFile $journal $true
  foreach($pair in @(@('app','appBackup',0),@('profile','profileBackup',1))){$maintenancePhase=$pair[0]+'-checkpoint-pending';Save-Journal $maintenancePhase;Move-Original $scopePaths[$pair[0]] $scopePaths[$pair[1]] $checkpoint[$pair[0]] $pair[2]}
  $maintenancePhase='enrollment-checkpoint-pending';Save-Journal $maintenancePhase;Move-Original $scopePaths.enrollment $scopePaths.enrollmentBackup $vm.enrollment 3
  Need (!(Exists $scopePaths.app) -and !(Exists $scopePaths.profile) -and !(Exists $scopePaths.enrollment));Save-Journal 'active'
  $result=Publish-Receipt $checkpoint $checkpointHash 'active' $journal
 }else{
  $maintenancePhase='read-original-checkpoint'
  $null=Proof $scopeDirectory $true 2;$checkpoint=Read-Json $checkpointFile
  Closed $checkpoint @('version','kind','request','helperSourceSha256','createdAt','paths','profile','app','appAdmission','vm','vmWorkers','closedHost')
  Need ($checkpoint.version -eq 1 -and $checkpoint.kind -ceq 'aglit-customer-qualification-maintenance-checkpoint-v1' -and $checkpoint.helperSourceSha256 -ceq $helperHash -and (Same-Json $checkpoint.paths $scopePaths))
  foreach($field in @('version','kind','scopeId','platform','owner','candidate','original','coordinator')){Need (Same-Json $checkpoint.request.$field $requestValue.$field)}
  $checkpointHash=(Proof $checkpointFile $false 2).sha256;$journal=Read-Json $journalFile
  Closed $journal @('version','checkpointSha256','phase','freshApp','freshProfile','nativeEventJournalSha256')
  $phases=@('prepared','app-checkpoint-pending','profile-checkpoint-pending','enrollment-checkpoint-pending','active','app-preserve-pending','profile-preserve-pending','enrollment-restore-pending','profile-restore-pending','app-restore-pending','restored-pending','restored')
  Need ($journal.version -eq 1 -and $journal.checkpointSha256 -ceq $checkpointHash -and $journal.phase -cin $phases -and ($null -eq $journal.nativeEventJournalSha256 -or (Hex $journal.nativeEventJournalSha256)))
  if($journal.phase -ceq 'restored'){
   $result=Read-Receipt $terminalFile 'restored' $checkpointHash
  }elseif($requestValue.action -ceq 'status'){
   Need ($journal.phase -ceq 'active');Assert-Coordinator
   Need (!(Exists $scopePaths.enrollment) -and (Proof $scopePaths.enrollmentBackup $false 3).sha256 -ceq $checkpoint.vm.enrollmentSha256)
   $result=Read-Receipt $activeFile 'active' $checkpointHash
  }else{
   Need ($requestValue.action -ceq 'restore');$maintenancePhase='restore-admission'
   $enrollment=if(Exists $scopePaths.enrollmentBackup){$scopePaths.enrollmentBackup}else{$scopePaths.enrollment}
   Need (Same-Json (Vm-Admission $enrollment) $checkpoint.vm)
   $originalApp=if(Exists $scopePaths.appBackup){$scopePaths.appBackup}else{$scopePaths.app}
   Need (Same-Json (App-Admission $originalApp $requestValue.original.installedSourceCommit) $checkpoint.appAdmission)
   Assert-ConsumersClosed @($scopePaths.app,$scopePaths.profile,$scopePaths.appBackup,$scopePaths.profileBackup,$scopePaths.freshApp,$scopePaths.freshProfile);Assert-NoNewVmConsumer $checkpoint.vmWorkers
   # Revoke eligibility before touching a candidate or restoring any original.
   if(Exists $activeFile){$active=Read-Receipt $activeFile 'active' $checkpointHash;[IO.File]::Delete($activeFile)}
   foreach($pair in @(@('app','freshApp',0),@('profile','freshProfile',1))){
    $key=$pair[0];$archive=$pair[1];$kind=[int]$pair[2]
    if(Exists $scopePaths[$key]){
     $found=Proof $scopePaths[$key] $true $kind
     if(!(Same-Identity $found $checkpoint.$key)){
      if($key -ceq 'app'){$null=App-Admission $scopePaths.app $requestValue.candidate.sourceCommit $requestValue.candidate}
      else{
       $events=Join-Path $scopePaths.profile 'customer-download-native-observation\events.jsonl'
       if(Exists (Split-Path -Parent $events)){$null=Proof (Split-Path -Parent $events) $true 1;if(Exists $events){$eventLength=[AglitQualificationCustody]::PrivateLength($events,$requestValue.owner.sid,1048576);if($eventLength -gt 0){$eventHash=(Proof $events $false 1 1048576).sha256;Need ($null -eq $journal.nativeEventJournalSha256 -or $journal.nativeEventJournalSha256 -ceq $eventHash);$journal.nativeEventJournalSha256=$eventHash}}}
      }
      Need ($null -eq $journal.$archive -or (Same-Identity $journal.$archive $found));$journal.$archive=$found
      $maintenancePhase=$key+'-preserve-pending';Save-Journal $maintenancePhase;Move-Original $scopePaths[$key] $scopePaths[$archive] $found $kind
     }else{Need (!(Exists $scopePaths[$key+'Backup']))}
    }elseif(Exists $scopePaths[$archive]){Need ($null -ne $journal.$archive -and (Same-Identity (Proof $scopePaths[$archive] $true $kind) $journal.$archive))}
   }
   foreach($pair in @(@('enrollmentBackup','enrollment','enrollment-restore-pending',3),@('profileBackup','profile','profile-restore-pending',1),@('appBackup','app','app-restore-pending',0))){$maintenancePhase=$pair[2];Save-Journal $maintenancePhase;$expected=if($pair[1] -ceq 'enrollment'){$checkpoint.vm.enrollment}else{$checkpoint.($pair[1])};Move-Original $scopePaths[$pair[0]] $scopePaths[$pair[1]] $expected $pair[3]}
   Need ((Same-Json (Vm-Admission $scopePaths.enrollment) $checkpoint.vm) -and (Same-Json (App-Admission $scopePaths.app $requestValue.original.installedSourceCommit) $checkpoint.appAdmission));Assert-NoNewVmConsumer $checkpoint.vmWorkers
   $maintenancePhase='restored-pending';Save-Journal $maintenancePhase
   if(Exists $terminalFile){$result=Read-Receipt $terminalFile 'restored' $checkpointHash}else{$result=Publish-Receipt $checkpoint $checkpointHash 'restored' $journal}
   Save-Journal 'restored'
  }
 }
 [Console]::WriteLine([Text.Encoding]::UTF8.GetString((Json-Bytes $result)).TrimEnd())
}finally{$lock.Dispose()}
