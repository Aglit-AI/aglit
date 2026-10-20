# Native administrator adoption fence only. Never decrypts provisioning, changes
# a VM/profile/key, authenticates a guest or claims that restoration is complete.
[CmdletBinding(PositionalBinding=$false)]
param(
 [Parameter(Mandatory=$true)][string]$RegistryPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RegistrySha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{16}$')][string]$DeviceId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')][string]$RuntimeUser,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RetiredEnrollmentSha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$')][string]$RestoreOperationId,
 [Parameter(Mandatory=$true)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$GuestSid,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$')][string]$EnrollmentRevision
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if(![Environment]::Is64BitProcess -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Same-user elevated Windows x64 adoption required'}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Text.RegularExpressions;using System.Collections.Generic;using System.Security.AccessControl;using System.Security.Principal;using System.Security.Cryptography;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public sealed class AglitManagedVBoxEnrollment:IDisposable {
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [StructLayout(LayoutKind.Sequential)]struct SecurityAttributes{public uint Length;public IntPtr Descriptor;public bool Inherit;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr d,uint c,uint f,IntPtr t);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]static extern SafeFileHandle CreateProtectedFile(string p,uint a,uint s,ref SecurityAttributes d,uint c,uint f,IntPtr t);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint n,uint f);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityInfo(SafeFileHandle h,uint t,uint f,out IntPtr o,out IntPtr g,out IntPtr d,out IntPtr s,out IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityDescriptorLength(IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string s,uint r,out IntPtr p,out uint n);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool ReadFile(SafeFileHandle h,byte[] b,uint n,out uint r,IntPtr o);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool SetFilePointerEx(SafeFileHandle h,long d,out long p,uint m);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool WriteFile(SafeFileHandle h,byte[] b,uint n,out uint w,IntPtr o);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool FlushFileBuffers(SafeFileHandle h);
 sealed class Held{public SafeFileHandle Handle;public string Path,SecurityHash,Digest;public Info Identity;public int Kind;public bool Directory,Mutable;}
 readonly string sid;readonly List<Held> held=new List<Held>();SafeFileHandle maintenanceLock;Held lockProof;bool committed;
 public readonly string ManagedRoot,CustomerRoot,EnrollmentPath,MaintenanceRoot;
 static void Need(bool ok){if(!ok)throw new IOException("Native managed VBox adoption custody unavailable; preserve fixed files");}
 public static string Hash(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
 static Info Meta(SafeFileHandle h){Info i=default(Info);Need(h!=null&&!h.IsInvalid&&GetFileInformationByHandle(h,out i)&&(i.Attributes&0x400)==0);Need((i.Attributes&0x10)!=0||i.Links==1);return i;}
 static string Name(SafeFileHandle h){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,b,32768,0);Need(n>0&&n<32768&&b.ToString().StartsWith(@"\\?\",StringComparison.Ordinal));return b.ToString().Substring(4);}
 static void Canonical(string p){Need(!String.IsNullOrEmpty(p)&&Regex.IsMatch(p,@"^[A-Za-z]:\\")&&p.IndexOf(':',2)<0&&String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase));}
 static SafeFileHandle Open(string p,bool directory,bool mutable=false,uint sharing=1){Canonical(p);var h=CreateFile(p,directory||mutable?0x20080u:0x20081u,mutable?3u:sharing,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{var i=Meta(h);Need(((i.Attributes&0x10)!=0)==directory&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));return h;}catch{h.Dispose();throw;}}
 static byte[] Security(SafeFileHandle h){IntPtr o,g,d,s,p;Need(GetSecurityInfo(h,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);Need(n>=20&&n<=65536);var b=new byte[n];Marshal.Copy(p,b,0,(int)n);return b;}finally{LocalFree(p);}}
 // 0 native ancestor, 1 private customer custody, 2 protected admin-readable
 // state. The only extra ancestor writer admitted is the exact OS ProgramData
 // Users Write ACE; it never applies to protected/private children.
 void Access(SafeFileHandle h,string p,int kind){
  var sd=new RawSecurityDescriptor(Security(h),0);Need(sd.Owner!=null&&sd.DiscretionaryAcl!=null);string owner=sd.Owner.Value;
  const string admin="S-1-5-32-544",system="S-1-5-18",trusted="S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
  Need(kind==1?owner==sid:kind==2?owner==admin||owner==system:owner==sid||owner==admin||owner==system||owner==trusted);
  // Host-created files inherit only the already protected private parent DACL.
  // Existing private directories and administrative state must be protected.
  if(kind==2||kind==1&&(Meta(h).Attributes&0x10)!=0)Need((sd.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0);
  uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;
  bool programData=kind==0&&String.Equals(p,Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),StringComparison.OrdinalIgnoreCase)&&owner==system&&(sd.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0,own=false,sys=false;int publicWrites=0,standardWrites=0;
  foreach(GenericAce raw in sd.DiscretionaryAcl){var a=raw as CommonAce;Need(a!=null&&(a.AceQualifier==AceQualifier.AccessAllowed||kind==0&&a.AceQualifier==AceQualifier.AccessDenied));if(a.AceQualifier!=AceQualifier.AccessAllowed)continue;string who=a.SecurityIdentifier.Value;bool inherit=(a.AceFlags&AceFlags.InheritOnly)!=0;
   if(kind==1){Need((who==sid||who==system)&&a.AccessMask==(int)FileSystemRights.FullControl&&!a.IsCallback&&a.OpaqueLength==0);if(!inherit){own|=who==sid;sys|=who==system;}}
   else if(kind==2)Need(!a.IsCallback&&a.OpaqueLength==0&&(who==admin||who==system||who==sid&&((uint)a.AccessMask&writes)==0));
   else if(!inherit&&((uint)a.AccessMask&writes)!=0&&(who!=sid||programData)&&who!=admin&&who!=system&&who!=trusted){publicWrites++;if(programData&&who=="S-1-5-32-545"&&a.AccessMask==(int)FileSystemRights.Write&&a.AceFlags==AceFlags.ContainerInherit&&!a.IsCallback&&a.OpaqueLength==0)Need(++standardWrites==1);else Need((who=="S-1-5-11"||who=="S-1-5-32-545")&&a.AccessMask==(int)FileSystemRights.AppendData&&!a.IsCallback&&a.OpaqueLength==0);}
  }if(kind==1)Need(own&&sys);if(standardWrites!=0)Need(publicWrites==1);
 }
 static bool Identity(Info a,Info b){return a.Volume==b.Volume&&a.HighIndex==b.HighIndex&&a.LowIndex==b.LowIndex&&a.Attributes==b.Attributes&&a.Links==b.Links;}
 static bool Same(Info a,Info b){return Identity(a,b)&&a.HighSize==b.HighSize&&a.LowSize==b.LowSize&&a.Creation.dwHighDateTime==b.Creation.dwHighDateTime&&a.Creation.dwLowDateTime==b.Creation.dwLowDateTime&&a.Write.dwHighDateTime==b.Write.dwHighDateTime&&a.Write.dwLowDateTime==b.Write.dwLowDateTime;}
 static byte[] Bytes(SafeFileHandle h,int maximum){Info i=Meta(h);long length=((long)i.HighSize<<32)|i.LowSize;Need(length>0&&length<=maximum);long p;Need(SetFilePointerEx(h,0,out p,0)&&p==0);var b=new byte[(int)length];int at=0;while(at<b.Length){var part=new byte[Math.Min(65536,b.Length-at)];uint n;Need(ReadFile(h,part,(uint)part.Length,out n,IntPtr.Zero)&&n>0);Buffer.BlockCopy(part,0,b,at,(int)n);Array.Clear(part,0,part.Length);at+=(int)n;}Need(Same(i,Meta(h)));return b;}
 Held Keep(string p,bool directory,int kind,bool mutable=false,uint sharing=1){var h=Open(p,directory,mutable,sharing);try{Access(h,p,kind);var v=new Held{Handle=h,Path=p,Identity=Meta(h),SecurityHash=Hash(Security(h)),Kind=kind,Directory=directory,Mutable=mutable};held.Add(v);return v;}catch{h.Dispose();throw;}}
 void Chain(string p){for(string at=Path.GetDirectoryName(p);!String.IsNullOrEmpty(at);){Keep(at,true,0);string next=Path.GetDirectoryName(at);if(next==at)break;at=next;}}
 public AglitManagedVBoxEnrollment(string runtimeSid){sid=runtimeSid;Need(Regex.IsMatch(sid,@"^S-1-5-21-(\d+-){3}\d+$"));ManagedRoot=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"Aglit AI Host Controller","managed");EnrollmentPath=Path.Combine(ManagedRoot,"host-vm-enrollment.json");MaintenanceRoot=Path.Combine(Path.GetDirectoryName(ManagedRoot),"customer-qualification-maintenance");CustomerRoot=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"Aglit Customer Host","customer-windows-guests-v1");try{Chain(EnrollmentPath);Keep(ManagedRoot,true,2);Keep(Path.GetDirectoryName(ManagedRoot),true,2);Keep(MaintenanceRoot,true,2);Chain(Path.Combine(CustomerRoot,"current.json"));Keep(CustomerRoot,true,1);Keep(Path.GetDirectoryName(CustomerRoot),true,1);}catch{Dispose();throw;}}
 public byte[] HoldBytes(string p,int kind,int maximum){Chain(p);var v=Keep(p,false,kind);var b=Bytes(v.Handle,maximum);v.Digest=Hash(b);return b;}
 public void HoldDirectory(string p,int kind){Chain(p);Keep(p,true,kind);}
 public void HoldMedia(string p){Chain(p);Keep(p,false,1,true);}
 public void HoldOracle(string p){Chain(p);Keep(p,false,0);}
 void Check(Held v){Info now=Meta(v.Handle);Need((v.Mutable||v.Directory?Identity(v.Identity,now):Same(v.Identity,now))&&Hash(Security(v.Handle))==v.SecurityHash&&String.Equals(Name(v.Handle),v.Path,StringComparison.OrdinalIgnoreCase));Access(v.Handle,v.Path,v.Kind);if(v.Digest!=null){byte[] b=Bytes(v.Handle,(int)(((long)v.Identity.HighSize<<32)|v.Identity.LowSize));try{Need(Hash(b)==v.Digest);}finally{Array.Clear(b,0,b.Length);}}if(!Object.ReferenceEquals(v,lockProof))using(var named=Open(v.Path,v.Directory,v.Mutable)){Need(Identity(v.Identity,Meta(named)));}}
 public void Current(){foreach(var v in held)Check(v);if(lockProof!=null)Check(lockProof);}
 public void AcquireLock(){Need(maintenanceLock==null);Current();string p=Path.Combine(MaintenanceRoot,"maintenance.lock");var h=Open(p,false,false,0);try{Access(h,p,2);var i=Meta(h);Need(i.HighSize==0&&i.LowSize==1);byte[] b=Bytes(h,1);Need(b[0]==1);maintenanceLock=h;lockProof=new Held{Handle=h,Path=p,Identity=i,SecurityHash=Hash(Security(h)),Digest=Hash(b),Kind=2};}catch{h.Dispose();throw;}}
 public string Commit(byte[] bytes){Need(!committed&&maintenanceLock!=null&&bytes.Length>0&&bytes.Length<=32768);Current();IntPtr sd;uint n;Need(ConvertStringSecurityDescriptorToSecurityDescriptor("O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;GR;;;"+sid+")",1,out sd,out n));SafeFileHandle h=null;
  try{var a=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=sd,Inherit=false};h=CreateProtectedFile(EnrollmentPath,0xC0020000,1,ref a,1,0x2200000,IntPtr.Zero);}finally{LocalFree(sd);}
  // Never truncate, overwrite, delete or repair any existing/partial record.
  using(h){Need(!h.IsInvalid);Access(h,EnrollmentPath,2);uint count;Need(WriteFile(h,bytes,(uint)bytes.Length,out count,IntPtr.Zero)&&count==bytes.Length&&FlushFileBuffers(h));var raw=Bytes(h,32768);try{Need(Hash(raw)==Hash(bytes));}finally{Array.Clear(raw,0,raw.Length);}Need(String.Equals(Name(h),EnrollmentPath,StringComparison.OrdinalIgnoreCase));Current();committed=true;return Hash(bytes);}
 }
 public static void UniqueKeys(string raw){var stack=new Stack<HashSet<string>>();for(int i=0;i<raw.Length;i++){if(raw[i]=='{')stack.Push(new HashSet<string>(StringComparer.OrdinalIgnoreCase));else if(raw[i]=='}'){Need(stack.Count>0);stack.Pop();}else if(raw[i]=='"'){int start=++i;bool escaped=false;for(;i<raw.Length;i++){if(raw[i]=='\\'){escaped=true;i++;continue;}if(raw[i]=='"')break;}Need(i<raw.Length);int end=i+1;while(end<raw.Length&&Char.IsWhiteSpace(raw[end]))end++;if(end<raw.Length&&raw[end]==':')Need(stack.Count>0&&!escaped&&stack.Peek().Add(raw.Substring(start,i-start)));}}Need(stack.Count==0);}
 static byte[] Der(byte[] b,ref int at,int tag){Need(at<b.Length&&b[at++]==tag&&at<b.Length);int n=b[at++];if(n>=128){int c=n&127;Need(c>0&&c<=3&&at+c<=b.Length&&b[at]!=0);n=0;for(int i=0;i<c;i++)n=(n<<8)|b[at++];Need(n>=128);}Need(n>=0&&at+n<=b.Length);var v=new byte[n];Buffer.BlockCopy(b,at,v,0,n);at+=n;return v;}
 static byte[] Integer(byte[] b,ref int at){var v=Der(b,ref at,2);Need(v.Length>0&&(v[0]&128)==0&&!(v.Length>1&&v[0]==0&&(v[1]&128)==0));if(v.Length>1&&v[0]==0){var s=new byte[v.Length-1];Buffer.BlockCopy(v,1,s,0,s.Length);return s;}return v;}
 public static string RsaFingerprint(string pem){Need(pem!=null&&pem.Length>=256&&pem.Length<=8192&&Regex.IsMatch(pem,@"\A-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?\z"));string base64=Regex.Replace(pem.Replace("-----BEGIN PUBLIC KEY-----","").Replace("-----END PUBLIC KEY-----",""),@"\s","");var der=Convert.FromBase64String(base64);Need(Convert.ToBase64String(der)==base64);int a=0;var spki=Der(der,ref a,48);Need(a==der.Length);a=0;var algorithm=Der(spki,ref a,48);Need(Convert.ToBase64String(algorithm)=="BgkqhkiG9w0BAQEFAA==");var bits=Der(spki,ref a,3);Need(a==spki.Length&&bits.Length>1&&bits[0]==0);a=1;var key=Der(bits,ref a,48);Need(a==bits.Length);a=0;var modulus=Integer(key,ref a);var exponent=Integer(key,ref a);Need(a==key.Length&&modulus.Length>=256&&modulus.Length<=2048&&exponent.Length>0&&exponent.Length<=4);int leading=0;byte top=modulus[0];while(top>0){leading++;top>>=1;}Need((modulus.Length-1)*8+leading>=2048);uint e=0;foreach(byte x in exponent)e=(e<<8)|x;Need(e>=3&&(e&1)==1);using(var rsa=new RSACryptoServiceProvider()){rsa.PersistKeyInCsp=false;rsa.ImportParameters(new RSAParameters{Modulus=modulus,Exponent=exponent});Need(rsa.KeySize>=2048);}return Hash(der);}
 public void Dispose(){if(maintenanceLock!=null)maintenanceLock.Dispose();foreach(var v in held)v.Handle.Dispose();held.Clear();}
}
'@

function Need([bool]$ok){if(!$ok){throw 'Exact original managed Windows adoption scope required'}}
function Closed($value,[string[]]$fields){Need ($null -ne $value -and $value -isnot [array] -and (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -ceq (@($fields|Sort-Object)-join ','))}
function Json([byte[]]$bytes){$text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes).TrimStart([char]0xFEFF);[AglitManagedVBoxEnrollment]::UniqueKeys($text);return ,($text|ConvertFrom-Json)}
function Uuid($value){return $value -is [string] -and $value -cmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'}
$scope=$null;$raw=$null;$provisioning=$null
try{
 $sid=$identity.User.Value
 $account=@(Get-LocalUser -Name $RuntimeUser -ErrorAction Stop)
 Need ($account.Count -eq 1 -and $account[0].Enabled -and $account[0].SID.Value -ceq $sid)
 $scope=[AglitManagedVBoxEnrollment]::new($sid)
 $raw=$scope.HoldBytes($RegistryPath,0,4194304)
 Need ([AglitManagedVBoxEnrollment]::Hash($raw) -ceq $RegistrySha256)
 $registry=Json $raw;Need ($registry -is [array])
 $deviceMatches=@($registry|Where-Object {$_.deviceId -ceq $DeviceId});Need ($deviceMatches.Count -eq 1)
 $device=$deviceMatches[0]
 Need ($device.platform -ceq 'win' -and $device.runtimeTarget -ceq 'vm' -and $device.rolloutEnabled -eq $true -and $device.vmName -is [string] -and $device.vmName -cmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$')
 $hostDns=if($null -ne $device.PSObject.Properties['rolloutHostDns'] -and $device.rolloutHostDns){$device.rolloutHostDns}else{$device.dns}
 Need ($hostDns -is [string] -and $hostDns.Length -le 253 -and $hostDns -cmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$')
 $publicKey=$device.deviceIdentity.publicKey;$fingerprint=[AglitManagedVBoxEnrollment]::RsaFingerprint($publicKey)
 Need ($device.deviceIdentity.publicKeyFingerprint -is [string] -and $device.deviceIdentity.publicKeyFingerprint -ceq $fingerprint)
 $retiredPath=Join-Path $scope.ManagedRoot ('host-vm-enrollment.retired-'+$RetiredEnrollmentSha256+'.json')
 $retiredBytes=$scope.HoldBytes($retiredPath,2,32768);Need ([AglitManagedVBoxEnrollment]::Hash($retiredBytes) -ceq $RetiredEnrollmentSha256)
 $retired=Json $retiredBytes
 $oldFields=@('kind','hostBinding','originalHostDns','runtimeSid','vmId','vmName','deviceId','publicKeyFingerprint','registrySha256')
 if($null -ne $retired.PSObject.Properties['transport']){
  $oldFields+='transport';$transport=$retired.transport
  $transportFields=@('kind','guestSid','guestHardwareId','guestNodePath','guestNodeSha256','devicePublicKey')
  if($transport.kind -ceq 'existing-pinned-ssh-v1'){$transportFields+=@('guestAddress','sshUser','sshHostKeyAlias','sshIdentityFile','sshIdentitySha256','sshKnownHostsFile','sshKnownHostsSha256')}
  elseif($transport.kind -ceq 'existing-powershell-direct-v1'){$transportFields+=@('credentialFile','credentialSha256')}else{throw 'Closed retired transport metadata required'}
  Closed $transport $transportFields
  foreach($field in $transportFields){Need ($transport.$field -is [string] -and $transport.$field.Length -gt 0 -and $transport.$field.Length -le 8192)}
 }
 Closed $retired $oldFields
 Need ($retired.kind -ceq 'aglit-managed-windows-hyperv-enrollment-v1' -and (Uuid $retired.vmId) -and $retired.runtimeSid -ceq $sid -and $retired.originalHostDns -ceq $hostDns -and $retired.vmName -ceq $device.vmName -and $retired.deviceId -ceq $DeviceId -and $retired.publicKeyFingerprint -ceq $fingerprint -and $retired.registrySha256 -cmatch '^[a-f0-9]{64}$')
 $currentPath=Join-Path $scope.CustomerRoot 'current.json';$currentBytes=$scope.HoldBytes($currentPath,1,4096);$current=Json $currentBytes
 Closed $current @('kind','sid','hostBinding','installationId','vmId','phase','imageSha256')
 Need ($current.kind -ceq 'customer-windows-guest-v1' -and $current.sid -ceq $sid -and $current.hostBinding -ceq $retired.hostBinding -and (Uuid $current.installationId) -and (Uuid $current.vmId) -and $current.vmId -cne $retired.vmId -and $current.phase -ceq 'setup' -and $current.imageSha256 -is [string] -and $current.imageSha256 -cmatch '^[a-f0-9]{64}$')
 $provisioning=$scope.HoldBytes((Join-Path $scope.CustomerRoot 'guest-provisioning.dpapi'),1,16384)
 # These are sealed bytes only. The writer never decrypts or claims enrolled state.
 $engine=Join-Path $scope.CustomerRoot 'engine';$scope.HoldDirectory($engine,1)
 $null=$scope.HoldBytes((Join-Path $engine 'VirtualBox.xml'),1,2097152)
 $vmName='aglit-'+$current.vmId;$machine=Join-Path (Join-Path $scope.CustomerRoot 'machines') $vmName
 $scope.HoldDirectory((Join-Path $scope.CustomerRoot 'machines'),1);$scope.HoldDirectory($machine,1)
 $configPath=Join-Path $machine ($vmName+'.vbox');$configuration=$scope.HoldBytes($configPath,1,2097152)
 $scope.HoldMedia((Join-Path $machine 'system.vdi'));$scope.HoldMedia((Join-Path $scope.CustomerRoot 'installation.iso'))
 $settings=[Xml.XmlReaderSettings]::new();$settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit;$settings.XmlResolver=$null
 $memory=[IO.MemoryStream]::new($configuration,$false);$reader=[Xml.XmlReader]::Create($memory,$settings)
 try{$doc=[Xml.XmlDocument]::new();$doc.XmlResolver=$null;$doc.Load($reader)}finally{$reader.Dispose();$memory.Dispose()}
 $machines=@($doc.SelectNodes('//*[local-name()="Machine"]'));Need ($machines.Count -eq 1)
 $native=$machines[0];Need ($native.uuid.Trim('{}') -ceq $current.vmId -and $native.name -ceq $vmName -and $native.executionEngine -ceq 'NativeApi')
 Need ($native.SelectNodes('.//*[local-name()="SharedFolder" or local-name()="HostDrive" or local-name()="DeviceFilter" or local-name()="Forwarding"]').Count -eq 0)
 foreach($node in $native.SelectNodes('.//*[local-name()="Clipboard" or local-name()="DragAndDrop"]')){Need (!$node.GetAttribute('mode') -or $node.GetAttribute('mode') -ceq 'Disabled')}
 foreach($node in $native.SelectNodes('.//*[local-name()="RemoteDisplay"]')){Need ($node.GetAttribute('enabled') -cne 'true')}
 $adapters=@($native.SelectNodes('.//*[local-name()="Network"]/*[local-name()="Adapter"]')|Where-Object {$_.GetAttribute('enabled') -ceq 'true'})
 Need ($adapters.Count -eq 1 -and $adapters[0].GetAttribute('slot') -ceq '0' -and $null -ne $adapters[0].SelectSingleNode('./*[local-name()="NAT"]'))
 # Match the existing custody media policy, including its bounded retired answer ledger.
 $auxiliary=@();$auxiliaryPath=Join-Path $machine 'native-auxiliary-media.json'
 if(Test-Path -LiteralPath $auxiliaryPath -ErrorAction Stop){
  $aux=Json ($scope.HoldBytes($auxiliaryPath,1,4096));Closed $aux @('vmId','files');Need ($aux.vmId -ceq $current.vmId -and $aux.files -is [array] -and $aux.files.Count -le 4)
  foreach($leaf in $aux.files){Need ($leaf -is [string] -and $leaf -cmatch '^(guest-additions\.iso|Unattended-[a-f0-9-]{36}-[A-Za-z0-9._-]+\.(viso|iso|img))$');$auxPath=Join-Path $machine $leaf;$scope.HoldMedia($auxPath);$auxiliary+=$auxPath}
 }
 $media=@($native.SelectNodes('.//*[local-name()="MediaRegistry"]//*[local-name()="HardDisk" or local-name()="Image"]'));Need ($media.Count -ge 2 -and $media.Count -le 6)
 $diskSeen=$false;$imageSeen=$false
 foreach($node in $media){
  $resolved=[IO.Path]::GetFullPath([IO.Path]::Combine($machine,$node.GetAttribute('location')))
  if($resolved -ieq (Join-Path $machine 'system.vdi') -and $node.GetAttribute('format') -ceq 'VDI'){$diskSeen=$true}
  elseif($resolved -ieq (Join-Path $scope.CustomerRoot 'installation.iso')){$imageSeen=$true}
  else{Need ($auxiliary -icontains $resolved)}
 }
 Need ($diskSeen -and $imageSeen)
 $oracle=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe';$scope.HoldOracle($oracle)
 $signature=Get-AuthenticodeSignature -LiteralPath $oracle -ErrorAction Stop
 Need ($signature.Status -eq 'Valid' -and $signature.SignerCertificate -and $signature.SignerCertificate.Subject -match '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)')
 function Native-VBox {
  # Fixed native executable, argument closure and OS directories; never inherits
  # VBOX_USER_HOME, COMPLUS_* or a caller-selected executable/command.
  $start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$oracle;$start.Arguments='showvminfo '+$current.vmId+' --machinereadable';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
  $start.EnvironmentVariables.Clear()
  $windows=[Environment]::GetFolderPath('Windows');$nativeSystem=[Environment]::SystemDirectory
  $start.EnvironmentVariables['SystemRoot']=$windows;$start.EnvironmentVariables['WINDIR']=$windows;$start.EnvironmentVariables['PATH']=[IO.Path]::GetDirectoryName($oracle)+';'+$nativeSystem
  $start.EnvironmentVariables['USERPROFILE']=[Environment]::GetFolderPath('UserProfile');$start.EnvironmentVariables['APPDATA']=[Environment]::GetFolderPath('ApplicationData');$start.EnvironmentVariables['LOCALAPPDATA']=[Environment]::GetFolderPath('LocalApplicationData');$start.EnvironmentVariables['VBOX_USER_HOME']=$engine
  $process=[Diagnostics.Process]::new();$process.StartInfo=$start
  try{
   Need ($process.Start());$stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync()
   if(!$process.WaitForExit(15000)){$process.Kill();throw 'Owned bounded native VBox observation timed out'}
   Need ($stdout.Wait(2000) -and $stderr.Wait(2000) -and $process.ExitCode -eq 0)
   $output=$stdout.Result;Need ($output.Length -le 65536 -and $stderr.Result.Length -le 65536)
   $fields=@{}
   foreach($line in ($output -split '\r?\n')){if($line -cmatch '^(name|UUID|CfgFile|VMState)=(".*")$'){Need (!$fields.ContainsKey($Matches[1]));$fields[$Matches[1]]=($Matches[2]|ConvertFrom-Json)}}
   Need ($fields.Count -eq 4 -and $fields.UUID -ceq $current.vmId -and $fields.name -ceq $vmName -and $fields.CfgFile -ieq $configPath -and $fields.VMState -cin @('poweroff','running','saved','paused','aborted','stuck','starting','stopping','saving','restoring'))
  }finally{$process.Dispose()}
 }
 function Assert-Original {
  $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5 -ErrorAction Stop).UUID
  Need ($hardware -match '^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$' -and $hardware -ne '00000000-0000-0000-0000-000000000000')
  $binding='customer-windows:'+([AglitManagedVBoxEnrollment]::Hash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())))
  Need ($retired.hostBinding -ceq $binding -and [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ceq $sid)
  $local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($hostDns)|ForEach-Object {$_.IPAddressToString});Need (@($assigned|Where-Object {$local -contains $_}).Count -gt 0)
  $old=@(Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter ("Name='"+$retired.vmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop);Need ($old.Count -eq 0)
  $consumers=@(Get-CimInstance Win32_Process -Filter "Name='vmwp.exe' OR Name='vmconnect.exe'" -OperationTimeoutSec 5 -ErrorAction Stop);Need ($consumers.Count -eq 0)
  Need (!(Test-Path -LiteralPath (Join-Path $scope.MaintenanceRoot 'active.json') -ErrorAction Stop))
  Native-VBox;$scope.Current()
 }
 Assert-Original
 $scope.AcquireLock()
 Assert-Original
 $record=[ordered]@{kind='aglit-managed-windows-vbox-enrollment-v1';hostBinding=$current.hostBinding;originalHostDns=$hostDns;runtimeSid=$sid;deviceId=$DeviceId;devicePublicKey=$publicKey;publicKeyFingerprint=$fingerprint;registrySha256=$RegistrySha256;retiredEnrollmentSha256=$RetiredEnrollmentSha256;originalVmId=$retired.vmId;originalVmName=$retired.vmName;restoreOperationId=$RestoreOperationId;installationId=$current.installationId;vmId=$current.vmId;vmName=$vmName;imageSha256=$current.imageSha256;currentSha256=[AglitManagedVBoxEnrollment]::Hash($currentBytes);provisioningSha256=[AglitManagedVBoxEnrollment]::Hash($provisioning);guestSid=$GuestSid;guestHardwareId=$current.vmId;enrollmentRevision=$EnrollmentRevision}
 $bytes=[Text.UTF8Encoding]::new($false,$true).GetBytes(($record|ConvertTo-Json -Depth 4 -Compress)+"`n")
 $enrollmentHash=$scope.Commit($bytes)
 $written=$scope.HoldBytes($scope.EnrollmentPath,2,32768);Need ([AglitManagedVBoxEnrollment]::Hash($written) -ceq $enrollmentHash)
 Assert-Original
 [pscustomobject]@{kind='aglit-managed-windows-vbox-adoption-fenced-v1';enrollmentSha256=$enrollmentHash;deviceId=$DeviceId;restoreOperationId=$RestoreOperationId;vmId=$current.vmId;observedConfigurationSha256=[AglitManagedVBoxEnrollment]::Hash($configuration);restorationVerified=$false;ready=$false;vmChanged=$false;profileChanged=$false}|ConvertTo-Json -Compress
}finally{
 if($null -ne $raw){[Array]::Clear($raw,0,$raw.Length)}
 if($null -ne $provisioning){[Array]::Clear($provisioning,0,$provisioning.Length)}
 if($null -ne $scope){$scope.Dispose()}
}
