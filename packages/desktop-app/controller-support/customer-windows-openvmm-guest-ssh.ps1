$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
# Runs only inside the new guest after the approved Windows installation.
$media=@(Get-Volume|Where-Object {$_.FileSystemLabel -ceq 'AGLIT_OPENVMM' -and $_.DriveLetter})
if($media.Count -ne 1){throw 'Exact disposable guest bootstrap media required'}
$source=$media[0].DriveLetter+':\'
$root='C:\ProgramData\Aglit OpenVMM Development'
New-Item -ItemType Directory -Path $root -Force|Out-Null
Start-Transcript -Path (Join-Path $root 'bootstrap.log') -Append|Out-Null
try{
 $hardware=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()
 $expected=(Get-Content -LiteralPath ($source+'VMID.TXT') -Raw).Trim()
 if($hardware -cne $expected){throw 'Original fresh OpenVMM guest required'}
 Expand-Archive -LiteralPath ($source+'SSH.ZIP') -DestinationPath $root
 $ssh=Join-Path $root 'OpenSSH-Win64';$exe=Join-Path $ssh 'sshd.exe'
 $sig=Get-AuthenticodeSignature -LiteralPath $exe
 if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation'){throw 'Official signed Microsoft OpenSSH required'}
 & (Join-Path $ssh 'install-sshd.ps1')
 if($LASTEXITCODE -and $LASTEXITCODE -ne 0){throw 'Guest OpenSSH installation failed'}
 $config='C:\ProgramData\ssh';New-Item -ItemType Directory -Path $config -Force|Out-Null
 Copy-Item -LiteralPath ($source+'HOSTKEY') -Destination (Join-Path $config 'ssh_host_ed25519_key')
 Copy-Item -LiteralPath ($source+'HOSTKEY.PUB') -Destination (Join-Path $config 'ssh_host_ed25519_key.pub')
 Copy-Item -LiteralPath ($source+'CLIENT.PUB') -Destination (Join-Path $config 'administrators_authorized_keys')
 foreach($file in @('ssh_host_ed25519_key','administrators_authorized_keys')){
  & icacls.exe (Join-Path $config $file) /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F'|Out-Null
  if($LASTEXITCODE -ne 0){throw 'Private guest SSH material required'}
 }
 $settings=@('Port 22','ListenAddress 127.0.0.1','HostKey __PROGRAMDATA__/ssh/ssh_host_ed25519_key','PubkeyAuthentication yes','PasswordAuthentication no','KbdInteractiveAuthentication no','PermitEmptyPasswords no','AllowUsers aglit','AllowTcpForwarding no','AllowAgentForwarding no','X11Forwarding no','AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys','ClientAliveInterval 60','ClientAliveCountMax 3','LogLevel ERROR')
 [IO.File]::WriteAllLines((Join-Path $config 'sshd_config'),$settings,[Text.UTF8Encoding]::new($false))
 & $exe -t;if($LASTEXITCODE -ne 0){throw 'Valid guest SSH configuration required'}
 # Retire only this answer's temporary first-logon credential before transport admission.
 $winlogon='HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
 Set-ItemProperty -LiteralPath $winlogon -Name AutoLogonCount -Value 0 -Type DWord
 Set-ItemProperty -LiteralPath $winlogon -Name AutoAdminLogon -Value '0'
 Remove-ItemProperty -LiteralPath $winlogon -Name DefaultPassword -ErrorAction SilentlyContinue
 # Nobody sits at a mini computer's console. Windows' default plan turns the display off after
 # five minutes and sleeps after fifteen, which would suspend a long setup or an idle agent.
 foreach($timeout in @('monitor-timeout-ac','monitor-timeout-dc','standby-timeout-ac','standby-timeout-dc','hibernate-timeout-ac','hibernate-timeout-dc')){
  & powercfg.exe /change $timeout 0;if($LASTEXITCODE -ne 0 -and $timeout -notlike 'hibernate-*'){throw 'Guest always-on power plan required'}
 }
 # Nobody can answer a Windows Security prompt here either, and every runtime update is a new program
 # path to the firewall. Stop asking when a program first listens. The firewall stays on, inbound stays
 # blocked by default, and no rule is added.
 & netsh.exe advfirewall set allprofiles settings inboundusernotification disable|Out-Null
 if($LASTEXITCODE -ne 0){throw 'Guest firewall prompt setting required'}
 # Keep the development-only relay under the original guest user, including before sign-in.
 $relaySource=$source
 $relay=Join-Path $root 'relay.exe'
 [IO.File]::Copy($relaySource+'RELAY.EXE',$relay,$false)
 [IO.File]::WriteAllText((Join-Path $root 'VMID.TXT'),$hardware)
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $scheduler=New-Object -ComObject Schedule.Service;$scheduler.Connect();$task=$scheduler.NewTask(0)
 $task.Principal.UserId=$sid;$task.Principal.LogonType=2;$task.Principal.RunLevel=0
 $task.Settings.ExecutionTimeLimit='PT0S';$task.Settings.DisallowStartIfOnBatteries=$false;$task.Settings.StopIfGoingOnBatteries=$false
 $trigger=$task.Triggers.Create(8);$trigger.Enabled=$true
 $action=$task.Actions.Create(0);$action.Path=$relay;$action.WorkingDirectory=$root
 $registered=$scheduler.GetFolder('\').RegisterTaskDefinition('Aglit OpenVMM Development Transport',$task,2,$sid,$null,2,$null)
 $registered.Run($null)|Out-Null
 Set-Service sshd -StartupType Automatic;Start-Service sshd
 $tpm=Get-CimInstance -Namespace root/cimv2/security/microsofttpm -ClassName Win32_Tpm
 if(!$tpm -or $tpm.SpecVersion -notmatch '^2\.0' -or !(Confirm-SecureBootUEFI)){throw 'Guest TPM 2.0 and Secure Boot required'}
 @{kind='aglit-openvmm-guest-prepared-v1';vmId=$hardware;guestSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;tpm2=$true;secureBoot=$true}|ConvertTo-Json -Compress|Set-Content -LiteralPath (Join-Path $root 'prepared.json') -Encoding UTF8
}finally{Stop-Transcript|Out-Null}
