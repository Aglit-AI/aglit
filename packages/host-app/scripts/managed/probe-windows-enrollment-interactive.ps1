# Public-only diagnosis under the original interactive user. No credential,
# readiness, attempted record, enrollment, VM change or persistent pipe is made.
param(
 [Parameter(Mandatory=$true)][string]$RegistryPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$RegistrySha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{16}$')][string]$DeviceId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9-]{36}$')][string]$VmId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[A-Fa-f0-9-]{36}$')][string]$ExpectedHostUuid,
 [Parameter(Mandatory=$true)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$ExpectedRuntimeSid,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$HandoffSha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ScopeProbeSha256,
 [ValidateSet('Parent','Scope','Token','Dpapi','Pipe')][string]$Phase='Parent',
 [ValidatePattern('^[a-f0-9]{64}$')][string]$PublicScriptSha256
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$stage='source-custody';$pipe=$null;$publicStageFailed=$false
function HashFile([string]$path){return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()}
function PublicFailure($errorRecord){
 $exception=$errorRecord.Exception;while($exception.InnerException){$exception=$exception.InnerException}
 $name=$exception.GetType().FullName;if($name.Length -gt 128 -or $name -cnotmatch '^[A-Za-z0-9_.+]+$'){$name='NativeException'}
 [pscustomobject]@{kind='aglit-managed-windows-public-preflight-v1';stage=$stage;passed=$false;exceptionType=$name;hresult=$exception.HResult;nativeErrorCode=$(if($exception -is [ComponentModel.Win32Exception]){$exception.NativeErrorCode}else{$null})}|ConvertTo-Json -Compress
}
function RunPublicChild([string]$childPhase){
 $child=$null;$peer=$null;$started=$false;$birth=$null;$exited=$false;$expiry=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+15000
 try{
  $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$nativePowerShell;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
  $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$PSCommandPath+'" -Phase '+$childPhase+' -PublicScriptSha256 '+$selfHash+' -HandoffSha256 '+$HandoffSha256+' -ScopeProbeSha256 '+$ScopeProbeSha256+' -RegistryPath "'+$RegistryPath+'" -RegistrySha256 '+$RegistrySha256+' -DeviceId '+$DeviceId+' -VmId '+$VmId+' -ExpectedHostUuid '+$ExpectedHostUuid+' -ExpectedRuntimeSid '+$ExpectedRuntimeSid
  $child=New-Object Diagnostics.Process;$child.StartInfo=$start;if(!$child.Start()){throw 'Public child unavailable'};$started=$true;$null=$child.Handle;$birth=$child.StartTime.ToUniversalTime().Ticks.ToString()
  $peer=[AglitEnrollmentPeer]::new([uint32]$child.Id,$ExpectedRuntimeSid,$nativePowerShell);if($peer.Birth -cne $birth){throw 'Public child identity changed'}
  [pscustomobject]@{kind='aglit-managed-windows-public-preflight-child-v1';stage=$childPhase;pid=$child.Id;creationTicks=$birth;sourceSha256=$selfHash;expiresAt=$expiry}|ConvertTo-Json -Compress
  [Console]::Out.Flush();[AglitEnrollmentPipe]::CloseChildInput($child)
  $out=[AglitEnrollmentPipe]::Capture($child.StandardOutput);$err=[AglitEnrollmentPipe]::Capture($child.StandardError)
  $left=[int]($expiry-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-5000);if($left -lt 1 -or !$child.WaitForExit($left)){throw 'Public child deadline reached'}
  $exited=$child.HasExited;$left=[int]($expiry-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-5000)
  if($left -lt 1 -or !$out.Wait($left) -or !$err.Wait($left)){throw 'Public child capture unavailable'}
  $proof=$out.Result|ConvertFrom-Json;$keys=@($proof.PSObject.Properties.Name|Sort-Object)-join ','
  if($proof.kind -cne 'aglit-managed-windows-public-preflight-v1' -or ($proof.stage -cne $childPhase -and !($childPhase -ceq 'Dpapi' -and !$proof.passed -and $proof.stage -cin @('DpapiProtect','DpapiUnprotect'))) -or $proof.passed -isnot [bool]){throw 'Closed public child proof required'}
  if($proof.passed){if($keys -cne 'kind,passed,stage' -or $child.ExitCode -ne 0){throw 'Closed public success required'}}else{if($child.ExitCode -ne 2 -or $keys -cne 'exceptionType,hresult,kind,nativeErrorCode,passed,stage' -or $proof.exceptionType -isnot [string] -or $proof.exceptionType -cnotmatch '^[A-Za-z0-9_.+]{1,128}$' -or ($proof.hresult -isnot [int] -and $proof.hresult -isnot [long]) -or $proof.hresult -lt [int]::MinValue -or $proof.hresult -gt [int]::MaxValue -or ($null -ne $proof.nativeErrorCode -and (($proof.nativeErrorCode -isnot [int] -and $proof.nativeErrorCode -isnot [long]) -or $proof.nativeErrorCode -lt 0 -or $proof.nativeErrorCode -gt 65535))){throw 'Closed public failure required'}}
  $proof|ConvertTo-Json -Compress
  if(!$proof.passed){if($childPhase -cnotin @('Dpapi','Pipe')){throw 'Original public prerequisite failed'};$script:publicStageFailed=$true}
  if((HashFile $PSCommandPath) -cne $selfHash){throw 'Public source changed'}
 }finally{
  if($child -and $started){
   [AglitEnrollmentPipe]::CloseChildInput($child);$exited=$false;$left=[int][Math]::Max(1,[Math]::Min(5000,($expiry-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())))
   try{if($child.HasExited){$exited=$true}elseif($peer){$exited=$peer.Stop($left)}elseif($birth -and $child.StartTime.ToUniversalTime().Ticks.ToString() -ceq $birth){$cleanup=[AglitEnrollmentPeer]::new([uint32]$child.Id,$ExpectedRuntimeSid,$nativePowerShell);try{$exited=$cleanup.Stop($left)}finally{if($exited){$cleanup.Dispose()}}}}catch{$exited=$false}
   [pscustomobject]@{kind='aglit-managed-windows-public-preflight-child-exit-v1';stage=$childPhase;pid=$child.Id;creationTicks=$birth;exitConfirmed=$exited;exitStatus=$(if($exited){$child.ExitCode}else{$null})}|ConvertTo-Json -Compress
   if($exited){if($peer){$peer.Dispose()};$child.Dispose()}else{throw 'Public child exit unconfirmed'}
  }elseif($child){$child.Dispose()}
 }
}
try{
 $nativePowerShell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe';$self=[Diagnostics.Process]::GetCurrentProcess()
 if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $ExpectedRuntimeSid -or $self.MainModule.FileName -ine $nativePowerShell -or $RegistryPath -match '["\r\n]' -or $PSCommandPath -match '["\r\n]'){throw 'Original native public scope required'}
 $selfHash=HashFile $PSCommandPath;if($Phase -ne 'Parent' -and (!$PublicScriptSha256 -or $PublicScriptSha256 -cne $selfHash)){throw 'Pinned public child source required'}
 $handoff=Join-Path $PSScriptRoot 'handoff-windows-guest-credential.ps1';$scope=Join-Path $PSScriptRoot 'probe-windows-enrollment-scope.ps1'
 if((HashFile $handoff) -cne $HandoffSha256 -or (HashFile $scope) -cne $ScopeProbeSha256){throw 'Reviewed original public sources required'}
 if($Phase -in @('Parent','Pipe')){
  # Load only the exact reviewed native types, never the handoff script body.
  $tokens=$null;$errors=$null;$ast=[Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText($handoff),[ref]$tokens,[ref]$errors)
  $native=@($ast.FindAll({param($v)$v -is [Management.Automation.Language.StringConstantExpressionAst] -and $v.Value.StartsWith('using System;using System.IO;using System.IO.Pipes;')},$true))
  if($errors.Count -or $native.Count -ne 1){throw 'Reviewed native source required'}
  Add-Type -ReferencedAssemblies 'System','System.Core','System.Web.Extensions' -TypeDefinition $native[0].Value
 }
 if($Phase -eq 'Parent'){
  foreach($childPhase in @('Scope','Token','Dpapi','Pipe')){$stage=$childPhase;RunPublicChild $childPhase}
  $stage='Parent'
 }elseif($Phase -eq 'Scope'){
  $stage='Scope';$proof=& $scope -RegistryPath $RegistryPath -RegistrySha256 $RegistrySha256 -DeviceId $DeviceId -VmId $VmId -ExpectedHostUuid $ExpectedHostUuid -ExpectedRuntimeSid $ExpectedRuntimeSid|ConvertFrom-Json
  if(!$? -or $proof.scopeConfirmed -ne $true){throw 'Original public scope rejected'}
 }elseif($Phase -eq 'Token'){
  $stage='Token';$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if($self.SessionId -lt 1 -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Original interactive administrator required'}
 }elseif($Phase -eq 'Dpapi'){
  $stage='Dpapi';Add-Type -AssemblyName System.Security;$clear=[Text.Encoding]::UTF8.GetBytes('Aglit native enrollment readiness');$encrypted=$null;$round=$null
  try{$stage='DpapiProtect';$encrypted=[Security.Cryptography.ProtectedData]::Protect($clear,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);$stage='DpapiUnprotect';$round=[Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);if([Convert]::ToBase64String($clear) -cne [Convert]::ToBase64String($round)){throw 'Public DPAPI roundtrip failed'};$stage='Dpapi'}finally{foreach($buffer in @($clear,$encrypted,$round)){if($buffer){[Array]::Clear($buffer,0,$buffer.Length)}}}
 }else{
  $stage='Pipe';$acl=New-Object IO.Pipes.PipeSecurity;$sid=New-Object Security.Principal.SecurityIdentifier($ExpectedRuntimeSid);$network=New-Object Security.Principal.SecurityIdentifier('S-1-5-2');$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  $acl.AddAccessRule((New-Object IO.Pipes.PipeAccessRule($network,[IO.Pipes.PipeAccessRights]::FullControl,[Security.AccessControl.AccessControlType]::Deny)))
  $acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($sid,([IO.Pipes.PipeAccessRights]::ReadWrite -bor [IO.Pipes.PipeAccessRights]::Synchronize),[Security.AccessControl.AccessControlType]::Allow))
  # Same native flags, descriptor and wrapping as the reviewed receiver;
  # capture Win32 last-error immediately for this public-only diagnosis.
  Add-Type -TypeDefinition @'
using System;using System.IO;using System.IO.Pipes;using System.Runtime.InteropServices;using System.ComponentModel;using Microsoft.Win32.SafeHandles;
public static class AglitEnrollmentPublicPipeProbe {
 [StructLayout(LayoutKind.Sequential)]struct Attributes{public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateNamedPipe(string name,uint open,uint mode,uint instances,uint output,uint input,uint timeout,ref Attributes attributes);
 public static NamedPipeServerStream Create(string name,byte[] descriptor){var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try{var attrs=new Attributes{Length=Marshal.SizeOf(typeof(Attributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false};var handle=CreateNamedPipe(name,0x40080003,8,1,32768,32768,0,ref attrs);int error=Marshal.GetLastWin32Error();if(handle.IsInvalid){handle.Dispose();throw new Win32Exception(error);}try{return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);}catch{handle.Dispose();throw;}}finally{pin.Free();}}
}
'@
  $pipe=[AglitEnrollmentPublicPipeProbe]::Create(('\\.\pipe\aglit-managed-enrollment-preflight-'+[guid]::NewGuid().ToString()),$acl.GetSecurityDescriptorBinaryForm())
 }
 if($Phase -eq 'Parent' -and $publicStageFailed){[pscustomobject]@{kind='aglit-managed-windows-public-preflight-v1';stage='Parent';passed=$false;exceptionType='PublicPrerequisiteFailure';hresult=0;nativeErrorCode=$null}|ConvertTo-Json -Compress;exit 2}
 [pscustomobject]@{kind='aglit-managed-windows-public-preflight-v1';stage=$stage;passed=$true}|ConvertTo-Json -Compress
}catch{PublicFailure $_;exit 2}finally{if($pipe){$pipe.Dispose()}}
