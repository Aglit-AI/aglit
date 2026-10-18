# Explicit original-VM setup only. Never creates an account, resets a password,
# edits shared administrator keys, or substitutes another VM/runtime identity.
param(
 [Parameter(Mandatory=$true)][string]$PlanFile,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$PlanSha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedHelperSha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$PrivateFileHelperSha256,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$GuestHelperSha256,
 [switch]$ReadPasswordFromPrivateStdin
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$phase='public-plan';$session=$null;$secret=$null;$keyBytes=$null
function Hash([string]$file){(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
function BytesHash([byte[]]$bytes){$h=[Security.Cryptography.SHA256]::Create();try{([BitConverter]::ToString($h.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function File([string]$file,[int64]$maximum){
 if(!$file -or $file -cnotmatch '^[A-Za-z]:\\' -or ![IO.Path]::IsPathRooted($file) -or [IO.Path]::GetFullPath($file) -ine $file){throw 'Canonical path required'}
 $st=Get-Item -LiteralPath $file -Force
 if($st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt $maximum){throw 'Bounded original file required'}
 for($at=Split-Path -Parent $file;$at;$at=Split-Path -Parent $at){$d=Get-Item -LiteralPath $at -Force;if(!$d.PSIsContainer -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical native ancestors required'}}
}
function PrivateDirectory([string]$path,[Security.Principal.SecurityIdentifier]$sid){
 if(!(Test-Path -LiteralPath $path)){
  New-Item -ItemType Directory -Path $path|Out-Null
  $acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}
  Set-Acl -LiteralPath $path -AclObject $acl
 }
 $st=Get-Item -LiteralPath $path -Force;$acl=Get-Acl -LiteralPath $path
 if(!$st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Existing private directory preserved'}
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]));if($rules.Count -ne 2){throw 'Exact private principals required'}
 foreach($who in @($sid.Value,'S-1-5-18')){$r=@($rules|Where-Object {$_.IdentityReference.Value -ceq $who});if($r.Count -ne 1 -or $r[0].AccessControlType -ne 'Allow' -or $r[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl -or $r[0].IsInherited){throw 'Exact private directory access required'}}
}
function Native([string]$exe,[string]$arguments,[int]$timeout=30){
 $child=[Diagnostics.Process]::new();$child.StartInfo=[Diagnostics.ProcessStartInfo]::new($exe,$arguments);$child.StartInfo.UseShellExecute=$false;$child.StartInfo.CreateNoWindow=$true;$child.StartInfo.RedirectStandardOutput=$true;$child.StartInfo.RedirectStandardError=$true
 try{if(!$child.Start()){throw 'Native child unavailable'};$output=$child.StandardOutput.ReadToEndAsync();$errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null);if(!$child.WaitForExit($timeout*1000)){throw 'Native child timed out'};$text=$output.GetAwaiter().GetResult();$null=$errors.GetAwaiter().GetResult();if($child.ExitCode -ne 0 -or $text.Length -gt 65536){throw 'Native child rejected'};return $text}
 finally{if($child.Id -and !$child.HasExited){$child.Kill();$child.WaitForExit(5000)|Out-Null};$child.Dispose()}
}
try{
 if(!$ReadPasswordFromPrivateStdin -or (Hash $PSCommandPath) -cne $ExpectedHelperSha256){throw 'Explicit exact reviewed setup required'}
 File $PlanFile 32768;$planBytes=[IO.File]::ReadAllBytes($PlanFile);if((BytesHash $planBytes) -cne $PlanSha256){throw 'Reviewed plan bytes required'}
 $p=[Text.Encoding]::UTF8.GetString($planBytes).TrimStart([char]0xFEFF)|ConvertFrom-Json
 $names='deviceId,expectedEnrollmentSha256,guestAddress,guestHardwareId,guestHostPublicKey,guestNodePath,guestNodeSha256,guestSid,guestUser,hostAddress,hostHardwareId,kind,previousGuestAddress,publicKeyFingerprint,recoveryKeysSha256,runtimeSid,sshdConfigSha256,sshdExeSha256,sshdServiceAccount,sshdServicePath,transactionId,vmId,vmName'
 if((@($p.PSObject.Properties.Name|Sort-Object)-join ',') -cne $names -or $p.kind -cne 'aglit-managed-existing-windows-ssh-bootstrap-v1'){throw 'Closed public plan required'}
 foreach($property in $p.PSObject.Properties){if($property.Value -isnot [string] -or !$property.Value -or $property.Value.Length -gt 4096 -or $property.Value -match '[\x00-\x1f\x7f]'){throw 'Bounded public strings required'}}
 foreach($name in @('expectedEnrollmentSha256','guestNodeSha256','publicKeyFingerprint','recoveryKeysSha256','sshdConfigSha256','sshdExeSha256')){if($p.$name -cnotmatch '^[a-f0-9]{64}$'){throw 'Explicit source digests required'}}
 foreach($name in @('transactionId','hostHardwareId','vmId','guestHardwareId')){if($p.$name -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'){throw 'Original native identifiers required'}}
 foreach($name in @('runtimeSid','guestSid')){if($p.$name -cnotmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'Original account SIDs required'}}
 foreach($name in @('guestAddress','hostAddress','previousGuestAddress')){$ip=$null;if($p.$name -cnotmatch '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' -or ![Net.IPAddress]::TryParse($p.$name,[ref]$ip) -or $ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or $ip.ToString() -cne $p.$name){throw 'Canonical private IPv4 required'}}
 if($p.deviceId -cnotmatch '^[a-f0-9]{16}$' -or $p.guestUser -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' -or $p.vmName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$' -or $p.guestHostPublicKey -cnotmatch '^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n]*)?$' -or $p.guestNodePath -cnotmatch '^[A-Za-z]:\\' -or ![IO.Path]::IsPathRooted($p.guestNodePath) -or [IO.Path]::GetFullPath($p.guestNodePath) -ine $p.guestNodePath -or [IO.Path]::GetFileName($p.guestNodePath) -ine 'node.exe' -or $p.guestNodePath -match '["<>|?*]'){throw 'Original guest scope required'}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
 if($sid.Value -cne $p.runtimeSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $p.hostHardwareId){throw 'Original physical runtime required'}
 $enrollment='C:\ProgramData\Aglit AI Host Controller\managed\host-vm-enrollment.json';File $enrollment 32768
 if((Hash $enrollment) -cne $p.expectedEnrollmentSha256){throw 'Exact original enrollment required'}
 $e=[IO.File]::ReadAllText($enrollment)|ConvertFrom-Json
 foreach($name in @('deviceId','runtimeSid','vmId','vmName','publicKeyFingerprint')){if($e.$name -cne $p.$name){throw 'Original enrolled scope required'}}
 if($e.transport){throw 'Existing enrolled transport preserved'}
 $vm=Get-VM -Id ([guid]$p.vmId);if($vm.Name -cne $p.vmName -or [string]$vm.State -cne 'Running' -or @((Get-VMNetworkAdapter -VM $vm).IPAddresses) -cnotcontains $p.guestAddress -or @(Get-NetIPAddress -AddressFamily IPv4|ForEach-Object {$_.IPAddress}) -cnotcontains $p.hostAddress){throw 'Original running VM/native adapter required'}
 $constructor=Join-Path $PSScriptRoot 'private-windows-enrollment-file.ps1';File $constructor 65536;$constructorBytes=[IO.File]::ReadAllBytes($constructor);if((BytesHash $constructorBytes) -cne $PrivateFileHelperSha256){throw 'Reviewed native file constructor required'};$constructorCode=[Text.Encoding]::UTF8.GetString($constructorBytes);. ([ScriptBlock]::Create($constructorCode))
 $guestHelper=Join-Path $PSScriptRoot 'bootstrap-existing-windows-guest-ssh-guest.ps1';File $guestHelper 65536;$guestBytes=[IO.File]::ReadAllBytes($guestHelper);if((BytesHash $guestBytes) -cne $GuestHelperSha256){throw 'Reviewed native guest helper required'}
 # The guest script is frozen before any key/config write. Its SHA is recorded in
 # the result; the caller must pin all public sibling bytes before invoking us.
 $guestCode=[Text.Encoding]::UTF8.GetString($guestBytes)
 $phase='original-guest-authentication';$raw=[Console]::In.ReadLine();if(!$raw -or $raw.Length -gt 4096){throw 'Bounded assigned credential required'}
 $secret=New-Object Security.SecureString;$chars=$raw.ToCharArray();try{foreach($c in $chars){$secret.AppendChar($c)};$secret.MakeReadOnly()}finally{[Array]::Clear($chars,0,$chars.Length);$c=[char]0;$raw=$null}
 $credential=[Management.Automation.PSCredential]::new($p.guestUser,$secret);$session=New-PSSession -VMId ([guid]$p.vmId) -Credential $credential -ErrorAction Stop;$credential=$null;$secret.Dispose();$secret=$null
 $preflight=Invoke-Command -Session $session -ScriptBlock {param($code,$plan)&([ScriptBlock]::Create($code)) -Plan $plan -Phase 'preflight'} -ArgumentList $guestCode,$p
 if(!$preflight.originalGuestVerified){throw 'Original guest preflight required'}
 $phase='private-host-key';$base=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host';PrivateDirectory $base $sid;$sshRoot=Join-Path $base 'managed-ssh';PrivateDirectory $sshRoot $sid
 $directory=Join-Path $sshRoot $p.transactionId;if(Test-Path -LiteralPath $directory){throw 'Existing transaction preserved'};PrivateDirectory $directory $sid
 $windows=(Get-CimInstance Win32_OperatingSystem).WindowsDirectory;if($windows -notmatch '^[A-Za-z]:\\Windows$' -or [IO.Path]::GetFullPath($windows) -ine $windows){throw 'Canonical native Windows directory required'};$keygen=Join-Path $windows 'System32\OpenSSH\ssh-keygen.exe';File $keygen 16MB
 $temporary=Join-Path $directory 'generated-key';$null=Native $keygen ('-t ed25519 -N "" -C "aglit-host-'+$p.deviceId+'" -f "'+$temporary+'"')
 File $temporary 16384;$keyBytes=[IO.File]::ReadAllBytes($temporary);$identity=Join-Path $directory 'identity';$stream=New-AglitManagedEnrollmentFile $identity $sid.Value
 try{Write-AglitManagedEnrollmentFile $stream $identity $sid.Value $keyBytes}finally{$stream.Dispose();[Array]::Clear($keyBytes,0,$keyBytes.Length);$keyBytes=$null}
 $derived=(Native $keygen ('-y -f "'+$identity+'"')).Trim();if($derived.Length -gt 256){throw 'Bounded native public identity required'}
 $match=[regex]::Match($derived,('\Assh-ed25519 ([A-Za-z0-9+/=]{1,128})(?: aglit-host-'+$p.deviceId+')?\z'));if(!$match.Success){throw 'Native dedicated public identity required'}
 $public='ssh-ed25519 '+$match.Groups[1].Value
 # Remove only the exact generated transient files after the held private copy.
 Remove-Item -LiteralPath $temporary -Force;Remove-Item -LiteralPath ($temporary+'.pub') -Force
 $alias='aglit-host-'+$p.deviceId;$knownHosts=Join-Path $directory 'known-hosts';$hostKey=($p.guestHostPublicKey -split ' ')[0..1]-join ' ';$bytes=[Text.Encoding]::ASCII.GetBytes($alias+' '+$hostKey+"`n");$stream=New-AglitManagedEnrollmentFile $knownHosts $sid.Value
 try{Write-AglitManagedEnrollmentFile $stream $knownHosts $sid.Value $bytes}finally{$stream.Dispose()}
 $phase='durable-intent';$prepared=Invoke-Command -Session $session -ScriptBlock {param($code,$plan,$key,$constructor,$hash)&([ScriptBlock]::Create($code)) -Plan $plan -Phase 'prepare' -ClientPublicKey $key -PrivateConstructorCode $constructor -PrivateConstructorSha256 $hash} -ArgumentList $guestCode,$p,$public,$constructorCode,$PrivateFileHelperSha256
 if($prepared.configSha256 -cnotmatch '^[a-f0-9]{64}$' -or $prepared.authorizedSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact public preparation required'}
 $intentFile=Join-Path $directory 'transaction.json';$intentRecord=[ordered]@{kind='aglit-original-windows-ssh-host-intent-v1';planSha256=$PlanSha256;plan=$p;entrypointSha256=$ExpectedHelperSha256;guestHelperSha256=$GuestHelperSha256;constructorSha256=$PrivateFileHelperSha256;prepared=$prepared;sshIdentityFile=$identity;sshIdentitySha256=(Hash $identity);sshKnownHostsFile=$knownHosts;sshKnownHostsSha256=(Hash $knownHosts)};$intentBytes=[Text.Encoding]::UTF8.GetBytes(($intentRecord|ConvertTo-Json -Depth 8 -Compress));$intentSha256=BytesHash $intentBytes;$stream=New-AglitManagedEnrollmentFile $intentFile $sid.Value
 try{Write-AglitManagedEnrollmentFile $stream $intentFile $sid.Value $intentBytes}finally{$stream.Dispose()}
 $phase='scoped-guest-setup';$installed=Invoke-Command -Session $session -ScriptBlock {param($code,$plan,$key,$constructor,$hash,$prepared,$planHash)&([ScriptBlock]::Create($code)) -Plan $plan -Phase 'apply' -ClientPublicKey $key -PrivateConstructorCode $constructor -PrivateConstructorSha256 $hash -ExpectedConfigSha256 $prepared.configSha256 -ExpectedAuthorizedSha256 $prepared.authorizedSha256 -PlanSha256 $planHash} -ArgumentList $guestCode,$p,$public,$constructorCode,$PrivateFileHelperSha256,$prepared,$PlanSha256
 if(!$installed.scopedOriginalUserOnly){throw 'Exact guest setup required'}
 $phase='pinned-ssh-proof';$ssh=Join-Path $windows 'System32\OpenSSH\ssh.exe';File $ssh 16MB
 $proofCode="`$ErrorActionPreference='Stop';if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne '"+$p.guestSid+"' -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne '"+$p.guestHardwareId+"' -or (Get-FileHash -LiteralPath '"+$p.guestNodePath.Replace("'","''")+"' -Algorithm SHA256).Hash.ToLowerInvariant() -cne '"+$p.guestNodeSha256+"'){exit 2};[Console]::Out.Write('original-pinned-ssh-ready')"
 $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($proofCode))
 if($knownHosts -match '[\x00-\x1f\x7f"]' -or $knownHosts.Contains('${')){throw 'Literal native known-hosts file required'}
 $knownHostsOption='UserKnownHostsFile="'+$knownHosts.Replace('\','/').Replace('%','%%')+'"';$knownHostsArgument='"'+$knownHostsOption.Replace('"','\"')+'"'
 $proof=Native $ssh ('-F NUL -T -i "'+$identity+'" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile=NUL -o ForwardAgent=no -o ClearAllForwardings=yes -o ProxyCommand=none -o ProxyJump=none -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ConnectTimeout=8 -o HostKeyAlias='+$alias+' -o '+$knownHostsArgument+' '+$p.guestUser+'@'+$p.guestAddress+' powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+$encoded) 30
 if($proof -cne 'original-pinned-ssh-ready'){throw 'Actual pinned original SSH proof required'}
 if((Hash $enrollment) -cne $p.expectedEnrollmentSha256){throw 'Concurrent enrollment preserved'}
 [pscustomobject]@{kind='aglit-managed-existing-windows-ssh-bootstrap-result-v1';state='original-pinned-ssh-ready';deviceId=$p.deviceId;vmId=$p.vmId;runtimeSid=$sid.Value;guestAddress=$p.guestAddress;sshUser=$p.guestUser;sshHostKeyAlias=$alias;sshIdentityFile=$identity;sshIdentitySha256=(Hash $identity);sshKnownHostsFile=$knownHosts;sshKnownHostsSha256=(Hash $knownHosts);hostIntentFile=$intentFile;hostIntentSha256=$intentSha256;guestSetup=$installed;guestConfigSha256=$installed.configSha256;previousGuestConfigSha256=$p.sshdConfigSha256;originalEnrollmentSha256=$p.expectedEnrollmentSha256;guestHelperSha256=$GuestHelperSha256;vmChanged=$false;accountChanged=$false;enrollmentChanged=$false}|ConvertTo-Json -Depth 5 -Compress
}catch{[pscustomobject]@{kind='aglit-managed-existing-windows-ssh-bootstrap-result-v1';state='failed-preserve-owned-attempt';phase=$phase;hostIntentFile=$intentFile;hostIntentSha256=$intentSha256;guestSetup=$installed;automaticRetryAllowed=$false;secretOutput=$false}|ConvertTo-Json -Depth 6 -Compress;exit 1}
finally{if($keyBytes){[Array]::Clear($keyBytes,0,$keyBytes.Length)};if($secret){$secret.Dispose()};if($session){Remove-PSSession -Session $session -ErrorAction SilentlyContinue}}
