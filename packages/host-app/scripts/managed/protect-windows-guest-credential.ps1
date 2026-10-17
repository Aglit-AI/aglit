# Run as the existing controller RuntimeUser, before administrator enrollment.
# Captures an EXISTING assigned guest credential; creates no user, grants or VM.
param(
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9-]{36}$')][string]$VmId,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{16}$')][string]$DeviceId,
 [Parameter(Mandatory=$true)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$GuestSid,
 [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._\\-]{0,127}$')][string]$GuestUser,
 [switch]$ReadPasswordFromPrivateStdin
)
$ErrorActionPreference='Stop';$clear=$null;$secret=$null;$pointer=[IntPtr]::Zero
. (Join-Path $PSScriptRoot 'private-windows-enrollment-file.ps1')
try{
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
 $vm=@(Get-VM -Id ([guid]$VmId));if($vm.Count -ne 1){throw 'Existing original VM required'}
 $hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
 if(!$hardware -or $hardware -ceq '00000000-0000-0000-0000-000000000000'){throw 'Original native host required'}
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($ReadPasswordFromPrivateStdin){$raw=[Console]::In.ReadLine();if(!$raw -or $raw.Length -gt 4096){throw 'Bounded private credential input required'};$secret=New-Object Security.SecureString;$characters=$raw.ToCharArray();try{foreach($character in $characters){$secret.AppendChar($character)};$secret.MakeReadOnly()}finally{[Array]::Clear($characters,0,$characters.Length);$character=[char]0;$raw=$null}}
 else{$secret=Read-Host 'Existing assigned VM account password' -AsSecureString}
 $credential=[Management.Automation.PSCredential]::new($GuestUser,$secret)
 # Actual original VM/SID proof before persisting credentials. No session grants.
 $actual=Invoke-Command -VMId ([guid]$VmId) -Credential $credential -ScriptBlock {[Security.Principal.WindowsIdentity]::GetCurrent().User.Value} -ErrorAction Stop
 if([string]$actual -cne $GuestSid){throw 'Assigned original guest SID does not match'}
 $credential=$null
 $directory=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host\managed-credentials'
 $parent=Split-Path -Parent $directory
 function PrivateDirectory([string]$p){
  if(!(Test-Path -LiteralPath $p)){
   New-Item -ItemType Directory -Path $p|Out-Null
   $acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
   foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
   Set-Acl -LiteralPath $p -AclObject $acl
  }
  $st=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
  if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Existing private controller profile preserved'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Existing private controller access preserved'}}
 }
 PrivateDirectory $parent;PrivateDirectory $directory
 $file=Join-Path $directory ($VmId+'.json');if(Test-Path -LiteralPath $file){throw 'Existing protected credential preserved'}
 $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
 $length=[Runtime.InteropServices.Marshal]::ReadInt32($pointer,-4)
 if($length -lt 2 -or $length -gt 8192){throw 'Bounded assigned credential required'}
 $clear=New-Object byte[] $length;[Runtime.InteropServices.Marshal]::Copy($pointer,$clear,0,$length)
 Add-Type -AssemblyName System.Security
 $entropy=[Text.Encoding]::UTF8.GetBytes($binding+'|'+$VmId+'|'+$DeviceId+'|'+$sid.Value)
 $encrypted=[Security.Cryptography.ProtectedData]::Protect($clear,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 [Array]::Clear($clear,0,$clear.Length);$clear=$null
 $record=[ordered]@{kind='aglit-managed-windows-direct-credential-v1';hostBinding=$binding;runtimeSid=$sid.Value;vmId=$VmId;deviceId=$DeviceId;guestSid=$GuestSid;guestUser=$GuestUser;passwordDpapi=[Convert]::ToBase64String($encrypted)}
 $stream=New-AglitManagedEnrollmentFile $file $sid.Value
 try{$bytes=[Text.Encoding]::UTF8.GetBytes(($record|ConvertTo-Json -Compress));Write-AglitManagedEnrollmentFile $stream $file $sid.Value $bytes}finally{$stream.Dispose()}
 $record.passwordDpapi=$null;[Array]::Clear($encrypted,0,$encrypted.Length)
 [pscustomobject]@{state='existing-credential-protected';credentialFile=$file;credentialSha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant();vmChanged=$false}|ConvertTo-Json -Compress
}catch{throw 'Existing VM credential protection failed; no VM or account changed'}
finally{if($clear){[Array]::Clear($clear,0,$clear.Length)};if($pointer -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)};if($secret){$secret.Dispose()}}
