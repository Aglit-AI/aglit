# Original-host administrative staging only. No VM, application, enrollment,
# qualification checkpoint, license consent or readiness is created.
# After canonical retirement, run as the same runtime user elevated to x64 PS:
#   .\stage-managed-windows-employee-prepare.ps1 -PlanPath <closed-plan.json> `
#     -PlanSha256 <exact-sha256> -RegistryPath <reviewed-registry.json> `
#     -WindowsIsoPath <verified-Microsoft.iso>
# Partial CREATE_NEW output is retained and blocks a replay. Inspect it; never
# delete/recreate it to manufacture completion. A real human's Windows license
# acknowledgment is a separate prerequisite before the installed Host prepares.
# Optionally copy its existing exact bytes with the paired acknowledgment path
# and SHA256 arguments; this never manufactures or changes human consent.
[CmdletBinding(PositionalBinding=$false)]
param(
 [Parameter(Mandatory=$true)][string]$PlanPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$PlanSha256,
 [Parameter(Mandatory=$true)][string]$RegistryPath,
 [Parameter(Mandatory=$true)][string]$WindowsIsoPath,
 [string]$WindowsLicenseAcknowledgmentPath,
 [ValidatePattern('^[a-f0-9]{64}$')][string]$WindowsLicenseAcknowledgmentSha256
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
if(@($MyInvocation.UnboundArguments).Count){throw 'Unknown Windows preparation staging input'}
$hasLicenseAcknowledgment=$PSBoundParameters.ContainsKey('WindowsLicenseAcknowledgmentPath')
if($hasLicenseAcknowledgment -ne $PSBoundParameters.ContainsKey('WindowsLicenseAcknowledgmentSha256') -or ($hasLicenseAcknowledgment -and ([string]::IsNullOrWhiteSpace($WindowsLicenseAcknowledgmentPath) -or $WindowsLicenseAcknowledgmentSha256 -cnotmatch '^[a-f0-9]{64}$'))){throw 'Paired existing Windows license acknowledgment path and SHA256 required'}
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if(![Environment]::Is64BitProcess -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Same-user elevated Windows x64 staging required'}
$sid=$identity.User.Value
if($sid -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$'){throw 'Existing native runtime account required'}

# Reuse only the reviewed native custody type, never execute the qualification
# helper or create its request/checkpoint/receipt lifecycle.
$helper=Join-Path $PSScriptRoot 'customer-qualification-maintenance-windows.ps1'
$text=[IO.File]::ReadAllText($helper).Replace("`r`n","`n")
$digest=[Security.Cryptography.SHA256]::Create()
try{$helperSha=([BitConverter]::ToString($digest.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($text)))).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()}
if($helperSha -cne '2c6ef08f3808034c3ae3e46395d4a44c3d16b8a1b47bd1e9440c4174c6693de7'){throw 'Reviewed native custody source required'}
$match=[regex]::Match($text,"(?s)Add-Type -TypeDefinition @'\n(.*?)\n'@")
if(!$match.Success){throw 'Reviewed native custody type unavailable'}
$native=$match.Groups[1].Value.Replace('public static class AglitQualificationCustody','public static class AglitManagedWindowsPrepareCustody')
$extension=@'
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern SafeFileHandle CreateProtectedFile(string p,uint a,uint share,ref SecurityAttributes security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="GetFileAttributesW",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern uint Attributes(string path);
 public sealed class PrepareStage:IDisposable {
  sealed class Held {public SafeFileHandle Handle;public FileStream Stream;public string Path,SecurityHash;public Info Before;public int Kind;public bool Directory,Mutable,Exclusive;}
  readonly string sid;readonly List<Held> held=new List<Held>();readonly List<Held> sources=new List<Held>();Held locked;string operation;
  public readonly string ManagedRoot,MaintenanceRoot;
  static bool Identity(Info a,Info b){return a.Volume==b.Volume&&a.HighIndex==b.HighIndex&&a.LowIndex==b.LowIndex&&a.Created.dwHighDateTime==b.Created.dwHighDateTime&&a.Created.dwLowDateTime==b.Created.dwLowDateTime;}
  static long Length(Info i){return ((long)i.HighSize<<32)|i.LowSize;}
  static void Canonical(string p){Need(!String.IsNullOrEmpty(p)&&System.Text.RegularExpressions.Regex.IsMatch(p,@"^[A-Za-z]:\\")&&p.IndexOf(':',2)<0&&String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase));}
  static bool Missing(string p){uint a=Attributes(p);int error=Marshal.GetLastWin32Error();if(a!=UInt32.MaxValue)return false;Need(error==2);return true;}
  Held Keep(string p,bool directory,int kind,bool exclusive=false){Canonical(p);SafeFileHandle h=exclusive?CreateFile(p,0x20081,0,IntPtr.Zero,3,0x2200000,IntPtr.Zero):Open(p,directory,false);try{Info i=Meta(h);Need(((i.Attributes&0x10)!=0)==directory&&String.Equals(Native(h),p,StringComparison.OrdinalIgnoreCase));Access(Security(h),sid,kind,kind==0&&directory,directory?p:null);var v=new Held{Handle=h,Path=p,Before=i,SecurityHash=Hash(Security(h)),Kind=kind,Directory=directory,Exclusive=exclusive};if(!directory)v.Stream=new FileStream(h,FileAccess.Read,65536,false);held.Add(v);return v;}catch{h.Dispose();throw;}}
  void Parents(string p){var paths=new List<string>();for(string at=Path.GetDirectoryName(p);!String.IsNullOrEmpty(at);){paths.Add(at);string next=Path.GetDirectoryName(at);if(next==at)break;at=next;}paths.Reverse();foreach(string at in paths)Keep(at,true,0);}
  void Check(Held v){Info now=Meta(v.Handle);Need(Identity(v.Before,now)&&((now.Attributes&0x10)!=0)==v.Directory&&String.Equals(Native(v.Handle),v.Path,StringComparison.OrdinalIgnoreCase)&&Hash(Security(v.Handle))==v.SecurityHash);if(!v.Directory&&!v.Mutable)Need(Same(v.Before,now));Access(Security(v.Handle),sid,v.Kind,v.Kind==0&&v.Directory,v.Directory?v.Path:null);if(!v.Exclusive)using(var named=Open(v.Path,v.Directory,true)){Need(Identity(v.Before,Meta(named)));}}
  static string Digest(FileStream f){f.Position=0;using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(f)).Replace("-","").ToLowerInvariant();}
  public PrepareStage(string runtimeSid){sid=runtimeSid;ManagedRoot=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"Aglit AI Host Controller","managed");MaintenanceRoot=Path.Combine(Path.GetDirectoryName(ManagedRoot),"customer-qualification-maintenance");try{Parents(ManagedRoot);Keep(Path.GetDirectoryName(ManagedRoot),true,3);Keep(ManagedRoot,true,3);Keep(MaintenanceRoot,true,3);Current();}catch{Dispose();throw;}}
  public int Source(string p,long maximum,int kind){Parents(p);Held v=Keep(p,false,kind);try{Need(Length(v.Before)>0&&Length(v.Before)<=maximum);sources.Add(v);Current();return sources.Count-1;}catch{throw;}}
  public long SourceLength(int index){Current();return Length(sources[index].Before);}
  public string SourceSha256(int index){Current();string hash=Digest(sources[index].Stream);Current();return hash;}
  public byte[] SourceBytes(int index,int maximum){Current();Held v=sources[index];Need(Length(v.Before)>0&&Length(v.Before)<=maximum);v.Stream.Position=0;var b=new byte[(int)Length(v.Before)];int at=0,n;while(at<b.Length&&(n=v.Stream.Read(b,at,b.Length-at))>0)at+=n;Need(at==b.Length&&v.Stream.ReadByte()==-1);Current();return b;}
  public void Current(){foreach(var v in held)Check(v);}
  public void Absent(){Current();Need(Missing(Path.Combine(ManagedRoot,"host-vm-enrollment.json"))&&Missing(Path.Combine(MaintenanceRoot,"active.json")));}
  public void Lock(){Need(locked==null);Absent();locked=Keep(Path.Combine(MaintenanceRoot,"maintenance.lock"),false,3,true);Need(Length(locked.Before)==1&&locked.Stream.ReadByte()==1&&locked.Stream.ReadByte()==-1);Current();Absent();}
  public string Begin(string operationId){Need(locked!=null&&operation==null&&System.Text.RegularExpressions.Regex.IsMatch(operationId,@"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"));Absent();string parent=Path.Combine(ManagedRoot,"employee-prepares");if(Missing(parent))NewAdminDirectory(parent,sid,true);Keep(parent,true,3);string target=Path.Combine(parent,operationId);Need(Missing(target));NewAdminDirectory(target,sid,true);Keep(target,true,3);operation=target;Current();return target;}
  public void Copy(int source,string leaf,long bytes,string expected){Need(locked!=null&&operation!=null&&(leaf=="plan.json"||leaf=="registry.json"||leaf=="windows11.iso"||leaf=="windows-license-acknowledgment.json")&&System.Text.RegularExpressions.Regex.IsMatch(expected,@"^[a-f0-9]{64}$"));Current();Held input=sources[source];Need(Length(input.Before)==bytes);string p=Path.Combine(operation,leaf);Need(Missing(p));IntPtr sd;uint size;Need(ConvertStringSecurityDescriptorToSecurityDescriptor("O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;GR;;;"+sid+")",1,out sd,out size));SafeFileHandle h=null;
   try{var a=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=sd,Inherit=false};h=CreateProtectedFile(p,0xC0020000,1,ref a,1,0x08200080,IntPtr.Zero);}finally{LocalFree(sd);}Held output=null;
   try{Info i=Meta(h);Need((i.Attributes&0x10)==0&&Length(i)==0&&String.Equals(Native(h),p,StringComparison.OrdinalIgnoreCase));Access(Security(h),sid,3,false);output=new Held{Handle=h,Stream=new FileStream(h,FileAccess.ReadWrite,1048576,false),Path=p,Before=i,SecurityHash=Hash(Security(h)),Kind=3,Mutable=true};held.Add(output);h=null;
    input.Stream.Position=0;var buffer=new byte[1048576];long copied=0,checkpoint=0;int n;using(var hash=SHA256.Create()){while((n=input.Stream.Read(buffer,0,buffer.Length))>0){copied+=n;Need(copied<=bytes);hash.TransformBlock(buffer,0,n,null,0);output.Stream.Write(buffer,0,n);if(copied-checkpoint>=67108864){Current();checkpoint=copied;}}hash.TransformFinalBlock(new byte[0],0,0);Need(copied==bytes&&BitConverter.ToString(hash.Hash).Replace("-","").ToLowerInvariant()==expected);}output.Stream.Flush(true);Need(output.Stream.Length==bytes);output.Before=Meta(output.Handle);output.Mutable=false;Current();Need(Digest(output.Stream)==expected);Current();
   }finally{if(h!=null)h.Dispose();}
  }
  public void Dispose(){for(int i=held.Count-1;i>=0;i--){var v=held[i];if(v.Stream!=null)v.Stream.Dispose();else v.Handle.Dispose();}held.Clear();sources.Clear();}
 }
 static byte[] Der(byte[] b,ref int at,int tag){Need(at<b.Length&&b[at++]==tag&&at<b.Length);int n=b[at++];if(n>=128){int c=n&127;Need(c>0&&c<=3&&at+c<=b.Length&&b[at]!=0);n=0;for(int i=0;i<c;i++)n=(n<<8)|b[at++];Need(n>=128);}Need(n>=0&&at+n<=b.Length);var v=new byte[n];Buffer.BlockCopy(b,at,v,0,n);at+=n;return v;}
 static byte[] Integer(byte[] b,ref int at){var v=Der(b,ref at,2);Need(v.Length>0&&(v[0]&128)==0&&!(v.Length>1&&v[0]==0&&(v[1]&128)==0));if(v.Length>1&&v[0]==0){var s=new byte[v.Length-1];Buffer.BlockCopy(v,1,s,0,s.Length);return s;}return v;}
 public static string RsaFingerprint(string pem){Need(pem!=null&&pem.Length>=256&&pem.Length<=8192&&System.Text.RegularExpressions.Regex.IsMatch(pem,@"\A-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?\z"));string base64=System.Text.RegularExpressions.Regex.Replace(pem.Replace("-----BEGIN PUBLIC KEY-----","").Replace("-----END PUBLIC KEY-----",""),@"\s","");var der=Convert.FromBase64String(base64);Need(Convert.ToBase64String(der)==base64);int a=0;var spki=Der(der,ref a,48);Need(a==der.Length);a=0;var algorithm=Der(spki,ref a,48);Need(Convert.ToBase64String(algorithm)=="BgkqhkiG9w0BAQEFAA==");var bits=Der(spki,ref a,3);Need(a==spki.Length&&bits.Length>1&&bits[0]==0);a=1;var key=Der(bits,ref a,48);Need(a==bits.Length);a=0;var modulus=Integer(key,ref a);var exponent=Integer(key,ref a);Need(a==key.Length&&modulus.Length>=256&&modulus.Length<=2048&&exponent.Length>0&&exponent.Length<=4);int leading=0;byte top=modulus[0];while(top>0){leading++;top>>=1;}Need((modulus.Length-1)*8+leading>=2048);uint e=0;foreach(byte x in exponent)e=(e<<8)|x;Need(e>=3&&(e&1)==1);using(var rsa=new System.Security.Cryptography.RSACryptoServiceProvider()){rsa.PersistKeyInCsp=false;rsa.ImportParameters(new System.Security.Cryptography.RSAParameters{Modulus=modulus,Exponent=exponent});Need(rsa.KeySize>=2048);}return Hash(der);}
'@
if(!$native.TrimEnd().EndsWith('}')){throw 'Exact native custody closure required'}
$native=$native.TrimEnd();$native=$native.Substring(0,$native.Length-1)+$extension+"`n}"
Add-Type -TypeDefinition $native -Language CSharp -ErrorAction Stop

function Need([bool]$v){if(!$v){throw 'Original Windows preparation source staging unavailable; preserve partials'}}
function Closed($v,[string]$keys){Need ($null -ne $v -and $v -isnot [array] -and (@($v.PSObject.Properties.Name|Sort-Object)-join ',') -ceq $keys)}
function Text($v,[string]$pattern,[int]$maximum=8192){return $v -is [string] -and $v.Length -le $maximum -and $v -cmatch $pattern}
function Json([byte[]]$bytes){$raw=[Text.UTF8Encoding]::new($false,$true).GetString($bytes);Need (!$raw.StartsWith([string][char]0xFEFF,[StringComparison]::Ordinal));[AglitManagedWindowsPrepareCustody]::UniqueObjectKeys($raw);return ,($raw|ConvertFrom-Json)}
$scope=$null
try{
 $scope=[AglitManagedWindowsPrepareCustody+PrepareStage]::new($sid)
 $planSource=$scope.Source($PlanPath,16384,0);Need ($scope.SourceSha256($planSource) -ceq $PlanSha256)
 $plan=Json ($scope.SourceBytes($planSource,16384))
 # Same closed metadata as customer-managed-windows-factory.schema.json. These
 # fields are observations, not a native owner or a preparation capability.
 Closed $plan 'deviceId,hostBinding,image,kind,operationId,originalHostDns,originalVmId,originalVmName,publicKeyFingerprint,registrySha256,retiredEnrollmentSha256,runtimeSid,version'
 Need (($plan.version -is [int] -or $plan.version -is [long]) -and $plan.version -eq 1 -and $plan.kind -is [string] -and $plan.kind -ceq 'aglit-managed-windows-employee-prepare-plan-v1')
 Need ((Text $plan.operationId '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$') -and (Text $plan.deviceId '^[a-f0-9]{16}$') -and (Text $plan.hostBinding '^customer-windows:[a-f0-9]{64}$') -and (Text $plan.runtimeSid '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$' 128) -and $plan.runtimeSid -ceq $sid)
 Need ((Text $plan.originalHostDns '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$' 253) -and (Text $plan.originalVmId '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$') -and (Text $plan.originalVmName '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$' 100))
 foreach($value in @($plan.retiredEnrollmentSha256,$plan.registrySha256,$plan.publicKeyFingerprint)){Need (Text $value '^[a-f0-9]{64}$')}
 Closed $plan.image 'bytes,sha256'
 Need ((Text $plan.image.sha256 '^[a-f0-9]{64}$') -and ($plan.image.bytes -is [int] -or $plan.image.bytes -is [long]) -and $plan.image.bytes -ge 1073741824 -and $plan.image.bytes -le 17179869184)
 Need ($plan.image.sha256 -ceq 'bd4307df32bc8af33b39ccecb1174aeb345386630f89a2b86c7a4e36b55ea650' -and $plan.image.bytes -eq 9047330816)
 $licenseAcknowledgmentSource=$null
 if($hasLicenseAcknowledgment){
  $licenseAcknowledgmentSource=$scope.Source($WindowsLicenseAcknowledgmentPath,16384,0);Need ($scope.SourceSha256($licenseAcknowledgmentSource) -ceq $WindowsLicenseAcknowledgmentSha256)
  $ack=Json ($scope.SourceBytes($licenseAcknowledgmentSource,16384))
  Closed $ack 'imageSha256,kind,operationId,version,windowsLicenseConfirmed'
  Need (($ack.version -is [int] -or $ack.version -is [long]) -and $ack.version -eq 1 -and $ack.kind -is [string] -and $ack.kind -ceq 'aglit-managed-windows-employee-windows-license-acknowledgment-v1' -and $ack.operationId -is [string] -and $ack.operationId -ceq $plan.operationId -and $ack.imageSha256 -is [string] -and $ack.imageSha256 -ceq $plan.image.sha256 -and $ack.windowsLicenseConfirmed -is [bool] -and $ack.windowsLicenseConfirmed)
 }
 function Assert-StagingInputs {
  Need ($scope.SourceSha256($planSource) -ceq $PlanSha256)
  if($hasLicenseAcknowledgment){Need ($scope.SourceSha256($licenseAcknowledgmentSource) -ceq $WindowsLicenseAcknowledgmentSha256)}
 }
 $registrySource=$scope.Source($RegistryPath,4194304,0);Need ($scope.SourceSha256($registrySource) -ceq $plan.registrySha256)
 $registry=Json ($scope.SourceBytes($registrySource,4194304));Need ($registry -is [array])
 $matches=@($registry|Where-Object {$_.deviceId -ceq $plan.deviceId});Need ($matches.Count -eq 1);$device=$matches[0]
 Need ($device.platform -is [string] -and $device.platform -ceq 'win' -and $device.runtimeTarget -is [string] -and $device.runtimeTarget -ceq 'vm' -and $device.rolloutEnabled -is [bool] -and $device.rolloutEnabled -eq $true -and (Text $device.vmName '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$' 100) -and $device.vmName -ceq $plan.originalVmName)
 $dns=if($null -ne $device.PSObject.Properties['rolloutHostDns'] -and $device.rolloutHostDns){$device.rolloutHostDns}else{$device.dns}
 Need ($dns -is [string] -and $dns -ceq $plan.originalHostDns -and $device.deviceIdentity.publicKeyFingerprint -is [string] -and $device.deviceIdentity.publicKeyFingerprint -ceq $plan.publicKeyFingerprint -and $device.deviceIdentity.publicKey -is [string] -and [AglitManagedWindowsPrepareCustody]::RsaFingerprint($device.deviceIdentity.publicKey) -ceq $plan.publicKeyFingerprint)
 $retiredPath=Join-Path $scope.ManagedRoot ('host-vm-enrollment.retired-'+$plan.retiredEnrollmentSha256+'.json')
 $retiredSource=$scope.Source($retiredPath,32768,3);Need ($scope.SourceSha256($retiredSource) -ceq $plan.retiredEnrollmentSha256)
 $old=Json ($scope.SourceBytes($retiredSource,32768));$oldKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName'
 if($null -ne $old.PSObject.Properties['transport']){
  $oldKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,transport,vmId,vmName';$t=$old.transport
  $transportKeys=if($t.kind -ceq 'existing-pinned-ssh-v1'){'devicePublicKey,guestAddress,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind,sshHostKeyAlias,sshIdentityFile,sshIdentitySha256,sshKnownHostsFile,sshKnownHostsSha256,sshUser'}elseif($t.kind -ceq 'existing-powershell-direct-v1'){'credentialFile,credentialSha256,devicePublicKey,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind'}else{throw 'Closed retired transport required'}
  Closed $t $transportKeys;foreach($property in $t.PSObject.Properties){Need ($property.Value -is [string] -and $property.Value.Length -gt 0 -and $property.Value.Length -le 8192)}
  Need ([AglitManagedWindowsPrepareCustody]::RsaFingerprint($t.devicePublicKey) -ceq $plan.publicKeyFingerprint)
 }
 Closed $old $oldKeys;Need ($old.kind -is [string] -and $old.kind -ceq 'aglit-managed-windows-hyperv-enrollment-v1' -and (Text $old.registrySha256 '^[a-f0-9]{64}$'))
 foreach($name in @('deviceId','hostBinding','originalHostDns','publicKeyFingerprint','runtimeSid')){Need ($old.$name -is [string] -and $old.$name -ceq $plan.$name)}
 Need ($old.vmId -is [string] -and $old.vmId -ceq $plan.originalVmId -and $old.vmName -is [string] -and $old.vmName -ceq $plan.originalVmName)
 function Assert-Original {
  Need ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ceq $sid)
  $account=@(Get-LocalUser -ErrorAction Stop|Where-Object {$_.SID.Value -ceq $sid});Need ($account.Count -eq 1 -and $account[0].Enabled)
  $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5 -ErrorAction Stop).UUID
  Need ($hardware -cmatch '^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$' -and $hardware -ne '00000000-0000-0000-0000-000000000000')
  $binding='customer-windows:'+([AglitManagedWindowsPrepareCustody]::Hash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())));Need ($binding -ceq $plan.hostBinding)
  $local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($plan.originalHostDns)|ForEach-Object {$_.IPAddressToString});Need (@($assigned|Where-Object {$local -contains $_}).Count -gt 0)
  Need (@(Get-CimInstance -Namespace root\virtualization\v2 -ClassName Msvm_ComputerSystem -Filter ("Name='"+$plan.originalVmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop).Count -eq 0)
  Need (@(Get-CimInstance Win32_Process -Filter "Name='vmwp.exe' OR Name='vmconnect.exe'" -OperationTimeoutSec 5 -ErrorAction Stop).Count -eq 0)
  $scope.Absent()
 }
 Assert-Original
 $imageSource=$scope.Source($WindowsIsoPath,17179869184,0);Need ($scope.SourceLength($imageSource) -eq $plan.image.bytes -and $scope.SourceSha256($imageSource) -ceq $plan.image.sha256)
 Assert-Original;$scope.Lock();Assert-Original
 $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($scope.ManagedRoot))
 $requiredBytes=[long]$plan.image.bytes+$scope.SourceLength($registrySource)+$scope.SourceLength($planSource)+1073741824L
 if($hasLicenseAcknowledgment){$requiredBytes+=$scope.SourceLength($licenseAcknowledgmentSource)}
 Need ($drive.IsReady -and $drive.AvailableFreeSpace -ge $requiredBytes)
 Assert-StagingInputs
 $operationDirectory=$scope.Begin($plan.operationId)
 $scope.Copy($imageSource,'windows11.iso',[long]$plan.image.bytes,$plan.image.sha256);Assert-Original
 $scope.Copy($registrySource,'registry.json',$scope.SourceLength($registrySource),$plan.registrySha256);Assert-Original
 if($hasLicenseAcknowledgment){$scope.Copy($licenseAcknowledgmentSource,'windows-license-acknowledgment.json',$scope.SourceLength($licenseAcknowledgmentSource),$WindowsLicenseAcknowledgmentSha256);Assert-Original;Assert-StagingInputs}
 # Publish the exact plan last, after any supplied existing acknowledgment.
 # Partial CREATE_NEW output is retained; copying never accepts Windows terms.
 $scope.Copy($planSource,'plan.json',$scope.SourceLength($planSource),$PlanSha256);Assert-Original
 Assert-StagingInputs
 [pscustomobject]@{version=1;kind='aglit-managed-windows-employee-prepare-staged-v1';operationId=$plan.operationId;requestSha256=$PlanSha256;operationDirectory=$operationDirectory;imageSha256=$plan.image.sha256;imageBytes=$plan.image.bytes;licenseAcknowledgmentCreated=$hasLicenseAcknowledgment;vmChanged=$false;ready=$false}|ConvertTo-Json -Compress
}finally{if($scope){$scope.Dispose()}}
