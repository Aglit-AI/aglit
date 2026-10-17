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
$pipe=$null;$peer=$null;$child=$null;$childStarted=$false;$childPeer=$null;$childBirth=$null;$request=$null;$ready=$null;$inputReader=$null;$childStopConfirmed=$null
function Fail {throw 'Original managed credential handoff unavailable; inspect retained nonsecret receipt before retry'}
function ExactKeys($value,[string[]]$keys){if(!$value -or (@($value.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($keys|Sort-Object)-join ',')){Fail}}
function HashFile([string]$file){return (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
function ReadPublic([string]$file,[int]$maximum){
 if(!$file -or ![IO.Path]::IsPathRooted($file) -or [IO.Path]::GetFullPath($file) -ine $file){Fail}
 $st=Get-Item -LiteralPath $file -Force;if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt $maximum){Fail}
 return [IO.File]::ReadAllText($file)
}
function AssertScope($budget=$null){
 if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $ExpectedRuntimeSid){Fail}
 if((HashFile $scopeProbe) -cne $scopeProbeHash -or $RegistryPath -match '["\r\n]'){Fail}
 $scopeChild=$null;$scopePeer=$null;$scopeStarted=$false;$scopeBirth=$null;$scopeExited=$false;$scopeRecord=$null;$scopeRequestId=[guid]::NewGuid().ToString();$preflightExpiry=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+15000
 function ScopeMs {if($budget){return (OperationMs $budget)};$left=[int]($preflightExpiry-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-5000);if($left -lt 1){Fail};return $left}
 try{
  [void](ScopeMs)
  $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$nativePowerShell;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
  $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$scopeProbe+'" -RegistryPath "'+$RegistryPath+'" -RegistrySha256 '+$RegistrySha256+' -DeviceId '+$DeviceId+' -VmId '+$VmId+' -ExpectedHostUuid '+$ExpectedHostUuid+' -ExpectedRuntimeSid '+$ExpectedRuntimeSid
  $scopeChild=New-Object Diagnostics.Process;$scopeChild.StartInfo=$start;if(!$scopeChild.Start()){Fail};$scopeStarted=$true;$null=$scopeChild.Handle;$scopeBirth=$scopeChild.StartTime.ToUniversalTime().Ticks.ToString()
  $scopePeer=[AglitEnrollmentPeer]::new([uint32]$scopeChild.Id,$ExpectedRuntimeSid,$nativePowerShell);if($scopePeer.Birth -cne $scopeBirth){Fail}
  $identity=[pscustomobject]@{kind='aglit-managed-windows-scope-child-v1';requestId=$scopeRequestId;deviceId=$DeviceId;vmId=$VmId;pid=$scopeChild.Id;creationTicks=$scopeBirth;executable=$nativePowerShell;runtimeSid=$ExpectedRuntimeSid;sourceSha256=$scopeProbeHash;startedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
  if($budget){$scopeRecord=$ReadinessPath+'.scope-'+$scopeRequestId+'.json';WriteExclusive $scopeRecord $identity}else{[Console]::Out.WriteLine(($identity|ConvertTo-Json -Compress));[Console]::Out.Flush()}
  [AglitEnrollmentPipe]::CloseChildInput($scopeChild)
  $out=[AglitEnrollmentPipe]::Capture($scopeChild.StandardOutput);$err=[AglitEnrollmentPipe]::Capture($scopeChild.StandardError)
  if(!$scopeChild.WaitForExit((ScopeMs))){Fail};$scopeExited=$scopeChild.HasExited
  if(!$out.Wait((ScopeMs)) -or !$err.Wait((ScopeMs))){Fail}
  $proof=$out.Result|ConvertFrom-Json
  if($scopeChild.ExitCode -ne 0){
   ExactKeys $proof @('kind','scopeConfirmed','failureStage')
   if($proof.kind -cne 'aglit-managed-windows-scope-proof-v1' -or $proof.scopeConfirmed -ne $false -or $proof.failureStage -isnot [string] -or $proof.failureStage -cnotin @('runtime-user','physical-host','sealed-registry','registered-device','existing-vm','registered-host-address')){Fail}
   [Console]::Out.WriteLine(([pscustomobject]@{kind='aglit-managed-windows-scope-rejected-v1';requestId=$scopeRequestId;failureStage=$proof.failureStage}|ConvertTo-Json -Compress));[Console]::Out.Flush();Fail
  }
  ExactKeys $proof @('kind','deviceId','vmId','hostUuid','runtimeSid','scopeConfirmed')
  if($proof.kind -cne 'aglit-managed-windows-scope-proof-v1' -or $proof.deviceId -cne $DeviceId -or $proof.vmId -cne $VmId -or $proof.hostUuid -cne $ExpectedHostUuid.ToLowerInvariant() -or $proof.runtimeSid -cne $ExpectedRuntimeSid -or $proof.scopeConfirmed -ne $true -or (HashFile $scopeProbe) -cne $scopeProbeHash){Fail}
 }finally{
  if($scopeChild -and $scopeStarted){
   [AglitEnrollmentPipe]::CloseChildInput($scopeChild)
   $scopeExited=$false;$end=if($budget){[int64]$budget.expiresAt}else{$preflightExpiry};$left=[int][Math]::Max(1,[Math]::Min(5000,($end-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())))
   try{if($scopeChild.HasExited){$scopeExited=$true}elseif($scopePeer){$scopeExited=$scopePeer.Stop($left)}elseif($scopeBirth -and $scopeChild.StartTime.ToUniversalTime().Ticks.ToString() -ceq $scopeBirth){$cleanup=[AglitEnrollmentPeer]::new([uint32]$scopeChild.Id,$ExpectedRuntimeSid,$nativePowerShell);try{$scopeExited=$cleanup.Stop($left)}finally{if($scopeExited){$cleanup.Dispose()}}}}catch{$scopeExited=$false}
   $exitProof=[pscustomobject]@{kind='aglit-managed-windows-scope-child-exit-v1';requestId=$scopeRequestId;pid=$scopeChild.Id;creationTicks=$scopeBirth;exitConfirmed=$scopeExited;exitStatus=$(if($scopeExited){$scopeChild.ExitCode}else{$null});checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
   if($scopeRecord){try{WriteExclusive ($scopeRecord+'.exit.json') $exitProof}catch{}}else{[Console]::Out.WriteLine(($exitProof|ConvertTo-Json -Compress));[Console]::Out.Flush()}
   if($scopeExited){if($scopePeer){$scopePeer.Dispose()};try{$scopeChild.Dispose()}catch{}}
   if(!$scopeExited){Fail}
  }elseif($scopeChild){$scopeChild.Dispose()}
 }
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
 $bytes=[Text.Encoding]::UTF8.GetBytes(($value|ConvertTo-Json -Compress -Depth 5));$stream=New-AglitManagedEnrollmentFile $file $ExpectedRuntimeSid
 try{Write-AglitManagedEnrollmentFile $stream $file $ExpectedRuntimeSid $bytes}finally{$stream.Dispose()}
 PrivateRecord $file
}
function OperationMs($ready){$remaining=(RemainingMs $ready)-5000;if($remaining -lt 1){Fail};return $remaining}
function RemainingMs($ready){$remaining=[int64]$ready.expiresAt-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();if($remaining -lt 1 -or $remaining -gt 60000){Fail};return [int]$remaining}
Add-Type -ReferencedAssemblies 'System','System.Core','System.Web.Extensions' -TypeDefinition @'
using System;using System.IO;using System.IO.Pipes;using System.Diagnostics;using System.Runtime.InteropServices;using System.Security.Principal;using System.Collections.Generic;using System.Text.RegularExpressions;using System.Web.Script.Serialization;using System.Threading;using System.Threading.Tasks;using Microsoft.Win32.SafeHandles;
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
 public bool Exited{get{return process.HasExited;}}
 public bool Stop(int waitMs){if(!process.HasExited){Assert();process.Kill();}return process.WaitForExit(waitMs)&&process.HasExited;}
 public void Dispose(){process.Dispose();}
}
public static class AglitEnrollmentPipe {
 [StructLayout(LayoutKind.Sequential)] struct Attributes{public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateNamedPipe(string name,uint open,uint mode,uint instances,uint output,uint input,uint timeout,ref Attributes attributes);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);
 public static NamedPipeServerStream Create(string name,byte[] descriptor){var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try{var attrs=new Attributes{Length=Marshal.SizeOf(typeof(Attributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false};var handle=CreateNamedPipe(name,0x40080003,8,1,32768,32768,0,ref attrs);if(handle.IsInvalid)throw new IOException("Private pipe unavailable");return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);}finally{pin.Free();}}
 public static uint Peer(PipeStream pipe,bool server){uint pid;bool ok=server?GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid):GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid);if(!ok)throw new IOException("Native peer unavailable");return pid;}
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool CancelIoEx(SafeFileHandle handle,IntPtr operation);
 public static void CloseChildInput(Process child){try{var stream=child.StandardInput.BaseStream as FileStream;if(stream!=null){CancelIoEx(stream.SafeFileHandle,IntPtr.Zero);stream.SafeFileHandle.Dispose();}}catch{}}
 public static async Task<string> Capture(TextReader input){var chars=new char[4096];var one=new char[1];int count=0;try{while(await input.ReadAsync(one,0,1)>0){if(count==chars.Length)throw new IOException("Bounded child capture required");chars[count++]=one[0];}return new string(chars,0,count);}finally{Array.Clear(chars,0,chars.Length);Array.Clear(one,0,one.Length);}}
 public static async Task<string> Read(PipeStream pipe){var bytes=new byte[32768];var one=new byte[1];int count=0;try{while(await pipe.ReadAsync(one,0,1)>0){if(one[0]==10)return new System.Text.UTF8Encoding(false,true).GetString(bytes,0,count);if(count==bytes.Length)throw new IOException("Bounded request required");bytes[count++]=one[0];}throw new IOException("Complete request required");}finally{Array.Clear(bytes,0,bytes.Length);Array.Clear(one,0,one.Length);}}
 public static async Task Write(PipeStream pipe,string text,int timeout){var bytes=new System.Text.UTF8Encoding(false,true).GetBytes(text+"\n");try{if(bytes.Length>32768||timeout<1)throw new IOException("Bounded pipe write required");using(var cancellation=new CancellationTokenSource(timeout)){await pipe.WriteAsync(bytes,0,bytes.Length,cancellation.Token);await pipe.FlushAsync(cancellation.Token);}}finally{Array.Clear(bytes,0,bytes.Length);}}
}
// Secret values remain inside this native object. PowerShell logging sees only
// its fixed ToString value, never a plaintext cmdlet parameter or JSON payload.
public sealed class AglitEnrollmentSecret:IDisposable {
 Dictionary<string,object> fields;
 static JavaScriptSerializer Json(){return new JavaScriptSerializer{MaxJsonLength=32768,RecursionLimit=16};}
 public override string ToString(){return "Private allocated guest credential";}
 AglitEnrollmentSecret(Dictionary<string,object> value,string schemaText,string requestId,string nonce,string deviceId,string vmId,string guestSid,string guestUser){
  fields=value;
  try{
   var schema=Json().Deserialize<Dictionary<string,object>>(schemaText);if((string)schema["$id"]!="aglit-managed-windows-credential-handoff-v1"||!schema.ContainsKey("additionalProperties")||!(schema["additionalProperties"] is bool)||(bool)schema["additionalProperties"])throw new IOException();
   var required=new HashSet<string>(StringComparer.Ordinal);foreach(object name in (System.Collections.IEnumerable)schema["required"]){if(!(name is string)||!required.Add((string)name))throw new IOException();}var rules=(Dictionary<string,object>)schema["properties"];if(!required.SetEquals(fields.Keys)||!required.SetEquals(rules.Keys))throw new IOException();
   foreach(string name in required){object raw;if(!fields.TryGetValue(name,out raw)||!(raw is string)||!rules.ContainsKey(name))throw new IOException();var text=(string)raw;var rule=(Dictionary<string,object>)rules[name];if(rule.ContainsKey("const")&&!String.Equals(text,(string)rule["const"],StringComparison.Ordinal))throw new IOException();if(rule.ContainsKey("pattern")&&!Regex.IsMatch(text,(string)rule["pattern"],RegexOptions.CultureInvariant))throw new IOException();if(rule.ContainsKey("minLength")&&text.Length<Convert.ToInt32(rule["minLength"]))throw new IOException();if(rule.ContainsKey("maxLength")&&text.Length>Convert.ToInt32(rule["maxLength"]))throw new IOException();}
   var scope=new Dictionary<string,string>{{"requestId",requestId},{"nonce",nonce},{"deviceId",deviceId},{"vmId",vmId},{"guestSid",guestSid},{"guestUser",guestUser}};foreach(var entry in scope)if(!String.Equals((string)fields[entry.Key],entry.Value,StringComparison.Ordinal))throw new IOException();
  }catch{Dispose();throw new IOException("Closed original private request required");}
 }
 public static async Task<AglitEnrollmentSecret> Receive(PipeStream pipe,string schema,string requestId,string nonce,string deviceId,string vmId,string guestSid,string guestUser){
  try{var raw=await AglitEnrollmentPipe.Read(pipe);return new AglitEnrollmentSecret(Json().Deserialize<Dictionary<string,object>>(raw),schema,requestId,nonce,deviceId,vmId,guestSid,guestUser);}catch{throw new IOException("Closed original private request required");}
 }
 public static async Task<AglitEnrollmentSecret> Input(TextReader input,string schema,string requestId,string nonce,string deviceId,string vmId,string guestSid,string guestUser){
  var chars=new char[4096];var one=new char[1];int count=0;bool complete=false;
  try{while(await input.ReadAsync(one,0,1)>0){if(one[0]=='\n'){complete=true;break;}if(one[0]=='\r'){if(await input.ReadAsync(one,0,1)!=1||one[0]!='\n')throw new IOException();complete=true;break;}if(one[0]==0||count==chars.Length)throw new IOException();chars[count++]=one[0];}if(!complete)throw new IOException();var value=new Dictionary<string,object>{{"kind","aglit-managed-windows-credential-handoff-v1"},{"requestId",requestId},{"nonce",nonce},{"deviceId",deviceId},{"vmId",vmId},{"guestSid",guestSid},{"guestUser",guestUser},{"password",new string(chars,0,count)}};return new AglitEnrollmentSecret(value,schema,requestId,nonce,deviceId,vmId,guestSid,guestUser);}catch{throw new IOException("Bounded original private input required");}finally{Array.Clear(chars,0,chars.Length);Array.Clear(one,0,one.Length);}
 }
 public async Task Send(PipeStream pipe,int timeout){try{await AglitEnrollmentPipe.Write(pipe,Json().Serialize(fields),timeout);}catch{throw new IOException("Private credential write unavailable");}finally{Dispose();}}
 public async Task Child(TextWriter input){try{await input.WriteLineAsync((string)fields["password"]);await input.FlushAsync();}catch{throw new IOException("Private child input unavailable");}finally{Dispose();}}
 public void Dispose(){if(fields!=null){fields["password"]=null;fields.Clear();fields=null;}}

}
'@
try{
 $scopeProbe=Join-Path $PSScriptRoot 'probe-windows-enrollment-scope.ps1';[void](ReadPublic $scopeProbe 16384);$scopeProbeHash=HashFile $scopeProbe
 $nativePowerShell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
 $self=[Diagnostics.Process]::GetCurrentProcess();if($self.MainModule.FileName -ine $nativePowerShell){Fail}
 AssertScope
 $privateFileHelper=Join-Path $PSScriptRoot 'private-windows-enrollment-file.ps1';[void](ReadPublic $privateFileHelper 32768);$privateFileHelperHash=HashFile $privateFileHelper
 . $privateFileHelper
 $helper=Get-Item -LiteralPath $PSCommandPath;$helperHash=HashFile $helper.FullName
 $protector=Join-Path $PSScriptRoot 'protect-windows-guest-credential.ps1';[void](ReadPublic $protector 65536);$protectorHash=HashFile $protector
 $schemaPath=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\schema\managed-windows-credential-handoff.schema.json'));$schemaText=ReadPublic $schemaPath 16384;$schema=$schemaText|ConvertFrom-Json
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
  $acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($sid,([IO.Pipes.PipeAccessRights]::ReadWrite -bor [IO.Pipes.PipeAccessRights]::Synchronize),[Security.AccessControl.AccessControlType]::Allow))
  $pipe=[AglitEnrollmentPipe]::Create(('\\.\pipe\'+$pipeName),$acl.GetSecurityDescriptorBinaryForm())
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $ready=[pscustomobject]@{kind='aglit-managed-windows-credential-ready-v1';requestId=$requestId;nonce=$nonce;pipeName=$pipeName;pid=$PID;creationTicks=$self.StartTime.ToUniversalTime().Ticks.ToString();runtimeSid=$ExpectedRuntimeSid;hostUuid=$ExpectedHostUuid.ToLowerInvariant();deviceId=$DeviceId;vmId=$VmId;guestSid=$GuestSid;guestUser=$GuestUser;helperSha256=$helperHash;protectorSha256=$protectorHash;schemaSha256=$schemaHash;privateFileHelperSha256=$privateFileHelperHash;scopeProbeSha256=$scopeProbeHash;createdAt=$now;expiresAt=$now+60000}
  $ReadinessPath=Join-Path $directory ($requestId+'.ready.json');WriteExclusive $ReadinessPath $ready
  [pscustomobject]@{state='waiting-for-assigned-guest-credential';readinessPath=$ReadinessPath;expiresAt=$ready.expiresAt}|ConvertTo-Json -Compress
  [Console]::Out.Flush()
  $waiting=$pipe.WaitForConnectionAsync();if(!$waiting.Wait((OperationMs $ready))){Fail};$waiting.GetAwaiter().GetResult()
  $peer=[AglitEnrollmentPeer]::new([AglitEnrollmentPipe]::Peer($pipe,$true),$ExpectedRuntimeSid,$nativePowerShell)
  $read=[AglitEnrollmentSecret]::Receive($pipe,$schemaText,$ready.requestId,$ready.nonce,$DeviceId,$VmId,$GuestSid,$GuestUser);if(!$read.Wait((OperationMs $ready))){Fail};$request=$read.Result
  $peer.Assert();AssertScope $ready
  if((HashFile $helper.FullName) -cne $helperHash -or (HashFile $protector) -cne $protectorHash -or (HashFile $schemaPath) -cne $schemaHash -or (HashFile $privateFileHelper) -cne $privateFileHelperHash){Fail}
  if((RemainingMs $ready) -lt 10000){Fail}
  WriteExclusive ($ReadinessPath+'.attempted.json') ([pscustomobject]@{kind='aglit-managed-windows-credential-attempt-v1';requestId=$requestId;deviceId=$DeviceId;vmId=$VmId;serverPid=$PID;serverCreationTicks=$ready.creationTicks;clientPid=$peer.Pid;clientCreationTicks=$peer.Birth;attemptedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()})
  $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$nativePowerShell;$start.UseShellExecute=$false;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true;$start.CreateNoWindow=$true
  # Only validated public scope appears in argv. The inherited interactive token
  # owns CurrentUser DPAPI; no impersonation or alternate storage scope is used.
  $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$protector+'" -VmId '+$VmId+' -DeviceId '+$DeviceId+' -GuestSid '+$GuestSid+' -GuestUser '+$GuestUser+' -ReadPasswordFromPrivateStdin'
  $child=New-Object Diagnostics.Process;$child.StartInfo=$start;if(!$child.Start()){Fail};$childStarted=$true;$null=$child.Handle;$childBirth=$child.StartTime.ToUniversalTime().Ticks.ToString()
  $childPeer=[AglitEnrollmentPeer]::new([uint32]$child.Id,$ExpectedRuntimeSid,$nativePowerShell);if($childPeer.Birth -cne $childBirth){Fail}
  WriteExclusive ($ReadinessPath+'.child.json') ([pscustomobject]@{kind='aglit-managed-windows-credential-child-v1';requestId=$requestId;deviceId=$DeviceId;vmId=$VmId;pid=$child.Id;creationTicks=$childBirth;executable=$nativePowerShell;runtimeSid=$ExpectedRuntimeSid;protectorSha256=$protectorHash;privateFileHelperSha256=$privateFileHelperHash;startedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()})
  $stdout=[AglitEnrollmentPipe]::Capture($child.StandardOutput);$stderr=[AglitEnrollmentPipe]::Capture($child.StandardError)
  $childPeer.Assert();$peer.Assert();if((HashFile $protector) -cne $protectorHash -or (HashFile $privateFileHelper) -cne $privateFileHelperHash){Fail}
  $write=$request.Child($child.StandardInput);if(!$write.Wait((OperationMs $ready))){Fail};[AglitEnrollmentPipe]::CloseChildInput($child)
  if(!$child.WaitForExit((OperationMs $ready))){Fail}
  $childStopConfirmed=$child.HasExited
  if(!$stdout.Wait((OperationMs $ready)) -or !$stderr.Wait((OperationMs $ready))){Fail}
  $peer.Assert();AssertScope $ready
  $state='failed';$credentialFile=$null;$credentialSha256=$null
  if($child.ExitCode -eq 0 -and $stdout.Result.Length -le 4096){$actual=$stdout.Result|ConvertFrom-Json;ExactKeys $actual @('state','credentialFile','credentialSha256','vmChanged');if($actual.state -cne 'existing-credential-protected' -or $actual.vmChanged -ne $false -or $actual.credentialSha256 -cnotmatch '^[a-f0-9]{64}$'){Fail};$credentialFile=Join-Path $parent ('managed-credentials\'+$VmId+'.json');if($actual.credentialFile -ine $credentialFile -or (HashFile $credentialFile) -cne $actual.credentialSha256){Fail};PrivateRecord $credentialFile;$credentialSha256=$actual.credentialSha256;$state='protected'}
  $receipt=[pscustomobject]@{kind='aglit-managed-windows-credential-receipt-v1';requestId=$requestId;deviceId=$DeviceId;vmId=$VmId;state=$state;exitStatus=$child.ExitCode;credentialFile=$credentialFile;credentialSha256=$credentialSha256;serverPid=$PID;serverCreationTicks=$ready.creationTicks;clientPid=$peer.Pid;clientCreationTicks=$peer.Birth;checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
  WriteExclusive ($ReadinessPath+'.receipt.json') $receipt
  $reply=[AglitEnrollmentPipe]::Write($pipe,($receipt|ConvertTo-Json -Compress),(OperationMs $ready));if(!$reply.Wait((OperationMs $ready))){Fail}
  $receipt|ConvertTo-Json -Compress
  if($state -ne 'protected'){exit 2}
 }else{
  if(!$ReadinessPath -or (Split-Path -Parent $ReadinessPath) -ine $directory){Fail};PrivateRecord $ReadinessPath;$ready=(ReadPublic $ReadinessPath 16384)|ConvertFrom-Json
  ExactKeys $ready @('kind','requestId','nonce','pipeName','pid','creationTicks','runtimeSid','hostUuid','deviceId','vmId','guestSid','guestUser','helperSha256','protectorSha256','schemaSha256','privateFileHelperSha256','scopeProbeSha256','createdAt','expiresAt')
  if($ready.kind -cne 'aglit-managed-windows-credential-ready-v1' -or $ready.runtimeSid -cne $ExpectedRuntimeSid -or $ready.hostUuid -cne $ExpectedHostUuid.ToLowerInvariant() -or $ready.pipeName -cne ('aglit-managed-enrollment-'+$ready.requestId) -or $ready.requestId -cnotmatch '^[a-f0-9-]{36}$' -or $ready.nonce -cnotmatch '^[a-f0-9]{64}$' -or $ready.helperSha256 -cne $helperHash -or $ready.protectorSha256 -cne $protectorHash -or $ready.schemaSha256 -cne $schemaHash -or $ready.privateFileHelperSha256 -cne $privateFileHelperHash -or $ready.scopeProbeSha256 -cne $scopeProbeHash -or (Test-Path -LiteralPath ($ReadinessPath+'.attempted.json'))){Fail}
  foreach($name in @('deviceId','vmId','guestSid','guestUser')){if($ready.$name -cne (Get-Variable -Name $name -ValueOnly)){Fail}}
  $inputReader=New-Object IO.StreamReader([Console]::OpenStandardInput(),(New-Object Text.UTF8Encoding($false,$true)))
  try{$inputTask=[AglitEnrollmentSecret]::Input($inputReader,$schemaText,$ready.requestId,$ready.nonce,$DeviceId,$VmId,$GuestSid,$GuestUser);if(!$inputTask.Wait((OperationMs $ready))){Fail};$request=$inputTask.Result}finally{$inputReader.Dispose();$inputReader=$null}
  $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$ready.pipeName,[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::Asynchronous);$pipe.Connect((OperationMs $ready))
  $peer=[AglitEnrollmentPeer]::new([AglitEnrollmentPipe]::Peer($pipe,$false),$ExpectedRuntimeSid,$nativePowerShell);if($peer.Pid -ne $ready.pid -or $peer.Birth -cne $ready.creationTicks -or $peer.SessionId -lt 1){Fail};$peer.Assert();AssertScope $ready
  $write=$request.Send($pipe,(OperationMs $ready));if(!$write.Wait((OperationMs $ready))){Fail}
  $read=[AglitEnrollmentPipe]::Read($pipe);if(!$read.Wait((OperationMs $ready))){Fail};$peer.Assert();AssertScope $ready
  $receipt=$read.Result|ConvertFrom-Json;ExactKeys $receipt @('kind','requestId','deviceId','vmId','state','exitStatus','credentialFile','credentialSha256','serverPid','serverCreationTicks','clientPid','clientCreationTicks','checkedAt')
  if($receipt.kind -cne 'aglit-managed-windows-credential-receipt-v1' -or $receipt.requestId -cne $ready.requestId -or $receipt.deviceId -cne $DeviceId -or $receipt.vmId -cne $VmId -or $receipt.serverPid -ne $peer.Pid -or $receipt.serverCreationTicks -cne $peer.Birth -or $receipt.clientPid -ne $PID -or $receipt.clientCreationTicks -cne $self.StartTime.ToUniversalTime().Ticks.ToString()){Fail}
  $receipt|ConvertTo-Json -Compress;if($receipt.state -cne 'protected' -or $receipt.exitStatus -ne 0){exit 2}
 }
}catch{[pscustomobject]@{state='unconfirmed-inspect-original-record';deviceId=$DeviceId;vmId=$VmId}|ConvertTo-Json -Compress;exit 2}
finally{
 if($request){$request.Dispose()}
 if($child -and $childStarted){
  [AglitEnrollmentPipe]::CloseChildInput($child)
  $childStopConfirmed=$false
  $left=5000;if($ready){$left=[int][Math]::Max(1,[Math]::Min(5000,([int64]$ready.expiresAt-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())))}
  try{
   if($child.HasExited){$childStopConfirmed=$true}
   elseif($childPeer){$childStopConfirmed=$childPeer.Stop($left)}
   elseif($childBirth -and $child.StartTime.ToUniversalTime().Ticks.ToString() -ceq $childBirth){$cleanupPeer=[AglitEnrollmentPeer]::new([uint32]$child.Id,$ExpectedRuntimeSid,$nativePowerShell);try{$childStopConfirmed=$cleanupPeer.Stop($left)}finally{if($childStopConfirmed){$cleanupPeer.Dispose()}}}
  }catch{$childStopConfirmed=$false}
  if($ReadinessPath -and $ready){try{WriteExclusive ($ReadinessPath+'.child-exit.json') ([pscustomobject]@{kind='aglit-managed-windows-credential-child-exit-v1';requestId=$ready.requestId;pid=$child.Id;creationTicks=$childBirth;exitConfirmed=$childStopConfirmed;exitStatus=$(if($childStopConfirmed){$child.ExitCode}else{$null});checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()})}catch{}}
  [pscustomobject]@{state=$(if($childStopConfirmed){'owned-child-exit-confirmed'}else{'owned-child-exit-unconfirmed'});requestId=$ready.requestId;pid=$child.Id;creationTicks=$childBirth}|ConvertTo-Json -Compress
  if($childStopConfirmed){try{$child.Dispose()}catch{}}
 }elseif($child){$child.Dispose()}
 if($childPeer -and $childStopConfirmed){$childPeer.Dispose()}
 if($pipe){$pipe.Dispose()}
 if($peer){$peer.Dispose()}
 if($inputReader){$inputReader.Dispose()}
}
