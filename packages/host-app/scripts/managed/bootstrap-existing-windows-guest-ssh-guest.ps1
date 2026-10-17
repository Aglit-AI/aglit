# Only called inside the already authenticated original VM PSDirect session.
# The public plan is closed/validated by the pinned host entrypoint first.
param(
 [Parameter(Mandatory=$true)]$Plan,
 [Parameter(Mandatory=$true)][ValidateSet('preflight','apply','rollback')][string]$Phase,
 [string]$ClientPublicKey,
 [string]$PrivateConstructorCode,
 [string]$PrivateConstructorSha256,
 [string]$AppliedConfigSha256,
 [string]$AppliedAuthorizedSha256
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$p=$Plan
function Hash([string]$file){(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
function BytesHash([byte[]]$bytes){$h=[Security.Cryptography.SHA256]::Create();try{([BitConverter]::ToString($h.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function OriginalFile([string]$file,[int64]$maximum){
 $st=Get-Item -LiteralPath $file -Force
 if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt $maximum){throw 'Bounded original native file required'}
 for($at=Split-Path -Parent $file;$at;$at=Split-Path -Parent $at){$d=Get-Item -LiteralPath $at -Force;if(!$d.PSIsContainer -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical original native path required'}}
}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if($p.deviceId -cnotmatch '^[a-f0-9]{16}$' -or $p.transactionId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'){throw 'Original closed transaction scope required'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($sid.Value -cne $p.guestSid -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $p.guestHardwareId -or (Get-LocalUser -Name $p.guestUser).SID.Value -cne $sid.Value){throw 'Existing original administrator guest user required'}
$config=Join-Path $env:ProgramData 'ssh\sshd_config';$recovery=Join-Path $env:ProgramData 'ssh\aglit_recovery_authorized_keys';$exe=Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe';$hostPublic=Join-Path $env:ProgramData 'ssh\ssh_host_ed25519_key.pub'
foreach($item in @(@($config,100000),@($recovery,65536),@($exe,16MB),@($hostPublic,4096),@($p.guestNodePath,256MB))){OriginalFile $item[0] $item[1]}
if($Phase -ceq 'rollback'){
 if($AppliedConfigSha256 -cnotmatch '^[a-f0-9]{64}$' -or $AppliedAuthorizedSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact owned rollback hashes required'}
 $name='aglit-host-'+$p.deviceId+'-'+$p.transactionId;$authorized=Join-Path $env:ProgramData ('ssh\'+$name+'.authorized_keys');$backup=Join-Path $env:ProgramData ('ssh\sshd_config.before-'+$name);$retained=Join-Path $env:ProgramData ('ssh\sshd_config.rolled-back-'+$name);$ruleName='Aglit-Host-'+$p.deviceId
 OriginalFile $authorized 65536;OriginalFile $backup 100000
 if((Hash $config) -cne $AppliedConfigSha256 -or (Hash $authorized) -cne $AppliedAuthorizedSha256 -or (Hash $backup) -cne $p.sshdConfigSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256 -or (Test-Path -LiteralPath $retained)){throw 'Concurrent/unknown rollback state preserved'}
 $rule=Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
 if($rule){$port=$rule|Get-NetFirewallPortFilter;$address=$rule|Get-NetFirewallAddressFilter;if([string]$rule.Direction -cne 'Inbound' -or [string]$rule.Action -cne 'Allow' -or [string]$port.Protocol -cne 'TCP' -or [string]$port.LocalPort -cne '22' -or (@($address.LocalAddress)-join ',') -cne $p.guestAddress -or (@($address.RemoteAddress)-join ',') -cne $p.hostAddress){throw 'Unknown firewall policy preserved'}}
 if([string](Get-Service sshd).StartType -cne 'Automatic'){throw 'Changed original service preserved'}
 if([string](Get-Service sshd).Status -cne 'Stopped'){Stop-Service -Name sshd -ErrorAction Stop}
 if($rule){$rule|Remove-NetFirewallRule}
 if((Hash $config) -cne $AppliedConfigSha256){throw 'Concurrent config preserved'}
 [IO.File]::Replace($backup,$config,$retained)
 if((Hash $config) -cne $p.sshdConfigSha256){throw 'Original policy restoration unconfirmed'}
 Remove-Item -LiteralPath $authorized -Force
 return [pscustomobject]@{state='owned-setup-rolled-back';originalConfigSha256=(Hash $config);serviceStopped=([string](Get-Service sshd).Status -ceq 'Stopped');recoveryAuthorizationUnchanged=((Hash $recovery) -ceq $p.recoveryKeysSha256);hostPrivateKeyPreserved=$true;vmChanged=$false;accountChanged=$false}
}
if((Hash $config) -cne $p.sshdConfigSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256 -or (Hash $exe) -cne $p.sshdExeSha256 -or (Hash $p.guestNodePath) -cne $p.guestNodeSha256 -or [IO.File]::ReadAllText($hostPublic).Trim() -cne $p.guestHostPublicKey){throw 'Original source/host-key bytes required'}
$service=Get-Service -Name sshd;if([string]$service.Status -cne 'Stopped' -or [string]$service.StartType -cne 'Automatic'){throw 'Original stopped automatic service required'}
$network=@(Get-NetIPConfiguration|Where-Object {@($_.IPv4Address.IPAddress) -ccontains $p.guestAddress -and @($_.IPv4DefaultGateway.NextHop) -ccontains $p.hostAddress});if($network.Count -ne 1){throw 'Original host-only guest adapter required'}
$identity=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI\app-rsa-key.pem';OriginalFile $identity 65536
$fingerprintCode='const f=require("fs"),c=require("crypto");process.stdout.write(c.createHash("sha256").update(c.createPublicKey(f.readFileSync(process.argv[2])).export({format:"der",type:"spki"})).digest("hex"))'
$saved=$ErrorActionPreference;$ErrorActionPreference='Continue';$fingerprint=$fingerprintCode|& $p.guestNodePath - $identity 2>$null;$exit=$LASTEXITCODE;$ErrorActionPreference=$saved
if($exit -ne 0 -or ($fingerprint -join '') -cne $p.publicKeyFingerprint){throw 'Original AppRSA identity required'}
$originalBytes=[IO.File]::ReadAllBytes($config);$original=[Text.Encoding]::UTF8.GetString($originalBytes)
$lines=[IO.File]::ReadAllLines($config);$force=@($lines|Where-Object {$_ -match '^ForceCommand '});$listeners=@($lines|Where-Object {$_ -match '^ListenAddress '});$users=@($lines|Where-Object {$_ -match '^AllowUsers '})
if($force.Count -ne 1 -or $listeners.Count -ne 1 -or $listeners[0] -cne ('ListenAddress '+$p.previousGuestAddress) -or $users.Count -ne 1 -or $users[0] -cne ('AllowUsers '+$p.guestUser.ToLowerInvariant()) -or @($lines|Where-Object {$_ -match '^\s*(Match|Include)\s'}).Count){throw 'Existing recovery-only user policy required'}
foreach($required in @('Port 22','PubkeyAuthentication yes','PasswordAuthentication no','AuthenticationMethods publickey','AuthorizedKeysFile __PROGRAMDATA__/ssh/aglit_recovery_authorized_keys','DisableForwarding yes','PermitTTY no')){if(@($lines|Where-Object {$_ -ceq $required}).Count -ne 1){throw 'Existing recovery constraints required'}}
$forced=$force[0].Substring(13);if(!$forced -or $forced.Length -gt 4096 -or $forced -match '[\r\n\x00]'){throw 'Existing recovery command required'}
$recoveryLines=@([IO.File]::ReadAllLines($recovery)|Where-Object {$_.Trim() -and !$_.Trim().StartsWith('#')})
if($recoveryLines.Count -ne 1 -or $recoveryLines[0] -notmatch '^restrict,from="[0-9.]+" ssh-ed25519 [A-Za-z0-9+/=]+ aglit-recovery-[a-f0-9]{16}$'){throw 'One unchanged scoped recovery key required'}
$configAcl=Get-Acl -LiteralPath $config
if($configAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Original administrator config owner required'}
foreach($rule in $configAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or ($rule.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18') -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Original public config write custody required'}}
if($Phase -ceq 'preflight'){return [pscustomobject]@{originalGuestVerified=$true;guestSid=$sid.Value;guestHostKeyVerified=$true;recoveryPolicyPreserved=$true;serviceStopped=$true}}
if($ClientPublicKey -cnotmatch '^ssh-ed25519 [A-Za-z0-9+/=]+$' -or !$PrivateConstructorCode -or $PrivateConstructorSha256 -cnotmatch '^[a-f0-9]{64}$' -or (BytesHash ([Text.Encoding]::UTF8.GetBytes($PrivateConstructorCode))) -cne $PrivateConstructorSha256){throw 'Reviewed constructor and dedicated key required'}
. ([ScriptBlock]::Create($PrivateConstructorCode))
$name='aglit-host-'+$p.deviceId+'-'+$p.transactionId
$authorized=Join-Path $env:ProgramData ('ssh\'+$name+'.authorized_keys');$candidate=Join-Path $env:ProgramData ('ssh\'+$name+'.config');$backup=Join-Path $env:ProgramData ('ssh\sshd_config.before-'+$name);$ruleName='Aglit-Host-'+$p.deviceId
foreach($path in @($authorized,$candidate,$backup)){if(Test-Path -LiteralPath $path){throw 'Existing original attempt preserved'}}
if(Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue){throw 'Existing firewall policy preserved'}
# OpenSSH opt_dequote consumes backslash only before a double quote. Keep all
# existing Windows path backslashes; escaping them would change the command.
$forcedOption='command="'+$forced.Replace('"','\"')+'",'
$keyText=$forcedOption+$recoveryLines[0]+"`n"+'restrict,from="'+$p.hostAddress+'" '+$ClientPublicKey+' aglit-host-'+$p.deviceId+"`n"
$stream=New-AglitManagedEnrollmentFile $authorized $sid.Value
try{Write-AglitManagedEnrollmentFile $stream $authorized $sid.Value ([Text.Encoding]::ASCII.GetBytes($keyText))}finally{$stream.Dispose()}
# The original global ForceCommand and recovery file remain intact. Only this
# exact original user from its physical host sees the new combined key file.
# Existing recovery keys retain that exact command as a per-key restriction.
$next=$original.Replace(('ListenAddress '+$p.previousGuestAddress),('ListenAddress '+$p.guestAddress))+"`r`nMatch User "+$p.guestUser.ToLowerInvariant()+' Address '+$p.hostAddress+"`r`n  AuthorizedKeysFile __PROGRAMDATA__/ssh/"+$name+".authorized_keys`r`n  ForceCommand none`r`nMatch all`r`n"
$nextBytes=[Text.Encoding]::UTF8.GetBytes($next);$nextHash=BytesHash $nextBytes
$stream=[IO.File]::Open($candidate,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{$stream.Write($nextBytes,0,$nextBytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
Set-Acl -LiteralPath $candidate -AclObject $configAcl
if((Hash $candidate) -cne $nextHash){throw 'Candidate public bytes required'}
$saved=$ErrorActionPreference;$ErrorActionPreference='Continue';$null=& $exe -t -f $candidate 2>$null;$exit=$LASTEXITCODE;$effective=@(& $exe -T -f $candidate -C ('user='+$p.guestUser.ToLowerInvariant()+',host=original-owning-host,addr='+$p.hostAddress+',laddr='+$p.guestAddress+',lport=22') 2>$null);$effectiveExit=$LASTEXITCODE;$other=@(& $exe -T -f $candidate -C ('user='+$p.guestUser.ToLowerInvariant()+',host=another-host,addr=192.0.2.1,laddr='+$p.guestAddress+',lport=22') 2>$null);$otherExit=$LASTEXITCODE;$ErrorActionPreference=$saved
if($exit -ne 0 -or $effectiveExit -ne 0 -or $otherExit -ne 0 -or $effective -cnotcontains 'forcecommand none' -or $effective -cnotcontains ('authorizedkeysfile __PROGRAMDATA__/ssh/'+$name+'.authorized_keys') -or $other -cnotcontains ('forcecommand '+$forced) -or $other -cnotcontains 'authorizedkeysfile __PROGRAMDATA__/ssh/aglit_recovery_authorized_keys'){throw 'Exact scoped native SSH parser proof required'}
if((Hash $config) -cne $p.sshdConfigSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256 -or [string](Get-Service sshd).Status -cne 'Stopped'){throw 'Concurrent original state preserved'}
[IO.File]::Replace($candidate,$config,$backup)
if((Hash $config) -cne $nextHash -or (Hash $backup) -cne $p.sshdConfigSha256){throw 'Atomic public policy proof required'}
New-NetFirewallRule -Name $ruleName -DisplayName 'Aglit host to original VM only' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -LocalAddress $p.guestAddress -RemoteAddress $p.hostAddress -Profile Any|Out-Null
Start-Service -Name sshd
if([string](Get-Service sshd).Status -cne 'Running'){throw 'Existing SSH service unavailable'}
[pscustomobject]@{scopedOriginalUserOnly=$true;configSha256=$nextHash;previousConfigSha256=$p.sshdConfigSha256;backupFile=$backup;authorizedFile=$authorized;authorizedSha256=(Hash $authorized);firewallRuleName=$ruleName;serviceRunning=$true;serviceStartupUnchanged=$true;recoveryAuthorizationUnchanged=((Hash $recovery) -ceq $p.recoveryKeysSha256);accountChanged=$false;vmChanged=$false}
