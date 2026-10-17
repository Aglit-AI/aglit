# Manually start Receive in the original user's elevated interactive PowerShell.
# Send runs under the same existing user and consumes the allocated guest password
# from private stdin. Neither role accepts a host password or creates access grants.
param(
 [Parameter(Mandatory=$true)][ValidateSet('Receive','Send')][string]$Role,
 [Parameter(Mandatory=$true)][string]$RegistryPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RegistrySha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{16}$')][string]$DeviceId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9-]{36}$')][string]$VmId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[A-Fa-f0-9-]{36}$')][string]$ExpectedHostUuid,
 [Parameter(Mandatory=$true)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$ExpectedRuntimeSid,
 [Parameter(Mandatory=$true)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$GuestSid,
 [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._\\-]{0,127}$')][string]$GuestUser,
 [string]$ReadinessPath
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$pipe=$null;$peer=$null;$child=$null;$password=$null;$request=$null;$reader=$null;$writer=$null
function Fail {throw 'Original managed credential handoff unavailable; inspect retained nonsecret receipt before retry'}
function ExactKeys($value,[string[]]$keys){if(!$value -or (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($keys|Sort-Object)-join ',')){Fail}}
function HashFile([string]$file){return (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
function ReadPublic([string]$file,[int]$maximum){
 if(!$file -or ![IO.Path]::IsPathRooted($file) -or [IO.Path]::GetFullPath($file) -ine $file){Fail}
 $st=Get-Item -LiteralPath $file -Force;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt $maximum){Fail}
 return [IO.File]::ReadAllText($file)
}
function AssertScope {
 if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $ExpectedRuntimeSid -or ([string](Get-CimInstance Win32_ComputerSystemProduct).UUID).ToLowerInvariant() -cne $ExpectedHostUuid.ToLowerInvariant()){Fail}
 if((HashFile $RegistryPath) -cne $RegistrySha256){Fail}
 $devices=@((ReadPublic $RegistryPath 4194304)|ConvertFrom-Json|Where-Object {$_.deviceId -ceq $DeviceId})
 if($devices.Count -ne 1 -or $devices[0].platform -cne 'win' -or $devices[0].runtimeTarget -cne 'vm' -or $devices[0].rolloutEnabled -ne $true){Fail}
 $vm=Get-VM -Id ([guid]$VmId);if($vm.Name -cne $devices[0].vmName -or $vm.State -ne 'Running'){Fail}
 $dns=if($devices[0].rolloutHostDns){[string]$devices[0].rolloutHostDns}else{[string]$devices[0].dns}
 $local=@(Get-NetIPAddress|ForEach-Object {$_.IPAddress});if(!@([Net.Dns]::GetHostAddresses($dns)|Where-Object {$local -contains $_.IPAddressToString}).Count){Fail}
}
function PrivateDirectory([string]$directory){
 $sid=New-Object Security.Principal.SecurityIdentifier($ExpectedRuntimeSid);$system=New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
 if(!(Test-Path -LiteralPath $directory)){
  New-Item -ItemType Directory -Path $directory|Out-Null
  $acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,$system)){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
  Set-Acl -LiteralPath $directory -AclObject $acl
 }
 $st=Get-Item -LiteralPath $directory -Force;$acl=Get-Acl -LiteralPath $directory
 if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $ExpectedRuntimeSid){Fail}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($ExpectedRuntimeSid,'S-1-5-18')){Fail}}
}
function PrivateRecord([string]$file){
 PrivateDirectory (Split-Path -Parent $file)
 $st=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file
 if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -gt 16384 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $ExpectedRuntimeSid){Fail}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($ExpectedRuntimeSid,'S-1-5-18')){Fail}}
}
function WriteExclusive([string]$file,$value){
 $bytes=[Text.Encoding]::UTF8.GetBytes(($value|ConvertTo-Json -Compress -Depth 5));$stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
 PrivateRecord $file
}
function RemainingMs($ready){$remaining=[int64]$ready.expiresAt-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();if($remaining -lt 1 -or $remaining -gt 60000){Fail};return [int]$remaining}
function ValidateRequest($value,$ready,$schema){
 ExactKeys $value @($schema.required)
 foreach($property in $schema.properties.PSObject.Properties){
  $text=$value.($property.Name);$rule=$property.Value
  if($text -isnot [string] -or ($rule.const -and $text -cne $rule.const) -or ($rule.pattern -and $text -cnotmatch $rule.pattern) -or ($rule.minLength -and $text.Length -lt $rule.minLength) -or ($rule.maxLength -and $text.Length -gt $rule.maxLength)){Fail}
 }
 foreach($name in @('requestId','nonce','deviceId','vmId','guestSid','guestUser')){if($value.$name -cne $ready.$name){Fail}}
}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.IO.Pipes;using System.Diagnostics;using System.Runtime.InteropServices;using System.Security.Principal;using Microsoft.Win32.SafeHandles;
public sealed class AglitEnrollmentPeer:IDisposable {
 readonly Process process;readonly string sid;readonly string executable;readonly long birth;
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 public AglitEnrollmentPeer(uint pid,string expectedSid,string expectedExecutable) {
  process=Process.GetProcessById(checked((int)pid));var held=process.Handle;birth=process.StartTime.ToUniversalTime().Ticks;executable=process.MainModule.FileName;
  IntPtr token;if(!OpenProcessToken(held,8,out token))throw new IOException("Peer unavailable");
  try{using(var identity=new WindowsIdentity(token)){sid=identity.User.Value;}}finally{CloseHandle(token);}
  if(sid!=expectedSid||!String.Equals(executable,expectedExecutable,StringComparison.OrdinalIgnoreCase))throw new IOException("Peer unavailable");Assert();
 }
 public int Pid{get{return process.Id;}} public string Birth{get{return birth.ToString(System.Globalization.CultureInfo.InvariantCulture);}}
 public int SessionId{get{return process.SessionId;}}
 public void Assert(){if(process.HasExited||process.StartTime.ToUniversalTime().Ticks!=birth||!String.Equals(process.MainModule.FileName,executable,StringComparison.OrdinalIgnoreCase))throw new IOException("Peer changed");IntPtr token;if(!OpenProcessToken(process.Handle,8,out token))throw new IOException("Peer unavailable");try{using(var identity=new WindowsIdentity(token)){if(identity.User.Value!=sid)throw new IOException("Peer owner changed");}}finally{CloseHandle(token);}}
 public void Dispose(){process.Dispose();}
}
public static class AglitEnrollmentPipe {
 [StructLayout(LayoutKind.Sequential)] struct Attributes{public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateNamedPipe(string name,uint open,uint mode,uint instances,uint output,uint input,uint timeout,ref Attributes attributes);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);
 public static NamedPipeServerStream Create(string name,byte[] descriptor){var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try{var attrs=new Attributes{Length=Marshal.SizeOf(typeof(Attributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false};var handle=CreateNamedPipe(name,0x40080003,8,1,16384,16384,0,ref attrs);if(handle.IsInvalid)throw new IOException("Private pipe unavailable");return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);}finally{pin.Free();}}
 public static uint Peer(PipeStream pipe,bool server){uint pid;bool ok=server?GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid):GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid);if(!ok)throw new IOException("Native peer unavailable");return pid;}
 public static async System.Threading.Tasks.Task<string> Read(PipeStream pipe){var bytes=new byte[16384];var one=new byte[1];int count=0;try{while(await pipe.ReadAsync(one,0,1)>0){if(one[0]==10)return new System.Text.UTF8Encoding(false,true).GetString(bytes,0,count);if(count==bytes.Length)throw new IOException("Bounded request required");bytes[count++]=one[0];}throw new IOException("Complete request required");}finally{Array.Clear(bytes,0,bytes.Length);Array.Clear(one,0,one.Length);}}
}
'@
try{
 AssertScope
 $helper=Get-Item -LiteralPath $PSCommandPath;$helperHash=HashFile $helper.FullName
 $protector=Join-Path $PSScriptRoot 'protect-windows-guest-credential.ps1';[void](ReadPublic $protector 65536);$protectorHash=HashFile $protector
 $schemaPath=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\schema\managed-windows-credential-handoff.schema.json'));$schema=(ReadPublic $schemaPath 16384)|ConvertFrom-Json
 if($schema.'$id' -cne 'aglit-managed-windows-credential-handoff-v1' -or $schema.additionalProperties -ne $false){Fail}
 $schemaHash=HashFile $schemaPath
 $nativePowerShell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
 $self=[Diagnostics.Process]::GetCurrentProcess();if($self.MainModule.FileName -ine $nativePowerShell){Fail}
 $parent=Join-Path $env:APPDATA 'Aglit Customer Host';PrivateDirectory $parent;$directory=Join-Path $parent 'managed-enrollment';PrivateDirectory $directory
 if($Role -eq 'Receive'){
  if($ReadinessPath){Fail}
  $principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if($self.SessionId -lt 1 -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){Fail}
  # Nonsecret readiness prerequisite; no stored credential is opened or written.
  Add-Type -AssemblyName System.Security;$clear=[Text.Encoding]::UTF8.GetBytes('Aglit native enrollment readiness');$encrypted=$null;$round=$null
  try{$encrypted=[Security.Cryptography.ProtectedData]::Protect($clear,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);$round=[Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);if([Convert]::ToBase64String($clear) -cne [Convert]::ToBase64String($round)){Fail}}finally{foreach($buffer in @($clear,$encrypted,$round)){if($buffer){[Array]::Clear($buffer,0,$buffer.Length)}}}
  $requestId=[guid]::NewGuid().ToString();$random=New-Object byte[] 32;$rng=[Security.Cryptography.RandomNumberGenerator]::Create();try{$rng.GetBytes($random)}finally{$rng.Dispose()};$nonce=([BitConverter]::ToString($random)).Replace('-','').ToLowerInvariant();[Array]::Clear($random,0,$random.Length)
  $pipeName='aglit-managed-enrollment-'+$requestId
  $acl=New-Object IO.Pipes.PipeSecurity;$sid=New-Object Security.Principal.SecurityIdentifier($ExpectedRuntimeSid);$network=New-Object Security.Principal.SecurityIdentifier('S-1-5-2');$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  $acl.AddAccessRule((New-Object IO.Pipes.PipeAccessRule($network,[IO.Pipes.PipeAccessRights]::FullControl,[Security.AccessControl.AccessControlType]::Deny)))
  $acl.AddAccessRule((New-Object IO.Pipes.PipeAccessRule($sid,[IO.Pipes.PipeAccessRights]::ReadWrite -bor [IO.Pipes.PipeAccessRights]::Synchronize,[Security.AccessControl.AccessControlType]::Allow)))
  $pipe=[AglitEnrollmentPipe]::Create(('\\.\pipe\'+$pipeName),$acl.GetSecurityDescriptorBinaryForm())
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $ready=[pscustomobject]@{kind='aglit-managed-windows-credential-ready-v1';requestId=$requestId;nonce=$nonce;pipeName=$pipeName;pid=$PID;creationTicks=$self.StartTime.ToUniversalTime().Ticks.ToString();runtimeSid=$ExpectedRuntimeSid;hostUuid=$ExpectedHostUuid.ToLowerInvariant();deviceId=$DeviceId;vmId=$VmId;guestSid=$GuestSid;guestUser=$GuestUser;helperSha256=$helperHash;protectorSha256=$protectorHash;schemaSha256=$schemaHash;createdAt=$now;expiresAt=$now+60000}
  $ReadinessPath=Join-Path $directory ($requestId+'.ready.json');WriteExclusive $ReadinessPath $ready
  [pscustomobject]@{state='waiting-for-assigned-guest-credential';readinessPath=$ReadinessPath;expiresAt=$ready.expiresAt}|ConvertTo-Json -Compress
  [Console]::Out.Flush()
  $waiting=$pipe.WaitForConnectionAsync();if(!$waiting.Wait((RemainingMs $ready))){Fail};$waiting.GetAwaiter().GetResult()
  $peer=[AglitEnrollmentPeer]::new([AglitEnrollmentPipe]::Peer($pipe,$true),$ExpectedRuntimeSid,$nativePowerShell)
  $read=[AglitEnrollmentPipe]::Read($pipe);if(!$read.Wait((RemainingMs $ready))){Fail};$request=$read.Result|ConvertFrom-Json
  ValidateRequest $request $ready $schema;$peer.Assert();AssertScope
  if((HashFile $helper.FullName) -cne $helperHash -or (HashFile $protector) -cne $protectorHash -or (HashFile $schemaPath) -cne $schemaHash){Fail}
  if((RemainingMs $ready) -lt 10000){Fail}
  WriteExclusive ($ReadinessPath+'.attempted.json') ([pscustomobject]@{kind='aglit-managed-windows-credential-attempt-v1';requestId=$requestId;deviceId=$DeviceId;vmId=$VmId;serverPid=$PID;serverCreationTicks=$ready.creationTicks;clientPid=$peer.Pid;clientCreationTicks=$peer.Birth;attemptedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()})
  $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$nativePowerShell;$start.UseShellExecute=$false;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true;$start.CreateNoWindow=$true
  # Only validated public scope appears in argv. The inherited interactive token
  # owns CurrentUser DPAPI; no impersonation or alternate storage scope is used.
  $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$protector+'" -VmId '+$VmId+' -DeviceId '+$DeviceId+' -GuestSid '+$GuestSid+' -GuestUser '+$GuestUser+' -ReadPasswordFromPrivateStdin'
  $child=New-Object Diagnostics.Process;$child.StartInfo=$start;if(!$child.Start()){Fail};$password=$request.password;$request.password=$null;$child.StandardInput.WriteLine($password);$child.StandardInput.Close();$password=$null
  $stdout=$child.StandardOutput.ReadToEndAsync();$stderr=$child.StandardError.ReadToEndAsync()
  if(!$child.WaitForExit((RemainingMs $ready))){$child.Kill();Fail}
  if(!$stdout.Wait((RemainingMs $ready)) -or !$stderr.Wait((RemainingMs $ready))){Fail}
  $peer.Assert();AssertScope
  $state='failed';$credentialFile=$null;$credentialSha256=$null
  if($child.ExitCode -eq 0 -and $stdout.Result.Length -le 4096){$actual=$stdout.Result|ConvertFrom-Json;ExactKeys $actual @('state','credentialFile','credentialSha256','vmChanged');if($actual.state -cne 'existing-credential-protected' -or $actual.vmChanged -ne $false -or $actual.credentialSha256 -cnotmatch '^[a-f0-9]{64}$'){Fail};$credentialFile=Join-Path $parent ('managed-credentials\'+$VmId+'.json');if($actual.credentialFile -ine $credentialFile -or (HashFile $credentialFile) -cne $actual.credentialSha256){Fail};PrivateRecord $credentialFile;$credentialSha256=$actual.credentialSha256;$state='protected'}
  $receipt=[pscustomobject]@{kind='aglit-managed-windows-credential-receipt-v1';requestId=$requestId;deviceId=$DeviceId;vmId=$VmId;state=$state;exitStatus=$child.ExitCode;credentialFile=$credentialFile;credentialSha256=$credentialSha256;serverPid=$PID;serverCreationTicks=$ready.creationTicks;clientPid=$peer.Pid;clientCreationTicks=$peer.Birth;checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
  WriteExclusive ($ReadinessPath+'.receipt.json') $receipt
  $writer=New-Object IO.StreamWriter($pipe,(New-Object Text.UTF8Encoding($false)),4096,$true);$writer.WriteLine(($receipt|ConvertTo-Json -Compress));$writer.Flush()
  $receipt|ConvertTo-Json -Compress
  if($state -ne 'protected'){exit 2}
 }else{
  if(!$ReadinessPath -or (Split-Path -Parent $ReadinessPath) -ine $directory){Fail};PrivateRecord $ReadinessPath;$ready=(ReadPublic $ReadinessPath 16384)|ConvertFrom-Json
  ExactKeys $ready @('kind','requestId','nonce','pipeName','pid','creationTicks','runtimeSid','hostUuid','deviceId','vmId','guestSid','guestUser','helperSha256','protectorSha256','schemaSha256','createdAt','expiresAt')
  if($ready.kind -cne 'aglit-managed-windows-credential-ready-v1' -or $ready.runtimeSid -cne $ExpectedRuntimeSid -or $ready.hostUuid -cne $ExpectedHostUuid.ToLowerInvariant() -or $ready.pipeName -cne ('aglit-managed-enrollment-'+$ready.requestId) -or $ready.requestId -cnotmatch '^[a-f0-9-]{36}$' -or $ready.nonce -cnotmatch '^[a-f0-9]{64}$' -or $ready.helperSha256 -cne $helperHash -or $ready.protectorSha256 -cne $protectorHash -or $ready.schemaSha256 -cne $schemaHash -or (Test-Path -LiteralPath ($ReadinessPath+'.attempted.json'))){Fail}
  foreach($name in @('deviceId','vmId','guestSid','guestUser')){if($ready.$name -cne (Get-Variable -Name $name -ValueOnly)){Fail}}
  $inputReader=New-Object IO.StreamReader([Console]::OpenStandardInput(),(New-Object Text.UTF8Encoding($false,$true)));$chars=New-Object char[] 4097;$count=0
  try{while(($one=$inputReader.Read()) -ge 0){if($count -ge 4096 -or $one -in @(0,10,13)){Fail};$chars[$count]=[char]$one;$count++};$password=New-Object string($chars,0,$count)}finally{[Array]::Clear($chars,0,$chars.Length);$inputReader.Dispose()}
  $request=[pscustomobject]@{kind='aglit-managed-windows-credential-handoff-v1';requestId=$ready.requestId;nonce=$ready.nonce;deviceId=$DeviceId;vmId=$VmId;guestSid=$GuestSid;guestUser=$GuestUser;password=$password};ValidateRequest $request $ready $schema
  $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$ready.pipeName,[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::Asynchronous);$pipe.Connect((RemainingMs $ready))
  $peer=[AglitEnrollmentPeer]::new([AglitEnrollmentPipe]::Peer($pipe,$false),$ExpectedRuntimeSid,$nativePowerShell);if($peer.Pid -ne $ready.pid -or $peer.Birth -cne $ready.creationTicks -or $peer.SessionId -lt 1){Fail};$peer.Assert();AssertScope
  $writer=New-Object IO.StreamWriter($pipe,(New-Object Text.UTF8Encoding($false)),4096,$true);$writer.WriteLine(($request|ConvertTo-Json -Compress));$writer.Flush();$password=$null;$request.password=$null
  $read=[AglitEnrollmentPipe]::Read($pipe);if(!$read.Wait((RemainingMs $ready))){Fail};$peer.Assert();AssertScope
  $receipt=$read.Result|ConvertFrom-Json;ExactKeys $receipt @('kind','requestId','deviceId','vmId','state','exitStatus','credentialFile','credentialSha256','serverPid','serverCreationTicks','clientPid','clientCreationTicks','checkedAt')
  if($receipt.kind -cne 'aglit-managed-windows-credential-receipt-v1' -or $receipt.requestId -cne $ready.requestId -or $receipt.deviceId -cne $DeviceId -or $receipt.vmId -cne $VmId -or $receipt.serverPid -ne $peer.Pid -or $receipt.serverCreationTicks -cne $peer.Birth -or $receipt.clientPid -ne $PID -or $receipt.clientCreationTicks -cne $self.StartTime.ToUniversalTime().Ticks.ToString()){Fail}
  $receipt|ConvertTo-Json -Compress;if($receipt.state -cne 'protected' -or $receipt.exitStatus -ne 0){exit 2}
 }
}catch{[pscustomobject]@{state='unconfirmed-inspect-original-record';deviceId=$DeviceId;vmId=$VmId}|ConvertTo-Json -Compress;exit 2}
finally{if($request){$request.password=$null};$password=$null;if($writer){$writer.Dispose()};if($reader){$reader.Dispose()};if($pipe){$pipe.Dispose()};if($peer){$peer.Dispose()};if($child){$child.Dispose()}}
