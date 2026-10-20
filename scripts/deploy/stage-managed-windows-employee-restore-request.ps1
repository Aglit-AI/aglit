# Original-host restore seed staging only. No VM, app, payload or authority is created.
# Run after genuine native VBox enrollment/adoption as the same runtime user elevated:
# .\stage-managed-windows-employee-restore-request.ps1 -RequestPath <request.json> `
#   -RequestSha256 <exact-sha256> -RegistryPath <reviewed-registry.json>
# Existing/partial output blocks replay and remains retained for inspection.
[CmdletBinding(PositionalBinding=$false)]
param(
 [Parameter(Mandatory=$true)][string]$RequestPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RequestSha256,
 [Parameter(Mandatory=$true)][string]$RegistryPath
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
if(@($args).Count){throw 'Unknown Windows restore seed staging input'}
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$sid=$identity.User.Value
if(![Environment]::Is64BitProcess -or ![Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or $sid -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$'){throw 'Same-user elevated native Windows x64 token required'}
# Reuse only the reviewed native custody type, never execute the qualification
# helper or create its request/checkpoint/receipt lifecycle.
$helper=Join-Path $PSScriptRoot 'customer-qualification-maintenance-windows.ps1'
$text=[IO.File]::ReadAllText($helper).Replace("`r`n","`n")
$digest=[Security.Cryptography.SHA256]::Create()
try{$helperSha=([BitConverter]::ToString($digest.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($text)))).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()}
if($helperSha -cne '2c6ef08f3808034c3ae3e46395d4a44c3d16b8a1b47bd1e9440c4174c6693de7'){throw 'Reviewed native custody source required'}
$match=[regex]::Match($text,"(?s)Add-Type -TypeDefinition @'\n(.*?)\n'@")
if(!$match.Success){throw 'Reviewed native custody type unavailable'}
$native=$match.Groups[1].Value.Replace('public static class AglitQualificationCustody','public static class AglitManagedWindowsRestoreSeedCustody')
$extension=@'
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern SafeFileHandle CreateProtectedFile(string p,uint a,uint share,ref SecurityAttributes security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="GetFileAttributesW",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern uint Attributes(string path);
 public sealed class RestoreSeed:IDisposable {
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
  public RestoreSeed(string runtimeSid){sid=runtimeSid;ManagedRoot=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"Aglit AI Host Controller","managed");MaintenanceRoot=Path.Combine(Path.GetDirectoryName(ManagedRoot),"customer-qualification-maintenance");try{Parents(ManagedRoot);Keep(Path.GetDirectoryName(ManagedRoot),true,3);Keep(ManagedRoot,true,3);Keep(MaintenanceRoot,true,3);Current();}catch{Dispose();throw;}}
  public void Directory(string p,int kind){Parents(p);Keep(p,true,kind);Current();}
  public int Source(string p,long maximum,int kind){Parents(p);Held v=Keep(p,false,kind);try{Need(Length(v.Before)>0&&Length(v.Before)<=maximum);sources.Add(v);Current();return sources.Count-1;}catch{throw;}}
  public long SourceLength(int index){Current();return Length(sources[index].Before);}
  public string SourceSha256(int index){Current();string hash=Digest(sources[index].Stream);Current();return hash;}
  public byte[] SourceBytes(int index,int maximum){Current();Held v=sources[index];Need(Length(v.Before)>0&&Length(v.Before)<=maximum);v.Stream.Position=0;var b=new byte[(int)Length(v.Before)];int at=0,n;while(at<b.Length&&(n=v.Stream.Read(b,at,b.Length-at))>0)at+=n;Need(at==b.Length&&v.Stream.ReadByte()==-1);Current();return b;}
  public void Current(){foreach(var v in held)Check(v);}
  public void Absent(){Current();Need(Missing(Path.Combine(MaintenanceRoot,"active.json")));}
  public void Lock(){Need(locked==null);Absent();locked=Keep(Path.Combine(MaintenanceRoot,"maintenance.lock"),false,3,true);Need(Length(locked.Before)==1&&locked.Stream.ReadByte()==1&&locked.Stream.ReadByte()==-1);Current();Absent();}
  public string Begin(string operationId){Need(locked!=null&&operation==null&&System.Text.RegularExpressions.Regex.IsMatch(operationId,@"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"));Absent();string parent=Path.Combine(ManagedRoot,"employee-restores");if(Missing(parent))NewAdminDirectory(parent,sid,true);Keep(parent,true,3);string target=Path.Combine(parent,operationId);Need(Missing(target));NewAdminDirectory(target,sid,true);Keep(target,true,3);operation=target;Current();return target;}
  public void Copy(int source,string leaf,long bytes,string expected){Need(locked!=null&&operation!=null&&(leaf=="request.json"||leaf=="registry.json")&&System.Text.RegularExpressions.Regex.IsMatch(expected,@"^[a-f0-9]{64}$"));Current();Held input=sources[source];Need(Length(input.Before)==bytes);string p=Path.Combine(operation,leaf);Need(Missing(p));IntPtr sd;uint size;Need(ConvertStringSecurityDescriptorToSecurityDescriptor("O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;GR;;;"+sid+")",1,out sd,out size));SafeFileHandle h=null;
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


function Need([bool]$value){if(!$value){throw 'Original Windows restore seed custody unavailable; preserve partials'}}
function Has($value,[string]$name){return $null -ne $value -and $null -ne $value.PSObject.Properties[$name]}
function Json([byte[]]$bytes){$text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes);Need (!$text.StartsWith([string][char]0xFEFF,[StringComparison]::Ordinal));[AglitManagedWindowsRestoreSeedCustody]::UniqueObjectKeys($text);return ,($text|ConvertFrom-Json)}
function RecoveryJson([byte[]]$bytes,[string]$expectedRawSha){
 Need ($expectedRawSha -cmatch '^[a-f0-9]{64}$' -and [AglitManagedWindowsRestoreSeedCustody]::Hash($bytes) -ceq $expectedRawSha)
 $text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes)
 # Old PowerShell custody writers emitted one UTF8 BOM. Normalize only this
 # admitted retained-proof snapshot in memory; its original bytes/hash stay pinned.
 if($text.StartsWith([string][char]0xFEFF,[StringComparison]::Ordinal)){$text=$text.Substring(1)}
 Need (!$text.StartsWith([string][char]0xFEFF,[StringComparison]::Ordinal));[AglitManagedWindowsRestoreSeedCustody]::UniqueObjectKeys($text);return ,($text|ConvertFrom-Json)
}
function Closed($value,[string]$keys){Need ($null -ne $value -and $value -isnot [Array] -and (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -ceq $keys)}
# Apply only the frozen authoritative request/native schema vocabulary, including
# disjoint source variants. This validator performs no I/O or state changes.
function Schema($value,$rule,$document){
 if(Has $rule '$ref'){
  $ref=[string]$rule.'$ref'
  if($ref.StartsWith('#/$defs/',[StringComparison]::Ordinal)){Schema $value $document.'$defs'.($ref.Substring(8)) $document;return}
  Need ($ref -ceq '../../../host-app/schema/managed-windows-vbox-enrollment.schema.json');Schema $value $nativeSchema $nativeSchema;return
 }
 if(Has $rule 'allOf'){foreach($part in $rule.allOf){Schema $value $part $document}}
 if(Has $rule 'oneOf'){$count=0;foreach($part in $rule.oneOf){try{Schema $value $part $document;$count++}catch{}};Need ($count -eq 1)}
 if(Has $rule 'const'){
  $constant=$rule.const
  if($constant -is [string]){Need ($value -is [string] -and $value -ceq $constant)}
  elseif($constant -is [bool]){Need ($value -is [bool] -and $value -eq $constant)}
  else{Need (($value -is [int] -or $value -is [long] -or $value -is [double]) -and $value -eq $constant)}
 }
 if(Has $rule 'enum'){Need ($value -is [string] -and $rule.enum -ccontains $value)}
 if(Has $rule 'type'){
  switch -CaseSensitive ($rule.type){
   'string'{Need ($value -is [string]);if(Has $rule 'minLength'){Need ($value.Length -ge $rule.minLength)};if(Has $rule 'maxLength'){Need ($value.Length -le $rule.maxLength)};if(Has $rule 'pattern'){Need ($value -cmatch $rule.pattern)}}
   'integer'{Need (($value -is [int] -or $value -is [long] -or $value -is [double]) -and ![double]::IsNaN([double]$value) -and ![double]::IsInfinity([double]$value) -and [Math]::Floor([double]$value) -eq $value -and [Math]::Abs([double]$value) -le 9007199254740991);if(Has $rule 'minimum'){Need ($value -ge $rule.minimum)};if(Has $rule 'maximum'){Need ($value -le $rule.maximum)}}
   'array'{Need ($value -is [Array]);if(Has $rule 'minItems'){Need ($value.Count -ge $rule.minItems)};if(Has $rule 'maxItems'){Need ($value.Count -le $rule.maxItems)};if(Has $rule 'items'){foreach($item in $value){Schema $item $rule.items $document}}}
   'object'{Need ($value -is [PSCustomObject])}
   default{throw 'Unsupported frozen restore schema rule'}
  }
 }
 if((Has $rule 'properties') -or (Has $rule 'required')){
  Need ($value -is [PSCustomObject]);$names=@($value.PSObject.Properties.Name)
  if(Has $rule 'required'){foreach($name in $rule.required){Need ($names -ccontains $name)}}
  if(Has $rule 'properties'){
   $allowed=@($rule.properties.PSObject.Properties.Name)
   foreach($name in $names){if($allowed -ccontains $name){Schema $value.$name $rule.properties.$name $document}elseif((Has $rule 'additionalProperties') -and $rule.additionalProperties -eq $false){throw 'Unknown restore request field'}}
  }
 }
}
function Leaf([string]$value){Need ($value -cmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' -and $value -cnotin @('.','..') -and $value -notmatch '[. ]$' -and $value -notmatch '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)')}
$scope=$null
try{
 $scope=[AglitManagedWindowsRestoreSeedCustody+RestoreSeed]::new($sid)
 $requestIndex=$scope.Source($RequestPath,131072,0);Need ($scope.SourceSha256($requestIndex) -ceq $RequestSha256);$request=Json ($scope.SourceBytes($requestIndex,131072))
 $repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
 $requestSchemaIndex=$scope.Source((Join-Path $repo 'packages\host-setup-shared\src\contracts\customer-managed-windows-employee-restore.schema.json'),131072,0)
 $nativeSchemaIndex=$scope.Source((Join-Path $repo 'packages\host-app\schema\managed-windows-vbox-enrollment.schema.json'),65536,0)
 Need ($scope.SourceSha256($requestSchemaIndex) -ceq '3c6d1cdffdb647547e8e3e604fe8b3cc6dee8454bfba5823dea8b5d6672fec72' -and $scope.SourceSha256($nativeSchemaIndex) -ceq 'c4d6481df0c0eb7a5d849b5bfcc5a935bd707f68599aba820cd314256958345d')
 $requestSchema=Json ($scope.SourceBytes($requestSchemaIndex,131072));$nativeSchema=Json ($scope.SourceBytes($nativeSchemaIndex,65536));Schema $request $requestSchema.'$defs'.request $requestSchema
 $nativeIndex=$scope.Source((Join-Path $scope.ManagedRoot 'host-vm-enrollment.json'),32768,3);$native=Json ($scope.SourceBytes($nativeIndex,32768));Schema $native $nativeSchema $nativeSchema
 Need ($native.runtimeSid -ceq $sid -and $native.restoreOperationId -ceq $request.operationId -and $native.vmName -ceq ('aglit-'+$native.vmId) -and $native.guestHardwareId -ceq $native.vmId -and $native.vmId -cne $native.originalVmId)
 foreach($name in $nativeSchema.required){Need ($request.binding.$name -is [string] -and $request.binding.$name -ceq $native.$name)}
 Need ([AglitManagedWindowsRestoreSeedCustody]::RsaFingerprint($native.devicePublicKey) -ceq $native.publicKeyFingerprint)
 $registryIndex=$scope.Source($RegistryPath,4194304,0);Need ($scope.SourceSha256($registryIndex) -ceq $native.registrySha256);$registry=Json ($scope.SourceBytes($registryIndex,4194304));Need ($registry -is [Array])
 $rows=@($registry|Where-Object {$_.deviceId -ceq $native.deviceId});Need ($rows.Count -eq 1);$device=$rows[0]
 Need ($device.platform -is [string] -and $device.platform -ceq 'win' -and $device.runtimeTarget -is [string] -and $device.runtimeTarget -ceq 'vm' -and $device.rolloutEnabled -is [bool] -and $device.rolloutEnabled -eq $true -and $device.vmName -is [string] -and $device.vmName -ceq $native.originalVmName -and $device.deviceIdentity.publicKey -is [string] -and $device.deviceIdentity.publicKey -ceq $native.devicePublicKey -and $device.deviceIdentity.publicKeyFingerprint -is [string] -and $device.deviceIdentity.publicKeyFingerprint -ceq $native.publicKeyFingerprint)
 $dns=if((Has $device 'rolloutHostDns') -and $device.rolloutHostDns){$device.rolloutHostDns}else{$device.dns};Need ($dns -is [string] -and $dns -ceq $native.originalHostDns)
 $retiredIndex=$scope.Source((Join-Path $scope.ManagedRoot ('host-vm-enrollment.retired-'+$native.retiredEnrollmentSha256+'.json')),32768,3);Need ($scope.SourceSha256($retiredIndex) -ceq $native.retiredEnrollmentSha256);$retired=Json ($scope.SourceBytes($retiredIndex,32768))
 $oldKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName'
 if(Has $retired 'transport'){
  $oldKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,transport,vmId,vmName';$transport=$retired.transport
  $transportKeys=if($transport.kind -ceq 'existing-pinned-ssh-v1'){'devicePublicKey,guestAddress,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind,sshHostKeyAlias,sshIdentityFile,sshIdentitySha256,sshKnownHostsFile,sshKnownHostsSha256,sshUser'}elseif($transport.kind -ceq 'existing-powershell-direct-v1'){'credentialFile,credentialSha256,devicePublicKey,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind'}else{throw 'Closed retired original transport required'}
  Closed $transport $transportKeys;foreach($property in $transport.PSObject.Properties){Need ($property.Value -is [string] -and $property.Value.Length -gt 0 -and $property.Value.Length -le 8192)}
  Need ([AglitManagedWindowsRestoreSeedCustody]::RsaFingerprint($transport.devicePublicKey) -ceq $native.publicKeyFingerprint)
 }
 Closed $retired $oldKeys;Need ($retired.kind -is [string] -and $retired.kind -ceq 'aglit-managed-windows-hyperv-enrollment-v1' -and $retired.registrySha256 -is [string] -and $retired.registrySha256 -cmatch '^[a-f0-9]{64}$')
 foreach($name in @('hostBinding','originalHostDns','runtimeSid','deviceId','publicKeyFingerprint')){Need ($retired.$name -is [string] -and $retired.$name -ceq $native.$name)};Need ($retired.vmId -is [string] -and $retired.vmId -ceq $native.originalVmId -and $retired.vmName -is [string] -and $retired.vmName -ceq $native.originalVmName)
 $customer=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host\customer-windows-guests-v1';$scope.Directory((Split-Path -Parent $customer),1);$scope.Directory($customer,1)
 $currentIndex=$scope.Source((Join-Path $customer 'current.json'),4096,4);Need ($scope.SourceSha256($currentIndex) -ceq $native.currentSha256);$current=Json ($scope.SourceBytes($currentIndex,4096));Closed $current 'hostBinding,imageSha256,installationId,kind,phase,sid,vmId'
 Need ($current.kind -ceq 'customer-windows-guest-v1' -and $current.phase -ceq 'setup' -and $current.sid -ceq $sid -and $current.hostBinding -ceq $native.hostBinding -and $current.installationId -ceq $native.installationId -and $current.vmId -ceq $native.vmId -and $current.imageSha256 -ceq $native.imageSha256)
 # Hash ciphertext only. Never decrypt, print, copy or claim its enrolled owner.
 $provisionIndex=$scope.Source((Join-Path $customer 'guest-provisioning.dpapi'),16384,4);Need ($scope.SourceSha256($provisionIndex) -ceq $native.provisioningSha256)
 $physicalUuid=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5 -ErrorAction Stop).UUID
 function Assert-Original {
  Need ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ceq $sid)
  $account=@(Get-LocalUser -ErrorAction Stop|Where-Object {$_.SID.Value -ceq $sid});Need ($account.Count -eq 1 -and $account[0].Enabled)
  $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5 -ErrorAction Stop).UUID;Need ($hardware -ieq $physicalUuid -and $hardware -cmatch '^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$' -and $hardware -ne '00000000-0000-0000-0000-000000000000')
  Need (('customer-windows:'+([AglitManagedWindowsRestoreSeedCustody]::Hash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())))) -ceq $native.hostBinding)
  $local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress});$assigned=@([Net.Dns]::GetHostAddresses($native.originalHostDns)|ForEach-Object {$_.IPAddressToString});Need (@($assigned|Where-Object {$local -contains $_}).Count -gt 0)
  # Only the retired Hyper-V UUID must be absent. Preserve the new running VBox.
  Need (@(Get-CimInstance -Namespace root\virtualization\v2 -ClassName Msvm_ComputerSystem -Filter ("Name='"+$native.originalVmId+"'") -OperationTimeoutSec 5 -ErrorAction Stop).Count -eq 0)
  $scope.Absent()
 }
 Assert-Original
 $source=$request.source;Leaf $source.backupDirectoryLeaf;Leaf $source.originalUserHomeLeaf
 $runtimeProfile=[Environment]::ExpandEnvironmentVariables((Get-ItemProperty -LiteralPath ('HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\'+$sid)).ProfileImagePath);Need ($runtimeProfile -ceq [Environment]::GetFolderPath('UserProfile'))
 $backup=Join-Path (Join-Path $runtimeProfile '.aglit-ai\retired-guests') $source.backupDirectoryLeaf;$scope.Directory($backup,0)
 $metadata=@(@{name='custody-plan.json';sha=$source.custodyPlanSha256},@{name='retirement-complete.json';sha=$source.retirementSha256})
 if($source.adapter -ceq 'verified-readonly-image-v1'){$metadata+=@(@{name='whole-image-copy-complete.json';sha=$source.imageCopyProofSha256},@{name='critical-state-proof.json';sha=$source.criticalProofSha256})}else{$metadata+=@{name='verification-complete.json';sha=$source.verificationSha256};if($source.adapter -ceq 'verified-app-state-reset-v1'){$metadata+=@{name='copy-complete.json';sha=$source.copyProofSha256}}}
 $proofs=@{};foreach($pin in $metadata){$index=$scope.Source((Join-Path $backup $pin.name),4194304,0);Need ($scope.SourceSha256($index) -ceq $pin.sha);$proofs[$pin.name]=RecoveryJson ($scope.SourceBytes($index,4194304)) $pin.sha}
 $custody=$proofs['custody-plan.json'];$retirement=$proofs['retirement-complete.json']
 foreach($proof in @($custody,$retirement)){foreach($name in @('deviceId','runtimeSid')){Need ($proof.$name -is [string] -and $proof.$name -ceq $native.$name)};Need ($proof.vmId -is [string] -and $proof.vmId -ceq $native.originalVmId -and $proof.physicalUuid -is [string] -and $proof.physicalUuid -ieq $physicalUuid)}
 Need ($custody.publicKeyFingerprint -is [string] -and $custody.publicKeyFingerprint -ceq $native.publicKeyFingerprint -and $custody.appDirectory -ceq 'AppData\Roaming\Aglit AI' -and (Split-Path -Leaf $custody.sourceUserRoot) -ceq $source.originalUserHomeLeaf -and (Split-Path -Leaf (Split-Path -Parent $custody.sourceUserRoot)) -ceq 'Users')
 # Metadata pins only: full file/image inventory, key/coherent-state verification
 # and retained-source copying belong to Stage-ManagedWindowsEmployeeRestore.
 if($source.adapter -cne 'verified-readonly-image-v1'){
  $expectedNames=if($source.adapter -ceq 'verified-app-state-reset-v1'){@('verified-file-hashes.jsonl')}else{@('verified-file-hashes.jsonl','external-work-file-hashes.jsonl','common-external-work-file-hashes.jsonl')};$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach($manifest in $source.manifests){Need ($expectedNames -ccontains $manifest.name -and $seen.Add($manifest.name));$index=$scope.Source((Join-Path $backup $manifest.name),268435456,0);Need ($scope.SourceSha256($index) -ceq $manifest.sha256)};Need ($seen.Count -eq $expectedNames.Count)
 }
 Assert-Original;$scope.Lock();Assert-Original
 $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($scope.ManagedRoot));Need ($drive.IsReady -and $drive.AvailableFreeSpace -ge $scope.SourceLength($requestIndex)+$scope.SourceLength($registryIndex)+1048576)
 $directory=$scope.Begin($request.operationId)
 $scope.Copy($registryIndex,'registry.json',$scope.SourceLength($registryIndex),$native.registrySha256);Assert-Original
 # Publish the exact admitted request last. No payload, plan, receipt, account,
 # qualification/checkpoint or customer-local configuration is manufactured.
 $scope.Copy($requestIndex,'request.json',$scope.SourceLength($requestIndex),$RequestSha256);Assert-Original
 [pscustomobject]@{version=1;kind='aglit-managed-windows-employee-restore-request-staged-v1';operationId=$request.operationId;operationDirectory=$directory;requestSha256=$RequestSha256;registrySha256=$native.registrySha256;enrollmentSha256=$scope.SourceSha256($nativeIndex);ready=$false;nativeOwnerVerified=$false;restorationVerified=$false;vmChanged=$false}|ConvertTo-Json -Compress
}finally{if($scope){$scope.Dispose()}}
