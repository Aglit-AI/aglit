# Read-only verifier for the current native VBox custody captured by the signed Host.
# The caller holds these exact files through installation; it never enrolls or changes a VM.
function Initialize-CurrentCustomerNativePreservation {
 if(-not ('AglitCurrentCustomerFile' -as [type])){
  Add-Type -TypeDefinition @'
using System; using System.IO; using System.Text; using System.Diagnostics; using System.Threading.Tasks; using System.ComponentModel; using System.Runtime.InteropServices; using System.Collections.Generic; using System.Security.AccessControl; using System.Security.Cryptography; using System.Text.RegularExpressions; using Microsoft.Win32.SafeHandles;
public static class AglitCurrentCustomerFile {
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written; public uint Volume,SizeHigh,SizeLow,Links,IdHigh,IdLow; }
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [StructLayout(LayoutKind.Sequential)] struct Attributes {public uint Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreatePrivateFile(string file,uint access,uint share,ref Attributes security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint version,out IntPtr descriptor,out uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr pointer);
 // Same explicit owner/protected SID+SYSTEM DACL and CREATE_NEW primitive as
 // build custody. Default token ownership can otherwise be Administrators.
 public static FileStream CreatePrivate(string file,string sid) {
  if(System.Security.Principal.WindowsIdentity.GetCurrent().User.Value!=sid)throw new InvalidOperationException();
  IntPtr descriptor;uint size;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)",1,out descriptor,out size))throw new Win32Exception(Marshal.GetLastWin32Error());
  SafeFileHandle handle=null;try {
   var security=new Attributes{Length=(uint)Marshal.SizeOf(typeof(Attributes)),Descriptor=descriptor,Inherit=false};
   handle=CreatePrivateFile(file,0xc0020000,0,ref security,1,0x2200000,IntPtr.Zero);
   Info info;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info))throw new Win32Exception(Marshal.GetLastWin32Error());
   if(info.Links!=1||(info.Attributes&0x410)!=0||info.SizeHigh!=0||info.SizeLow!=0)throw new InvalidOperationException();
   var stream=new FileStream(handle,FileAccess.Write,4096,false);handle=null;return stream;
  } finally {if(handle!=null)handle.Dispose();LocalFree(descriptor);}
 }
 // Fixed read-only VBox query. Bound bytes while collecting, then admit only
 // the same successfully exited occurrence with both pipes fully at EOF.
 static async Task<byte[]> ReadBounded(Stream stream,int maximum){using(var bytes=new MemoryStream()){byte[] buffer=new byte[4096];while(true){int count=await stream.ReadAsync(buffer,0,buffer.Length).ConfigureAwait(false);if(count==0)return bytes.ToArray();if(bytes.Length+count>maximum)throw new InvalidOperationException("Native VM inspector output limit");bytes.Write(buffer,0,count);}}}
 public static string Inspect(string file,string vmId,string engine){
  if(file!=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Oracle\VirtualBox\VBoxManage.exe")||!System.Text.RegularExpressions.Regex.IsMatch(vmId,@"\A[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\z"))throw new InvalidOperationException("Fixed native VM inspector required");
  using(var process=new Process()){bool started=false;int pid=0;long birth=0;Task<byte[]> output=null,error=null;var deadline=Stopwatch.StartNew();
   process.StartInfo=new ProcessStartInfo(file,"showvminfo "+vmId+" --machinereadable"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
   process.StartInfo.EnvironmentVariables.Clear();
   process.StartInfo.EnvironmentVariables["SystemRoot"]=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
   process.StartInfo.EnvironmentVariables["WINDIR"]=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
   process.StartInfo.EnvironmentVariables["PATH"]=Path.GetDirectoryName(file)+";"+Environment.SystemDirectory;
   process.StartInfo.EnvironmentVariables["USERPROFILE"]=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
   process.StartInfo.EnvironmentVariables["APPDATA"]=Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
   process.StartInfo.EnvironmentVariables["LOCALAPPDATA"]=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
   process.StartInfo.EnvironmentVariables["VBOX_USER_HOME"]=engine;
   try{if(!process.Start())throw new InvalidOperationException("Native VM inspector unavailable");started=true;pid=process.Id;birth=process.StartTime.ToUniversalTime().Ticks;
    output=ReadBounded(process.StandardOutput.BaseStream,65536);error=ReadBounded(process.StandardError.BaseStream,4096);
    int remaining=Math.Max(0,10000-(int)deadline.ElapsedMilliseconds);if(remaining==0||!process.WaitForExit(remaining))throw new InvalidOperationException("Native VM inspection timed out");
    remaining=Math.Max(0,10000-(int)deadline.ElapsedMilliseconds);if(remaining==0||!Task.WaitAll(new Task[]{output,error},remaining)||process.Id!=pid||process.StartTime.ToUniversalTime().Ticks!=birth||!process.HasExited||process.ExitCode!=0||error.Result.Length!=0||output.Result.Length==0)throw new InvalidOperationException("Native VM inspector not successfully closed");
    return new UTF8Encoding(false,true).GetString(output.Result);
   }finally{if(started&&!process.HasExited){if(process.Id!=pid||process.StartTime.ToUniversalTime().Ticks!=birth)throw new InvalidOperationException("Native VM inspector occurrence changed");process.Kill();if(!process.WaitForExit(5000))throw new InvalidOperationException("Owned native VM inspector closure not observed");}if(output!=null&&error!=null){try{Task.WaitAll(new Task[]{output,error},1000);}catch{}}}
  }
 }
 public static string Id(SafeFileHandle handle) { Info info;if(!GetFileInformationByHandle(handle,out info))throw new Win32Exception(Marshal.GetLastWin32Error());if(info.Links!=1)throw new Exception("Single native file required");return (((ulong)info.IdHigh<<32)|info.IdLow).ToString(System.Globalization.CultureInfo.InvariantCulture); }
 // A stopped Host has no guest handoff. This lease preserves native objects
 // only and supplies no guestSha256, authentication or readiness claim.
 public sealed class VBoxPreservation:IDisposable {
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr d,uint c,uint f,IntPtr t);
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint n,uint f);
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityInfo(SafeFileHandle h,uint t,uint f,out IntPtr o,out IntPtr g,out IntPtr d,out IntPtr s,out IntPtr p);
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("advapi32.dll")]static extern uint GetSecurityDescriptorLength(IntPtr p);
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool SetFilePointerEx(SafeFileHandle h,long d,out long p,uint m);
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool ReadFile(SafeFileHandle h,byte[] b,uint n,out uint r,IntPtr o);
  sealed class Held{public SafeFileHandle Handle;public string Path,SecurityHash,Digest;public Info Identity;public int Kind;public bool Directory,Mutable,Exclusive;}
  readonly string sid;readonly List<Held> held=new List<Held>();
  static void Need(bool ok){if(!ok)throw new IOException("Original native VBox installation custody unavailable");}
  public static string Hash(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
  static Info Meta(SafeFileHandle h){Info i=default(Info);Need(!h.IsInvalid&&GetFileInformationByHandle(h,out i)&&(i.Attributes&0x400)==0&&((i.Attributes&0x10)!=0||i.Links==1));return i;}
  static string Name(SafeFileHandle h){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,b,32768,0);Need(n>4&&n<32768&&b.ToString().StartsWith(@"\\?\",StringComparison.Ordinal));return b.ToString().Substring(4);}
  static SafeFileHandle Open(string p,bool directory,bool mutable=false,uint sharing=0xffffffff){Need(!String.IsNullOrEmpty(p)&&Regex.IsMatch(p,@"^[A-Za-z]:\\")&&p.IndexOf(':',2)<0&&String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase));var h=CreateFile(p,directory||mutable?0x20080u:0x20081u,sharing==0xffffffff?(mutable||directory?3u:1u):sharing,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{Info i=Meta(h);Need(((i.Attributes&0x10)!=0)==directory&&String.Equals(Name(h),p,StringComparison.OrdinalIgnoreCase));return h;}catch{h.Dispose();throw;}}
  static byte[] Security(SafeFileHandle h){IntPtr o,g,d,s,p;Need(GetSecurityInfo(h,1,7,out o,out g,out d,out s,out p)==0&&p!=IntPtr.Zero);try{uint n=GetSecurityDescriptorLength(p);Need(n>=20&&n<=65536);var b=new byte[n];Marshal.Copy(p,b,0,(int)n);return b;}finally{LocalFree(p);}}
  void Access(SafeFileHandle h,string p,int kind){var sd=new RawSecurityDescriptor(Security(h),0);Need(sd.Owner!=null&&sd.DiscretionaryAcl!=null);string owner=sd.Owner.Value;const string admin="S-1-5-32-544",system="S-1-5-18",trusted="S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
   Need(kind==1?owner==sid:kind==2?owner==admin||owner==system:owner==sid||owner==admin||owner==system||owner==trusted);if(kind==2||kind==1&&(Meta(h).Attributes&0x10)!=0)Need((sd.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0);
   uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;bool programData=kind==0&&String.Equals(p,Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),StringComparison.OrdinalIgnoreCase)&&owner==system&&(sd.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0,own=false,sys=false;int publicWrites=0,standardWrites=0;
   foreach(GenericAce raw in sd.DiscretionaryAcl){var a=raw as CommonAce;Need(a!=null&&(a.AceQualifier==AceQualifier.AccessAllowed||kind==0&&a.AceQualifier==AceQualifier.AccessDenied));if(a.AceQualifier!=AceQualifier.AccessAllowed)continue;string who=a.SecurityIdentifier.Value;bool inherit=(a.AceFlags&AceFlags.InheritOnly)!=0;
    if(kind==1){Need((who==sid||who==system)&&a.AccessMask==(int)FileSystemRights.FullControl&&!a.IsCallback&&a.OpaqueLength==0);if(!inherit){own|=who==sid;sys|=who==system;}}
    else if(kind==2)Need(!a.IsCallback&&a.OpaqueLength==0&&(who==admin||who==system||who==sid&&((uint)a.AccessMask&writes)==0));
    else if(!inherit&&((uint)a.AccessMask&writes)!=0&&(who!=sid||programData)&&who!=admin&&who!=system&&who!=trusted){publicWrites++;if(programData&&who=="S-1-5-32-545"&&a.AccessMask==(int)FileSystemRights.Write&&a.AceFlags==AceFlags.ContainerInherit&&!a.IsCallback&&a.OpaqueLength==0)Need(++standardWrites==1);else Need((who=="S-1-5-11"||who=="S-1-5-32-545")&&a.AccessMask==(int)FileSystemRights.AppendData&&!a.IsCallback&&a.OpaqueLength==0);}
   }if(kind==1)Need(own&&sys);if(standardWrites!=0)Need(publicWrites==1);
  }
  static bool Identity(Info a,Info b){return a.Volume==b.Volume&&a.IdHigh==b.IdHigh&&a.IdLow==b.IdLow&&a.Attributes==b.Attributes&&a.Links==b.Links;}
  static bool Same(Info a,Info b){return Identity(a,b)&&a.SizeHigh==b.SizeHigh&&a.SizeLow==b.SizeLow&&a.Created.dwHighDateTime==b.Created.dwHighDateTime&&a.Created.dwLowDateTime==b.Created.dwLowDateTime&&a.Written.dwHighDateTime==b.Written.dwHighDateTime&&a.Written.dwLowDateTime==b.Written.dwLowDateTime;}
  static byte[] Bytes(SafeFileHandle h,int maximum){Info i=Meta(h);long length=((long)i.SizeHigh<<32)|i.SizeLow;Need(length>0&&length<=maximum);long p;Need(SetFilePointerEx(h,0,out p,0)&&p==0);var b=new byte[(int)length];int at=0;while(at<b.Length){var part=new byte[Math.Min(65536,b.Length-at)];uint n;Need(ReadFile(h,part,(uint)part.Length,out n,IntPtr.Zero)&&n>0);Buffer.BlockCopy(part,0,b,at,(int)n);Array.Clear(part,0,part.Length);at+=(int)n;}Need(Same(i,Meta(h)));return b;}
  Held Keep(string p,bool directory,int kind,bool mutable=false){var h=Open(p,directory,mutable);try{Access(h,p,kind);var v=new Held{Handle=h,Path=p,Identity=Meta(h),SecurityHash=Hash(Security(h)),Kind=kind,Directory=directory,Mutable=mutable};held.Add(v);return v;}catch{h.Dispose();throw;}}
  void Chain(string p){for(string at=Path.GetDirectoryName(p);!String.IsNullOrEmpty(at);){Keep(at,true,0);string next=Path.GetDirectoryName(at);if(next==at)break;at=next;}}
  public VBoxPreservation(string runtimeSid){sid=runtimeSid;Need(System.Security.Principal.WindowsIdentity.GetCurrent().User.Value==sid&&Regex.IsMatch(sid,@"^S-1-5-21-(\d+-){3}\d+$"));}
  public byte[] Pin(string p,int kind,int maximum){Chain(p);var v=Keep(p,false,kind);var b=Bytes(v.Handle,maximum);v.Digest=Hash(b);return b;}
  public void Directory(string p,int kind){Chain(p);Keep(p,true,kind);}
  public string Media(string p){Chain(p);return Id(Keep(p,false,1,true).Handle);}
  public void Oracle(string p){Chain(p);Keep(p,false,0);}
  public void Lock(string p){Chain(p);var h=Open(p,false,false,0);try{Access(h,p,2);byte[] b=Bytes(h,1);Need(b[0]==1);held.Add(new Held{Handle=h,Path=p,Identity=Meta(h),SecurityHash=Hash(Security(h)),Digest=Hash(b),Kind=2,Exclusive=true});}catch{h.Dispose();throw;}}
  public void Current(){foreach(var v in held){Info now=Meta(v.Handle);Need((v.Mutable||v.Directory?Identity(v.Identity,now):Same(v.Identity,now))&&Hash(Security(v.Handle))==v.SecurityHash&&String.Equals(Name(v.Handle),v.Path,StringComparison.OrdinalIgnoreCase));Access(v.Handle,v.Path,v.Kind);if(v.Digest!=null){byte[] b=Bytes(v.Handle,(int)(((long)v.Identity.SizeHigh<<32)|v.Identity.SizeLow));try{Need(Hash(b)==v.Digest);}finally{Array.Clear(b,0,b.Length);}}if(!v.Exclusive)using(var named=Open(v.Path,v.Directory,v.Mutable)){Need(Identity(v.Identity,Meta(named)));}}}
 public static void UniqueKeys(string raw){var stack=new Stack<HashSet<string>>();for(int i=0;i<raw.Length;i++){if(raw[i]=='{')stack.Push(new HashSet<string>(StringComparer.OrdinalIgnoreCase));else if(raw[i]=='}'){Need(stack.Count>0);stack.Pop();}else if(raw[i]=='"'){int start=++i;bool escaped=false;for(;i<raw.Length;i++){if(raw[i]=='\\'){escaped=true;i++;continue;}if(raw[i]=='"')break;}Need(i<raw.Length);int end=i+1;while(end<raw.Length&&Char.IsWhiteSpace(raw[end]))end++;if(end<raw.Length&&raw[end]==':')Need(stack.Count>0&&!escaped&&stack.Peek().Add(raw.Substring(start,i-start)));}}Need(stack.Count==0);}
 static byte[] Der(byte[] b,ref int at,int tag){Need(at<b.Length&&b[at++]==tag&&at<b.Length);int n=b[at++];if(n>=128){int c=n&127;Need(c>0&&c<=3&&at+c<=b.Length&&b[at]!=0);n=0;for(int i=0;i<c;i++)n=(n<<8)|b[at++];Need(n>=128);}Need(n>=0&&at+n<=b.Length);var v=new byte[n];Buffer.BlockCopy(b,at,v,0,n);at+=n;return v;}
 static byte[] Integer(byte[] b,ref int at){var v=Der(b,ref at,2);Need(v.Length>0&&(v[0]&128)==0&&!(v.Length>1&&v[0]==0&&(v[1]&128)==0));if(v.Length>1&&v[0]==0){var s=new byte[v.Length-1];Buffer.BlockCopy(v,1,s,0,s.Length);return s;}return v;}
 public static string RsaFingerprint(string pem){Need(pem!=null&&pem.Length>=256&&pem.Length<=8192&&Regex.IsMatch(pem,@"\A-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?\z"));string base64=Regex.Replace(pem.Replace("-----BEGIN PUBLIC KEY-----","").Replace("-----END PUBLIC KEY-----",""),@"\s","");var der=Convert.FromBase64String(base64);Need(Convert.ToBase64String(der)==base64);int a=0;var spki=Der(der,ref a,48);Need(a==der.Length);a=0;var algorithm=Der(spki,ref a,48);Need(Convert.ToBase64String(algorithm)=="BgkqhkiG9w0BAQEFAA==");var bits=Der(spki,ref a,3);Need(a==spki.Length&&bits.Length>1&&bits[0]==0);a=1;var key=Der(bits,ref a,48);Need(a==bits.Length);a=0;var modulus=Integer(key,ref a);var exponent=Integer(key,ref a);Need(a==key.Length&&modulus.Length>=256&&modulus.Length<=2048&&exponent.Length>0&&exponent.Length<=4);int leading=0;byte top=modulus[0];while(top>0){leading++;top>>=1;}Need((modulus.Length-1)*8+leading>=2048);uint e=0;foreach(byte x in exponent)e=(e<<8)|x;Need(e>=3&&(e&1)==1);using(var rsa=new RSACryptoServiceProvider()){rsa.PersistKeyInCsp=false;rsa.ImportParameters(new RSAParameters{Modulus=modulus,Exponent=exponent});Need(rsa.KeySize>=2048);}return Hash(der);}

  public void Dispose(){foreach(var v in held)v.Handle.Dispose();held.Clear();}
 }
}
'@
 }
}

function Assert-CurrentCustomerPreservation($proof) {
 if(!$proof -or (@($proof.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'configurationSha256,diskFileId,guestSha256,kind,owner,ownerSha256,powerState,resourceJournalSha256' -or $proof.kind -cne 'aglit-current-customer-update-preservation-v1'){throw 'Actual current customer preservation required'}
 foreach($digest in @($proof.configurationSha256,$proof.guestSha256,$proof.ownerSha256)){if($digest -isnot [string] -or $digest -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact native preservation digests required'}}
 if($proof.resourceJournalSha256 -ne $null -and ($proof.resourceJournalSha256 -isnot [string] -or $proof.resourceJournalSha256 -cnotmatch '^[a-f0-9]{64}$')){throw 'Original resource journal digest required'}
 $owner=$proof.owner;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $uuid='^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
 if(!$owner -or (@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'hostBinding,imageSha256,installationId,kind,phase,sid,vmId' -or $owner.kind -cne 'customer-windows-guest-v1' -or $owner.sid -cne $sid -or $owner.phase -cne 'setup' -or $owner.vmId -cnotmatch $uuid -or $owner.installationId -cnotmatch $uuid -or $owner.imageSha256 -cnotmatch '^[a-f0-9]{64}$' -or $proof.diskFileId -isnot [string] -or $proof.diskFileId -cnotmatch '^[0-9]{1,20}$' -or $proof.powerState -notin @('running','poweroff','saved','paused')){throw 'Closed original native customer custody required'}
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct).UUID
 if(!$hardware -or $hardware -eq '00000000-0000-0000-0000-000000000000'){throw 'Actual physical hardware required'}
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($owner.hostBinding -cne $binding){throw 'Original native physical host required'}
 $profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host'
 $root=Join-Path $profile 'customer-windows-guests-v1';$machine=Join-Path $root ('machines\aglit-'+$owner.vmId)
 $current=Join-Path $root 'current.json';$journal=Join-Path $root 'resources.json';$config=Join-Path $machine ('aglit-'+$owner.vmId+'.vbox');$disk=Join-Path $machine 'system.vdi'
 foreach($entry in @($profile,$root,(Join-Path $root 'engine'),(Join-Path $root 'machines'),$machine,$current,$config,$disk)){
  for($at=$entry;$at;$at=Split-Path -Parent $at){$item=Get-Item -LiteralPath $at -Force;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical current native custody required'}}
  $acl=Get-Acl -LiteralPath $entry
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original native SID custody required'}
  foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -ne 'Allow' -or $ace.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native custody required'}}
 }
 if((Get-Item -LiteralPath $current).Length -gt 4096 -or (Get-FileHash -LiteralPath $current -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.ownerSha256 -or (Get-Item -LiteralPath $config).Length -gt 2097152 -or (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.configurationSha256){throw 'Original native owner/configuration changed'}
 if($proof.resourceJournalSha256 -eq $null){if(Test-Path -LiteralPath $journal){throw 'Resource transaction appeared during update'}}
 else{
  $item=Get-Item -LiteralPath $journal -Force
  if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 8192 -or (Get-FileHash -LiteralPath $journal -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.resourceJournalSha256 -or (Get-Content -LiteralPath $journal -Raw|ConvertFrom-Json).state -cne 'settled'){throw 'Original resource transaction remains unresolved or changed'}
 }
 Initialize-CurrentCustomerNativePreservation
 $files=@($current,$config,$disk);if($proof.resourceJournalSha256){$files+=@($journal)}
 foreach($entry in $files){
  $sharing=if($entry -ceq $disk){[IO.FileShare]::ReadWrite}else{[IO.FileShare]::Read}
  $held=[IO.File]::Open($entry,[IO.FileMode]::Open,[IO.FileAccess]::Read,$sharing)
  try{$id=[AglitCurrentCustomerFile]::Id($held.SafeFileHandle);if($entry -ceq $disk -and $id -cne $proof.diskFileId){throw 'Original native disk occurrence changed'}}catch{$held.Dispose();throw}
  $currentHolds.Add($held)
 }
 $vbox=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe'
 $signature=Get-AuthenticodeSignature -LiteralPath $vbox
 if(((Get-Item -LiteralPath $vbox -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or $signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)'){throw 'Existing signed native VM inspector required'}
 $raw=[AglitCurrentCustomerFile]::Inspect($vbox,$owner.vmId,(Join-Path $root 'engine'))
 $fields=@{}
 foreach($line in ($raw -split '\r?\n')){if($line -cmatch '^(UUID|CfgFile|VMState)=(".*")$'){if($fields.ContainsKey($Matches[1])){throw 'Duplicate native VM scope'};$fields[$Matches[1]]=$Matches[2]|ConvertFrom-Json}}
 if($fields.UUID -cne $owner.vmId -or $fields.CfgFile -ine $config -or $fields.VMState -cne $proof.powerState){throw 'Original native VM/configuration/power changed'}
 if((Get-FileHash -LiteralPath $current -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.ownerSha256 -or (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.configurationSha256){throw 'Current native custody changed during inspection'}
}

function Read-ManagedVBoxInstallPreservation {
 Initialize-CurrentCustomerNativePreservation
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $scope=[AglitCurrentCustomerFile+VBoxPreservation]::new($sid);$currentHolds.Add($scope)
 function NeedVBox([bool]$ok){if(!$ok){throw 'Original managed VBox native preservation required'}}
 function ClosedVBox($value,[string]$keys){NeedVBox ($null -ne $value -and $value -isnot [array] -and (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -ceq $keys)}
 function JsonVBox([byte[]]$bytes){$text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes);[AglitCurrentCustomerFile+VBoxPreservation]::UniqueKeys($text);return ,($text|ConvertFrom-Json)}
 $managed=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed'
 $scope.Directory((Split-Path -Parent $managed),2);$scope.Directory($managed,2)
 $enrollmentBytes=$scope.Pin((Join-Path $managed 'host-vm-enrollment.json'),2,32768);$binding=JsonVBox $enrollmentBytes
 # Exact closed schema: packages/host-app/schema/managed-windows-vbox-enrollment.schema.json.
 ClosedVBox $binding 'currentSha256,deviceId,devicePublicKey,enrollmentRevision,guestHardwareId,guestSid,hostBinding,imageSha256,installationId,kind,originalHostDns,originalVmId,originalVmName,provisioningSha256,publicKeyFingerprint,registrySha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,vmId,vmName'
 foreach($property in $binding.PSObject.Properties){NeedVBox ($property.Value -is [string])}
 $uuid='^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$';$sha='^[a-f0-9]{64}$'
 NeedVBox ($binding.kind -ceq 'aglit-managed-windows-vbox-enrollment-v1' -and $binding.runtimeSid -ceq $sid -and $binding.hostBinding -cmatch '^customer-windows:[a-f0-9]{64}$' -and $binding.deviceId -cmatch '^[a-f0-9]{16}$' -and $binding.originalHostDns.Length -le 253 -and $binding.originalHostDns -cmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$' -and $binding.originalVmName -cmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$')
 foreach($value in @($binding.guestSid,$binding.runtimeSid)){NeedVBox ($value.Length -le 128 -and $value -cmatch '^S-1-5-21-(\d+-){3}\d+$')}
 foreach($value in @($binding.originalVmId,$binding.restoreOperationId,$binding.installationId,$binding.vmId,$binding.guestHardwareId,$binding.enrollmentRevision)){NeedVBox ($value -cmatch $uuid)}
 foreach($value in @($binding.currentSha256,$binding.imageSha256,$binding.provisioningSha256,$binding.publicKeyFingerprint,$binding.registrySha256,$binding.retiredEnrollmentSha256)){NeedVBox ($value -cmatch $sha)}
 NeedVBox ($binding.vmName -ceq ('aglit-'+$binding.vmId) -and $binding.guestHardwareId -ceq $binding.vmId -and $binding.originalVmId -cne $binding.vmId -and [AglitCurrentCustomerFile+VBoxPreservation]::RsaFingerprint($binding.devicePublicKey) -ceq $binding.publicKeyFingerprint)
 $archiveBytes=$scope.Pin((Join-Path $managed ('host-vm-enrollment.retired-'+$binding.retiredEnrollmentSha256+'.json')),2,32768)
 NeedVBox ([AglitCurrentCustomerFile+VBoxPreservation]::Hash($archiveBytes) -ceq $binding.retiredEnrollmentSha256);$archive=JsonVBox $archiveBytes
 $archiveKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName'
 if($null -ne $archive.PSObject.Properties['transport']){
  $archiveKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,transport,vmId,vmName';$transport=$archive.transport
  if($transport.kind -ceq 'existing-pinned-ssh-v1'){$transportKeys='devicePublicKey,guestAddress,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind,sshHostKeyAlias,sshIdentityFile,sshIdentitySha256,sshKnownHostsFile,sshKnownHostsSha256,sshUser'}
  elseif($transport.kind -ceq 'existing-powershell-direct-v1'){$transportKeys='credentialFile,credentialSha256,devicePublicKey,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind'}else{throw 'Unknown retired native transport'}
  ClosedVBox $transport $transportKeys;foreach($property in $transport.PSObject.Properties){NeedVBox ($property.Value -is [string] -and $property.Value.Length -gt 0 -and $property.Value.Length -le 8192)}
 }
 ClosedVBox $archive $archiveKeys
 foreach($field in @('deviceId','hostBinding','kind','originalHostDns','publicKeyFingerprint','registrySha256','runtimeSid','vmId','vmName')){NeedVBox ($archive.$field -is [string])}
 NeedVBox ($archive.kind -ceq 'aglit-managed-windows-hyperv-enrollment-v1' -and $archive.vmId -ceq $binding.originalVmId -and $archive.vmName -ceq $binding.originalVmName -and $archive.registrySha256 -is [string] -and $archive.registrySha256 -cmatch $sha)
 foreach($field in @('hostBinding','originalHostDns','runtimeSid','deviceId','publicKeyFingerprint')){NeedVBox ($archive.$field -ceq $binding.$field)}
 $profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host';$root=Join-Path $profile 'customer-windows-guests-v1';$engine=Join-Path $root 'engine';$machine=Join-Path (Join-Path $root 'machines') $binding.vmName
 foreach($directory in @($profile,$root,$engine,(Join-Path $root 'machines'),$machine)){$scope.Directory($directory,1)}
 $currentBytes=$scope.Pin((Join-Path $root 'current.json'),1,4096);$owner=JsonVBox $currentBytes
 NeedVBox ([AglitCurrentCustomerFile+VBoxPreservation]::Hash($currentBytes) -ceq $binding.currentSha256)
 ClosedVBox $owner 'hostBinding,imageSha256,installationId,kind,phase,sid,vmId'
 foreach($property in $owner.PSObject.Properties){NeedVBox ($property.Value -is [string])}
 $v4='^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
 NeedVBox ($owner.kind -ceq 'customer-windows-guest-v1' -and $owner.phase -ceq 'setup' -and $owner.sid -ceq $sid -and $owner.installationId -cmatch $v4 -and $owner.vmId -cmatch $v4)
 foreach($field in @('hostBinding','installationId','vmId','imageSha256')){NeedVBox ($owner.$field -ceq $binding.$field)}
 # Administrative pins must still match. A changed sealed owner requires its
 # own native rebind transition; installation cannot bless changed ciphertext.
 $sealed=$scope.Pin((Join-Path $root 'guest-provisioning.dpapi'),1,16384)
 NeedVBox ([AglitCurrentCustomerFile+VBoxPreservation]::Hash($sealed) -ceq $binding.provisioningSha256)
 $null=$scope.Pin((Join-Path $engine 'VirtualBox.xml'),1,2097152)
 $config=Join-Path $machine ($binding.vmName+'.vbox');$configBytes=$scope.Pin($config,1,2097152)
 $diskId=$scope.Media((Join-Path $machine 'system.vdi'));$null=$scope.Media((Join-Path $root 'installation.iso'))
 $auxiliary=@();$auxiliaryFile=Join-Path $machine 'native-auxiliary-media.json'
 if(Test-Path -LiteralPath $auxiliaryFile){$aux=JsonVBox ($scope.Pin($auxiliaryFile,1,4096));ClosedVBox $aux 'files,vmId';NeedVBox ($aux.vmId -ceq $binding.vmId -and $aux.files -is [array] -and $aux.files.Count -le 4);foreach($leaf in $aux.files){NeedVBox ($leaf -is [string] -and $leaf -cmatch '^(guest-additions\.iso|Unattended-[a-f0-9-]{36}-[A-Za-z0-9._-]+\.(viso|iso|img))$');$file=Join-Path $machine $leaf;$null=$scope.Media($file);$auxiliary+=$file}}
 $settings=[Xml.XmlReaderSettings]::new();$settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit;$settings.XmlResolver=$null
 $memory=[IO.MemoryStream]::new($configBytes,$false);$reader=[Xml.XmlReader]::Create($memory,$settings)
 try{$doc=[Xml.XmlDocument]::new();$doc.XmlResolver=$null;$doc.Load($reader)}finally{$reader.Dispose();$memory.Dispose()}
 $machines=@($doc.SelectNodes('//*[local-name()="Machine"]'));NeedVBox ($machines.Count -eq 1);$native=$machines[0]
 NeedVBox ($native.uuid.Trim('{}') -ceq $binding.vmId -and $native.name -ceq $binding.vmName -and $native.executionEngine -ceq 'NativeApi' -and $native.SelectNodes('.//*[local-name()="SharedFolder" or local-name()="HostDrive" or local-name()="DeviceFilter" or local-name()="Forwarding"]').Count -eq 0)
 foreach($node in $native.SelectNodes('.//*[local-name()="Clipboard" or local-name()="DragAndDrop"]')){NeedVBox (!$node.GetAttribute('mode') -or $node.GetAttribute('mode') -ceq 'Disabled')}
 foreach($node in $native.SelectNodes('.//*[local-name()="RemoteDisplay"]')){NeedVBox ($node.GetAttribute('enabled') -cne 'true')}
 $adapters=@($native.SelectNodes('.//*[local-name()="Network"]/*[local-name()="Adapter"]')|Where-Object {$_.GetAttribute('enabled') -ceq 'true'});NeedVBox ($adapters.Count -eq 1 -and $adapters[0].GetAttribute('slot') -ceq '0' -and $null -ne $adapters[0].SelectSingleNode('./*[local-name()="NAT"]'))
 $media=@($native.SelectNodes('.//*[local-name()="MediaRegistry"]//*[local-name()="HardDisk" or local-name()="Image"]'));NeedVBox ($media.Count -ge 2 -and $media.Count -le 6);$diskSeen=$false;$imageSeen=$false
 foreach($node in $media){$file=[IO.Path]::GetFullPath([IO.Path]::Combine($machine,$node.GetAttribute('location')));if($file -ieq (Join-Path $machine 'system.vdi') -and $node.GetAttribute('format') -ceq 'VDI'){$diskSeen=$true}elseif($file -ieq (Join-Path $root 'installation.iso')){$imageSeen=$true}else{NeedVBox ($auxiliary -icontains $file)}}
 NeedVBox ($diskSeen -and $imageSeen)
 $journalHash=$null;$journal=Join-Path $root 'resources.json'
 if(Test-Path -LiteralPath $journal){
  $journalBytes=$scope.Pin($journal,1,8192);$resource=JsonVBox $journalBytes;ClosedVBox $resource 'actualValues,beforeSha256,configurationSha256,hostBinding,identitySha256,originalEnrollmentSha256,previousSha256,requested,revision,sid,state,vmId'
  foreach($field in @('state','sid','vmId','hostBinding')){NeedVBox ($resource.$field -is [string])}
  NeedVBox ($resource.state -ceq 'settled' -and $resource.sid -ceq $sid -and $resource.vmId -ceq $binding.vmId -and $resource.hostBinding -ceq $binding.hostBinding -and ($resource.revision -is [int] -or $resource.revision -is [long]) -and $resource.revision -gt 0)
  foreach($value in @($resource.beforeSha256,$resource.configurationSha256,$resource.identitySha256,$resource.originalEnrollmentSha256)){NeedVBox ($value -is [string] -and $value -cmatch $sha)};NeedVBox ($null -eq $resource.previousSha256 -or $resource.previousSha256 -is [string] -and $resource.previousSha256 -cmatch $sha)
  NeedVBox ($resource.originalEnrollmentSha256 -ceq [AglitCurrentCustomerFile+VBoxPreservation]::Hash([Text.Encoding]::UTF8.GetBytes(($owner|ConvertTo-Json -Compress))))
  foreach($values in @($resource.requested,$resource.actualValues)){ClosedVBox $values 'cpuCount,display,memoryMiB';NeedVBox ($values.cpuCount -is [int] -and $values.cpuCount -ge 1 -and $values.cpuCount -le 64 -and $values.memoryMiB -is [int] -and $values.memoryMiB -ge 2048 -and $values.memoryMiB -le 131072);if($null -ne $values.display){ClosedVBox $values.display 'height,width';NeedVBox ($values.display.width -is [int] -and $values.display.width -ge 640 -and $values.display.width -le 7680 -and $values.display.height -is [int] -and $values.display.height -ge 480 -and $values.display.height -le 4320)}}
  $journalHash=[AglitCurrentCustomerFile+VBoxPreservation]::Hash($journalBytes)
 }
 $oracle=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe';$scope.Oracle($oracle)
 $signature=Get-AuthenticodeSignature -LiteralPath $oracle
 NeedVBox ($signature.Status -eq 'Valid' -and $signature.SignerCertificate -and $signature.SignerCertificate.Subject -match '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)')
 $native=Read-ManagedVBoxInstallNative $scope $binding $root $config $oracle
 $maintenance=Join-Path (Split-Path -Parent $managed) 'customer-qualification-maintenance';$scope.Directory($maintenance,2);$scope.Lock((Join-Path $maintenance 'maintenance.lock'))
 $proof=[pscustomobject][ordered]@{kind='aglit-managed-windows-vbox-install-preservation-v1';owner=$owner;enrollmentSha256=[AglitCurrentCustomerFile+VBoxPreservation]::Hash($enrollmentBytes);retiredEnrollmentSha256=$binding.retiredEnrollmentSha256;ownerSha256=[AglitCurrentCustomerFile+VBoxPreservation]::Hash($currentBytes);provisioningSha256=[AglitCurrentCustomerFile+VBoxPreservation]::Hash($sealed);configurationSha256=[AglitCurrentCustomerFile+VBoxPreservation]::Hash($configBytes);resourceJournalSha256=$journalHash;diskFileId=$diskId;powerState=$native.VMState}
 [Array]::Clear($sealed,0,$sealed.Length)
 $script:managedVBoxState=@{scope=$scope;binding=$binding;root=$root;config=$config;oracle=$oracle;proof=$proof;maintenance=$maintenance}
 Assert-ManagedVBoxInstallPreservation $proof
 return $proof
}

function Read-ManagedVBoxInstallNative($scope,$binding,[string]$root,[string]$config,[string]$oracle) {
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5 -ErrorAction Stop).UUID
 if($hardware -notmatch '^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$' -or $hardware -eq '00000000-0000-0000-0000-000000000000' -or $binding.hostBinding -cne ('customer-windows:'+([AglitCurrentCustomerFile+VBoxPreservation]::Hash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant()))))){throw 'Original physical VBox host required'}
 $local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($binding.originalHostDns)|ForEach-Object {$_.IPAddressToString})
 if(!@($assigned|Where-Object {$local -contains $_}).Count){throw 'Original registered VBox host address required'}
 if(@(Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter ("Name='"+$binding.originalVmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop).Count){throw 'Original retired Hyper-V object reappeared'}
 $raw=[AglitCurrentCustomerFile]::Inspect($oracle,$binding.vmId,(Join-Path $root 'engine'));$fields=@{}
 foreach($line in ($raw -split '\r?\n')){if($line -cmatch '^(name|UUID|CfgFile|VMState)=(".*")$'){if($fields.ContainsKey($Matches[1])){throw 'Duplicate native VBox scope'};$fields[$Matches[1]]=$Matches[2]|ConvertFrom-Json}}
 if($fields.Count -ne 4 -or $fields.name -cne $binding.vmName -or $fields.UUID -cne $binding.vmId -or $fields.CfgFile -ine $config -or $fields.VMState -cnotin @('running','poweroff','saved','paused')){throw 'Exact stable native VBox custody required'}
 $scope.Current();return $fields
}

function Assert-ManagedVBoxInstallPreservation($proof) {
 $state=$script:managedVBoxState
 if(!$state -or ![object]::ReferenceEquals($state.proof,$proof) -or $proof.kind -cne 'aglit-managed-windows-vbox-install-preservation-v1'){throw 'Actual in-process native VBox preservation required'}
 if(Test-Path -LiteralPath (Join-Path $state.maintenance 'active.json') -ErrorAction Stop){throw 'Original qualification remains active'}
 $native=Read-ManagedVBoxInstallNative $state.scope $state.binding $state.root $state.config $state.oracle
 if($native.VMState -cne $proof.powerState){throw 'Original native VBox power state changed'}
 if($null -eq $proof.resourceJournalSha256 -and (Test-Path -LiteralPath (Join-Path $state.root 'resources.json'))){throw 'A native resource transaction appeared'}
}

# Stamp only a completed verified installation; failure retains the previous receipt.
function Write-CurrentCustomerPackageProvenance($installation,[string]$executable,[string]$entry,[string]$manifest,[switch]$ManagedVBox) {
 $profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host'
 $destination=Join-Path $profile 'package-installation-receipt.json'
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 function PrivateProvenance($file) {
  $item=Get-Item -LiteralPath $file -Force
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (!$item.PSIsContainer -and $item.Length -gt 16384)){throw 'Original private package provenance required'}
  if(!$item.PSIsContainer){$held=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite);try{$null=[AglitCurrentCustomerFile]::Id($held.SafeFileHandle)}finally{$held.Dispose()}}
  $acl=Get-Acl -LiteralPath $file
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original native provenance owner required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native provenance required'}}
 }
 PrivateProvenance $profile
 if(Test-Path -LiteralPath $destination){PrivateProvenance $destination}
 $record=[ordered]@{kind='aglit-customer-host-package-provenance-v1';installation=$installation;entrySha256=(Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash.ToLowerInvariant();executableSha256=(Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash.ToLowerInvariant();manifestSha256=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant();completedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($record|ConvertTo-Json -Depth 6 -Compress)+[Environment]::NewLine)
 $temporary=Join-Path $profile ('package-installation-receipt-'+[Guid]::NewGuid().ToString()+'.tmp')
 try{
  $stream=[AglitCurrentCustomerFile]::CreatePrivate($temporary,$sid)
  try{$null=[AglitCurrentCustomerFile]::Id($stream.SafeFileHandle);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
  PrivateProvenance $temporary
  if($ManagedVBox){Assert-ManagedVBoxInstallPreservation $managedVBoxProof}else{Assert-CurrentCustomerPreservation $currentProof}
  if(Test-Path -LiteralPath $destination){PrivateProvenance $destination;[IO.File]::Replace($temporary,$destination,$null)}else{[IO.File]::Move($temporary,$destination)}
 }finally{if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary -Force};[Array]::Clear($bytes,0,$bytes.Length)}
}
