# Only called inside the already authenticated original VM PSDirect session.
# The public plan is closed/validated by the pinned host entrypoint first.
param(
 [Parameter(Mandatory=$true)]$Plan,
 [Parameter(Mandatory=$true)][ValidateSet('preflight','prepare','apply','rollback')][string]$Phase,
 [string]$ClientPublicKey,
 [string]$PrivateConstructorCode,
 [string]$PrivateConstructorSha256,
 [string]$AppliedConfigSha256,
 [string]$AppliedAuthorizedSha256,
 [string]$ExpectedConfigSha256,
 [string]$ExpectedAuthorizedSha256,
 [string]$PlanSha256,
 [string]$ExpectedIntentSha256
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$p=$Plan
function Hash([string]$file){(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
function BytesHash([byte[]]$bytes){$h=[Security.Cryptography.SHA256]::Create();try{([BitConverter]::ToString($h.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function OriginalFile([string]$file,[int64]$maximum){
 if($file -cnotmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($file) -ine $file){throw 'Canonical drive-local native path required'}
 $st=Get-Item -LiteralPath $file -Force
 if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt $maximum){throw 'Bounded original native file required'}
 for($at=Split-Path -Parent $file;$at;$at=Split-Path -Parent $at){$d=Get-Item -LiteralPath $at -Force;if(!$d.PSIsContainer -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical original native path required'}}
}
function Projection($value,[string[]]$names){$out=[ordered]@{};foreach($name in $names){$out[$name]=@($value.$name|ForEach-Object {[string]$_}|Sort-Object)};return $out}
function RuleSnapshot($rule){
 $out=[ordered]@{rule=(Projection $rule @('Name','InstanceID','PolicyStoreSource','PolicyStoreSourceType','Enabled','Direction','Action','Profile','Platform','EdgeTraversalPolicy','LooseSourceMapping','LocalOnlyMapping','Owner'));port=(Projection ($rule|Get-NetFirewallPortFilter) @('Protocol','LocalPort','RemotePort','DynamicTarget'));address=(Projection ($rule|Get-NetFirewallAddressFilter) @('LocalAddress','RemoteAddress'));application=(Projection ($rule|Get-NetFirewallApplicationFilter) @('Program','Package'));service=(Projection ($rule|Get-NetFirewallServiceFilter) @('Service'));interface=(Projection ($rule|Get-NetFirewallInterfaceFilter) @('InterfaceAlias'));interfaceType=(Projection ($rule|Get-NetFirewallInterfaceTypeFilter) @('InterfaceType'));security=(Projection ($rule|Get-NetFirewallSecurityFilter) @('Authentication','Encryption','OverrideBlockRules','LocalUser','RemoteUser','RemoteMachine'))}
 return ($out|ConvertTo-Json -Depth 8 -Compress)
}
function AssertNativeService {
 $current=Get-CimInstance Win32_Service -Filter "Name='sshd'"
 if($current.PathName -cne $p.sshdServicePath -or $current.StartName -cne $p.sshdServiceAccount -or $current.StartMode -cne 'Auto' -or (Hash $exe) -cne $p.sshdExeSha256){throw 'Existing native SSH service changed'}
}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if($p.deviceId -cnotmatch '^[a-f0-9]{16}$' -or $p.transactionId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'){throw 'Original closed transaction scope required'}
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if($sid.Value -cne $p.guestSid -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $p.guestHardwareId -or (Get-LocalUser -Name $p.guestUser).SID.Value -cne $sid.Value){throw 'Existing original administrator guest user required'}
$windows=(Get-CimInstance Win32_OperatingSystem).WindowsDirectory;if($windows -notmatch '^[A-Za-z]:\\Windows$'){throw 'Canonical native Windows directory required'};$programData=[Environment]::GetFolderPath('CommonApplicationData');$config=Join-Path $programData 'ssh\sshd_config';$recovery=Join-Path $programData 'ssh\aglit_recovery_authorized_keys';$exe=Join-Path $windows 'System32\OpenSSH\sshd.exe';$hostPublic=Join-Path $programData 'ssh\ssh_host_ed25519_key.pub'
foreach($item in @(@($config,100000),@($recovery,65536),@($exe,16MB),@($hostPublic,4096),@($p.guestNodePath,256MB))){OriginalFile $item[0] $item[1]}
$nativeService=Get-CimInstance Win32_Service -Filter "Name='sshd'";$expectedServicePath=$exe+' -E '+(Join-Path $programData 'ssh\logs\aglit-recovery-sshd.log');if($p.sshdServiceAccount -cne 'LocalSystem' -or $p.sshdServicePath -ine $expectedServicePath -or $nativeService.PathName -cne $p.sshdServicePath -or $nativeService.StartName -cne $p.sshdServiceAccount -or $nativeService.StartMode -cne 'Auto' -or (Hash $exe) -cne $p.sshdExeSha256){throw 'Exact existing native SSH service binary/account required'}
if($Phase -ceq 'rollback'){
 if($AppliedConfigSha256 -cnotmatch '^[a-f0-9]{64}$' -or $AppliedAuthorizedSha256 -cnotmatch '^[a-f0-9]{64}$' -or $ExpectedIntentSha256 -cnotmatch '^[a-f0-9]{64}$' -or $PlanSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact durable owned rollback hashes required'}
 $name='aglit-host-'+$p.deviceId+'-'+$p.transactionId;$authorized=Join-Path $programData ('ssh\'+$name+'.authorized_keys');$backup=Join-Path $programData ('ssh\sshd_config.before-'+$name);$retained=Join-Path $programData ('ssh\sshd_config.rolled-back-'+$name);$ruleName='Aglit-Host-'+$p.deviceId+'-'+$p.transactionId;$intent=Join-Path $programData ('ssh\'+$name+'.intent.json')
 OriginalFile $authorized 65536;OriginalFile $intent 65536;$intentAcl=Get-Acl -LiteralPath $intent
 if(!$intentAcl.AreAccessRulesProtected -or $intentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original private intent custody required'}
 foreach($r in $intentAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -ne 'Allow' -or $r.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Original private intent access required'}}
 $intentBytes=[IO.File]::ReadAllBytes($intent);if((BytesHash $intentBytes) -cne $ExpectedIntentSha256){throw 'Frozen owned transaction intent required'};$record=[Text.Encoding]::UTF8.GetString($intentBytes)|ConvertFrom-Json
 foreach($field in @('transactionId','deviceId','vmId','guestSid','guestHardwareId')){if($record.$field -cne $p.$field){throw 'Original transaction identity required'}}
 if($record.kind -cne 'aglit-original-windows-ssh-prepared-intent-v1' -or $record.planSha256 -cne $PlanSha256 -or $record.previousConfigSha256 -cne $p.sshdConfigSha256 -or $record.configSha256 -cne $AppliedConfigSha256 -or $record.authorizedSha256 -cne $AppliedAuthorizedSha256 -or $record.authorizedFile -cne $authorized -or $record.backupFile -cne $backup -or $record.firewallRuleName -cne $ruleName -or $record.servicePath -cne $p.sshdServicePath -or $record.serviceAccount -cne $p.sshdServiceAccount){throw 'Prepared intent binding required'}
 $configHash=Hash $config;$activated=($configHash -ceq $AppliedConfigSha256)
 if(($configHash -cne $p.sshdConfigSha256 -and !$activated) -or (Hash $authorized) -cne $AppliedAuthorizedSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256 -or (Test-Path -LiteralPath $retained)){throw 'Concurrent/unknown rollback state preserved'}
 if($activated){OriginalFile $backup 100000;if((Hash $backup) -cne $p.sshdConfigSha256){throw 'Original frozen backup required'}}elseif((Test-Path -LiteralPath $backup) -or [string](Get-Service sshd).Status -cne 'Stopped'){throw 'Unknown partial setup preserved'}
 $rules=@(Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue);if($rules.Count -ne 1 -or (RuleSnapshot $rules[0]) -cne $record.firewallSnapshot -or (BytesHash ([Text.Encoding]::UTF8.GetBytes($record.firewallSnapshot))) -cne $record.firewallSnapshotSha256){throw 'Exact complete owned firewall snapshot required'}
 AssertNativeService
 if($activated -and [string](Get-Service sshd).Status -cne 'Stopped'){if((Hash $config) -cne $AppliedConfigSha256){throw 'Concurrent service config preserved'};AssertNativeService;Stop-Service -Name sshd -ErrorAction Stop}
 $rules=@(Get-NetFirewallRule -Name $ruleName -ErrorAction Stop);if($rules.Count -ne 1 -or (RuleSnapshot $rules[0]) -cne $record.firewallSnapshot){throw 'Concurrent firewall state preserved'};$rules[0]|Remove-NetFirewallRule
 if($activated){if((Hash $config) -cne $AppliedConfigSha256 -or (Hash $backup) -cne $p.sshdConfigSha256){throw 'Concurrent original config preserved'};[IO.File]::Replace($backup,$config,$retained)}
 if((Hash $config) -cne $p.sshdConfigSha256 -or (Hash $authorized) -cne $AppliedAuthorizedSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256){throw 'Concurrent owned file state preserved'};Remove-Item -LiteralPath $authorized -Force
 return [pscustomobject]@{state='owned-setup-rolled-back';originalConfigSha256=(Hash $config);serviceStopped=([string](Get-Service sshd).Status -ceq 'Stopped');recoveryAuthorizationUnchanged=((Hash $recovery) -ceq $p.recoveryKeysSha256);hostPrivateKeyPreserved=$true;vmChanged=$false;accountChanged=$false}
}
if((Hash $config) -cne $p.sshdConfigSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256 -or (Hash $exe) -cne $p.sshdExeSha256 -or (Hash $p.guestNodePath) -cne $p.guestNodeSha256 -or [IO.File]::ReadAllText($hostPublic).Trim() -cne $p.guestHostPublicKey){throw 'Original source/host-key bytes required'}
$service=Get-Service -Name sshd;if([string]$service.Status -cne 'Stopped' -or [string]$service.StartType -cne 'Automatic'){throw 'Original stopped automatic service required'}
$network=@(Get-NetIPConfiguration|Where-Object {@($_.IPv4Address.IPAddress) -ccontains $p.guestAddress -and @($_.IPv4DefaultGateway.NextHop) -ccontains $p.hostAddress});if($network.Count -ne 1){throw 'Original host-only guest adapter required'}
$identity=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI\app-rsa-key.pem';OriginalFile $identity 65536
$fingerprintCode='const f=require("fs"),c=require("crypto");process.stdout.write(c.createHash("sha256").update(c.createPublicKey(f.readFileSync(process.argv[2])).export({format:"der",type:"spki"})).digest("hex"))'
$saved=$ErrorActionPreference;$ErrorActionPreference='Continue';$fingerprint=$fingerprintCode|& $p.guestNodePath - $identity 2>$null;$exit=$LASTEXITCODE;$ErrorActionPreference=$saved
if($exit -ne 0 -or ($fingerprint -join '') -cne $p.publicKeyFingerprint){throw 'Original AppRSA identity required'}
$originalBytes=[IO.File]::ReadAllBytes($config);$recoveryBytes=[IO.File]::ReadAllBytes($recovery);if((BytesHash $originalBytes) -cne $p.sshdConfigSha256 -or (BytesHash $recoveryBytes) -cne $p.recoveryKeysSha256){throw 'Exact frozen original public bytes required'};$original=[Text.Encoding]::UTF8.GetString($originalBytes)
$lines=@($original -split '\r?\n');$force=@($lines|Where-Object {$_ -match '^ForceCommand '});$listeners=@($lines|Where-Object {$_ -match '^ListenAddress '});$users=@($lines|Where-Object {$_ -match '^AllowUsers '})
if($force.Count -ne 1 -or $listeners.Count -ne 1 -or $listeners[0] -cne ('ListenAddress '+$p.previousGuestAddress) -or $users.Count -ne 1 -or $users[0] -cne ('AllowUsers '+$p.guestUser.ToLowerInvariant()) -or @($lines|Where-Object {$_ -match '^\s*(Match|Include)\s'}).Count){throw 'Existing recovery-only user policy required'}
foreach($required in @('Port 22','PubkeyAuthentication yes','PasswordAuthentication no','AuthenticationMethods publickey','AuthorizedKeysFile __PROGRAMDATA__/ssh/aglit_recovery_authorized_keys','DisableForwarding yes','PermitTTY no')){if(@($lines|Where-Object {$_ -ceq $required}).Count -ne 1){throw 'Existing recovery constraints required'}}
$activeLines=@($lines|Where-Object {$_.Trim() -and !$_.Trim().StartsWith('#')});if($activeLines.Count -ne 11 -or @($lines|Where-Object {$_ -ceq 'HostKey __PROGRAMDATA__/ssh/ssh_host_ed25519_key'}).Count -ne 1){throw 'Only the closed original recovery policy is supported'}
$forced=$force[0].Substring(13);if(!$forced -or $forced.Length -gt 4096 -or $forced -match '[\r\n\x00]' -or $forced.EndsWith('\')){throw 'Existing recovery command required'}
$recoveryLines=@(([Text.Encoding]::UTF8.GetString($recoveryBytes) -split '\r?\n')|Where-Object {$_.Trim() -and !$_.Trim().StartsWith('#')})
if($recoveryLines.Count -ne 1 -or $recoveryLines[0] -notmatch '^restrict,from="[0-9.]+" ssh-ed25519 [A-Za-z0-9+/=]+ aglit-recovery-[a-f0-9]{16}$'){throw 'One unchanged scoped recovery key required'}
$configAcl=Get-Acl -LiteralPath $config
if($configAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Original administrator config owner required'}
foreach($rule in $configAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or ($rule.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18') -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Original public config write custody required'}}
if($Phase -ceq 'preflight'){return [pscustomobject]@{originalGuestVerified=$true;guestSid=$sid.Value;guestHostKeyVerified=$true;recoveryPolicyPreserved=$true;serviceStopped=$true}}
if($ClientPublicKey -cnotmatch '^ssh-ed25519 [A-Za-z0-9+/=]+$' -or !$PrivateConstructorCode -or $PrivateConstructorSha256 -cnotmatch '^[a-f0-9]{64}$' -or (BytesHash ([Text.Encoding]::UTF8.GetBytes($PrivateConstructorCode))) -cne $PrivateConstructorSha256){throw 'Reviewed constructor and dedicated key required'}
$name='aglit-host-'+$p.deviceId+'-'+$p.transactionId
$authorized=Join-Path $programData ('ssh\'+$name+'.authorized_keys');$candidate=Join-Path $programData ('ssh\'+$name+'.config');$backup=Join-Path $programData ('ssh\sshd_config.before-'+$name);$ruleName='Aglit-Host-'+$p.deviceId+'-'+$p.transactionId
foreach($path in @($authorized,$candidate,$backup)){if(Test-Path -LiteralPath $path){throw 'Existing original attempt preserved'}}
if(Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue){throw 'Existing firewall policy preserved'}
# OpenSSH opt_dequote consumes backslash only before a double quote. Keep all
# existing Windows path backslashes; escaping them would change the command.
$forcedOption='command="'+$forced.Replace('"','\"')+'",'
$keyText=$forcedOption+$recoveryLines[0]+"`n"+'restrict,from="'+$p.hostAddress+'" '+$ClientPublicKey+' aglit-host-'+$p.deviceId+"`n"
# The original global ForceCommand and recovery file remain intact. Only this
# exact original user from its physical host sees the new combined key file.
# Existing recovery keys retain that exact command as a per-key restriction.
$next=$original.Replace(('ListenAddress '+$p.previousGuestAddress),('ListenAddress '+$p.guestAddress))+"`r`nMatch User "+$p.guestUser.ToLowerInvariant()+' Address '+$p.hostAddress+"`r`n  AuthorizedKeysFile __PROGRAMDATA__/ssh/"+$name+".authorized_keys`r`n  ForceCommand none`r`nMatch all`r`n"
$nextBytes=[Text.Encoding]::UTF8.GetBytes($next);$nextHash=BytesHash $nextBytes
$authorizedHash=BytesHash ([Text.Encoding]::ASCII.GetBytes($keyText))
$intent=Join-Path $programData ('ssh\'+$name+'.intent.json')
if($Phase -ceq 'prepare'){return [pscustomobject]@{configSha256=$nextHash;authorizedSha256=$authorizedHash;authorizedFile=$authorized;backupFile=$backup;intentFile=$intent;firewallRuleName=$ruleName}}
if($ExpectedConfigSha256 -cne $nextHash -or $ExpectedAuthorizedSha256 -cne $authorizedHash -or $PlanSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact durable prepared plan required'}
. ([ScriptBlock]::Create($PrivateConstructorCode))
$preparedRecord=[ordered]@{kind='aglit-original-windows-ssh-prepared-intent-v1';planSha256=$PlanSha256;transactionId=$p.transactionId;deviceId=$p.deviceId;vmId=$p.vmId;guestSid=$sid.Value;guestHardwareId=$p.guestHardwareId;previousConfigSha256=$p.sshdConfigSha256;configSha256=$nextHash;authorizedSha256=$authorizedHash;authorizedFile=$authorized;backupFile=$backup;firewallRuleName=$ruleName;servicePath=$p.sshdServicePath;serviceAccount=$p.sshdServiceAccount}
$preparedIntent=Join-Path $programData ('ssh\'+$name+'.prepared.json');$bytes=[Text.Encoding]::UTF8.GetBytes(($preparedRecord|ConvertTo-Json -Compress));$stream=New-AglitManagedEnrollmentFile $preparedIntent $sid.Value
try{Write-AglitManagedEnrollmentFile $stream $preparedIntent $sid.Value $bytes}finally{$stream.Dispose()}
$stream=New-AglitManagedEnrollmentFile $authorized $sid.Value
try{Write-AglitManagedEnrollmentFile $stream $authorized $sid.Value ([Text.Encoding]::ASCII.GetBytes($keyText))}finally{$stream.Dispose()}
$stream=[IO.File]::Open($candidate,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{$stream.Write($nextBytes,0,$nextBytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
Set-Acl -LiteralPath $candidate -AclObject $configAcl
if((Hash $candidate) -cne $nextHash){throw 'Candidate public bytes required'}
$saved=$ErrorActionPreference;$ErrorActionPreference='Continue';$null=& $exe -t -f $candidate 2>$null;$exit=$LASTEXITCODE;$effective=@(& $exe -T -f $candidate -C ('user='+$p.guestUser.ToLowerInvariant()+',host=original-owning-host,addr='+$p.hostAddress+',laddr='+$p.guestAddress+',lport=22') 2>$null);$effectiveExit=$LASTEXITCODE;$other=@(& $exe -T -f $candidate -C ('user='+$p.guestUser.ToLowerInvariant()+',host=another-host,addr=192.0.2.1,laddr='+$p.guestAddress+',lport=22') 2>$null);$otherExit=$LASTEXITCODE;$ErrorActionPreference=$saved
foreach($policy in @($effective,$other)){if(@($policy|Where-Object {$_ -match '^listenaddress '}).Count -ne 1){throw 'Exactly one original native listener required'};foreach($required in @('pubkeyauthentication yes','passwordauthentication no','authenticationmethods publickey','authorizedkeyscommand none','trustedusercakeys none','disableforwarding yes','permittty no',('allowusers '+$p.guestUser.ToLowerInvariant()),('listenaddress '+$p.guestAddress+':22'))){if(@($policy|Where-Object {$_ -ceq $required}).Count -ne 1){throw 'Effective native authentication/forwarding policy required'}}}
if($exit -ne 0 -or $effectiveExit -ne 0 -or $otherExit -ne 0 -or $effective -cnotcontains 'forcecommand none' -or $effective -cnotcontains ('authorizedkeysfile __PROGRAMDATA__/ssh/'+$name+'.authorized_keys') -or $other -cnotcontains ('forcecommand '+$forced) -or $other -cnotcontains 'authorizedkeysfile __PROGRAMDATA__/ssh/aglit_recovery_authorized_keys'){throw 'Exact scoped native SSH parser proof required'}
if((Hash $config) -cne $p.sshdConfigSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256 -or [string](Get-Service sshd).Status -cne 'Stopped'){throw 'Concurrent original state preserved'}
AssertNativeService
$rule=New-NetFirewallRule -Name $ruleName -DisplayName 'Aglit host to original VM only' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -LocalAddress $p.guestAddress -RemoteAddress $p.hostAddress -Profile Any
$createdRules=@(Get-NetFirewallRule -Name $ruleName);if($createdRules.Count -ne 1){throw 'Exact created firewall rule required'};$snapshot=RuleSnapshot $createdRules[0];$preparedRecord['firewallSnapshot']=$snapshot;$preparedRecord['firewallSnapshotSha256']=BytesHash ([Text.Encoding]::UTF8.GetBytes($snapshot));$intentBytes=[Text.Encoding]::UTF8.GetBytes(($preparedRecord|ConvertTo-Json -Depth 8 -Compress));$intentHash=BytesHash $intentBytes;$stream=New-AglitManagedEnrollmentFile $intent $sid.Value
try{Write-AglitManagedEnrollmentFile $stream $intent $sid.Value $intentBytes}finally{$stream.Dispose()}
try{
 if((Hash $config) -cne $p.sshdConfigSha256 -or (Hash $recovery) -cne $p.recoveryKeysSha256 -or (Hash $candidate) -cne $nextHash){throw 'Concurrent pre-activation state preserved'}
 AssertNativeService
 [IO.File]::Replace($candidate,$config,$backup)
 if((Hash $config) -cne $nextHash -or (Hash $backup) -cne $p.sshdConfigSha256){throw 'Atomic public policy proof required'}
 $currentRule=@(Get-NetFirewallRule -Name $ruleName);if($currentRule.Count -ne 1 -or (RuleSnapshot $currentRule[0]) -cne $snapshot){throw 'Scoped firewall state changed'}
 AssertNativeService;Start-Service -Name sshd
 if([string](Get-Service sshd).Status -cne 'Running'){throw 'Existing SSH service unavailable'}
 [pscustomobject]@{scopedOriginalUserOnly=$true;configSha256=$nextHash;previousConfigSha256=$p.sshdConfigSha256;backupFile=$backup;authorizedFile=$authorized;authorizedSha256=$authorizedHash;intentFile=$intent;intentSha256=$intentHash;firewallRuleName=$ruleName;firewallSnapshotSha256=$preparedRecord.firewallSnapshotSha256;serviceRunning=$true;serviceStartupUnchanged=$true;recoveryAuthorizationUnchanged=((Hash $recovery) -ceq $p.recoveryKeysSha256);accountChanged=$false;vmChanged=$false}
}catch{[pscustomobject]@{scopedOriginalUserOnly=$false;state='failed-preserve-owned-attempt';configSha256=$nextHash;authorizedSha256=$authorizedHash;intentFile=$intent;intentSha256=$intentHash;automaticRetryAllowed=$false}}
