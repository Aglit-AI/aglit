# Invoked by setup-managed-recovery-ssh.py through authenticated operator SSH.
# Input stays on stdin; the guest credential is never a command-line argument.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$config = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($config.targetDeviceId -notmatch '^[a-f0-9]{16}$' -or
    $config.managerDeviceId -notmatch '^[a-f0-9]{16}$' -or
    $config.targetDeviceId -eq $config.managerDeviceId -or
    $config.runtimeUser -notmatch '^[A-Za-z0-9_-]+$' -or
    $config.publicKeyFingerprint -notmatch '^[a-f0-9]{64}$' -or
    $config.managerPublicKey -notmatch '^ssh-ed25519 [A-Za-z0-9+/=]+ aglit-recovery-[a-f0-9]{16}$') {
  throw 'Invalid registered recovery scope.'
}
$vm = Get-VM -Name $config.vmName -ErrorAction Stop
if ($vm.State -ne 'Running') { throw 'Target VM must already be running.' }
$guestPassword = ConvertTo-SecureString $config.guestPassword -AsPlainText -Force
$credential = [pscredential]::new($config.guestUser, $guestPassword)
$config.PSObject.Properties.Remove('guestPassword')
$guest = Invoke-Command -VMId $vm.Id -Credential $credential -ArgumentList $config -ScriptBlock {
  param($config)
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $runtimeHome = Join-Path C:\Users $config.runtimeUser
  $runtimeKey = Join-Path $runtimeHome 'AppData\Roaming\Aglit AI\app-rsa-key.pem'
  $node = Join-Path $runtimeHome 'Apps\Aglit AI Prod\resources\app.asar.unpacked\dist-electron\runtime\node.exe'
  if (-not (Get-LocalUser -Name $config.runtimeUser).Enabled -or -not (Test-Path $runtimeKey) -or -not (Test-Path $node)) {
    throw 'Enabled runtime user, installed identity, and bundled Node are required.'
  }
  # Verify the selected runtime before installing a service, keys, or a grant.
  $fingerprintCode = 'const fs=require("fs"),c=require("crypto");console.log(c.createHash("sha256").update(c.createPublicKey(fs.readFileSync(process.argv[2])).export({format:"der",type:"spki"})).digest("hex"))'
  $fingerprint = $fingerprintCode | & $node - $runtimeKey
  if ($LASTEXITCODE -ne 0 -or $fingerprint.Trim() -cne $config.publicKeyFingerprint) { throw 'Target runtime identity mismatch.' }
  $grantRoot = Join-Path $runtimeHome ('.aglit-ai\managed-recovery\' + $config.managerDeviceId)
  $grantFile = Join-Path $grantRoot 'grant.json'
  $existing = $null
  if (Test-Path $grantFile) {
    $existing = Get-Content $grantFile -Raw | ConvertFrom-Json
    if (-not $config.resume -or $existing.targetDeviceId -cne $config.targetDeviceId -or
        $existing.managerDeviceId -cne $config.managerDeviceId -or ($existing.revoked -and -not $config.revoke) -or
        $existing.runtimeKeyPath -cne $runtimeKey -or $existing.publicKeyFingerprint -cne $config.publicKeyFingerprint) {
      throw 'Existing recovery grant requires an exact explicit resume.'
    }
    if (-not $config.preflight) {
      $authorized = Join-Path $env:ProgramData 'ssh\aglit_recovery_authorized_keys'
      $matching = @(Get-Content $authorized | Where-Object {$_.EndsWith(' ' + $config.managerPublicKey)})
      if ($matching.Count -ne 1) { throw 'Existing manager public key differs; refusing resume.' }
    }
  }
  if ((Get-Service sshd -ErrorAction SilentlyContinue) -and -not $existing) {
    throw 'Existing guest SSH service requires explicit integration; refusing to replace its policy.'
  }
  $route = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1
  $address = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.InterfaceIndex |
    Where-Object {$_.IPAddress -notlike '169.254.*'} | Select-Object -First 1
  if (-not $address -or $route.NextHop -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'An explicit guest/host transport is required.' }
  if ($config.preflight) {
    return @{success=$true; preflight=$true; guestIp=$address.IPAddress; hostIp=$route.NextHop; runtimeUser=$config.runtimeUser}
  }
  if ($config.revoke) {
    if (-not $existing) { throw 'An existing exact grant is required for revocation.' }
    $existing.revoked = $true
    $existing | ConvertTo-Json | Set-Content -LiteralPath $grantFile -Encoding ascii
    $authorized = Join-Path $env:ProgramData 'ssh\aglit_recovery_authorized_keys'
    $remaining = @(Get-Content $authorized | Where-Object {-not $_.EndsWith(' ' + $config.managerPublicKey)})
    [IO.File]::WriteAllText($authorized, ($remaining -join "`n") + "`n", [Text.Encoding]::ASCII)
    return @{success=$true; revoked=$true; guestIp=$address.IPAddress; hostIp=$route.NextHop}
  }
  $capability = Get-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0'
  if ($capability.State -ne 'Installed') {
    $installed = Add-WindowsCapability -Online -Name $capability.Name
    if ($installed.RestartNeeded) { throw 'OpenSSH install requires a guest restart; existing runtime preserved.' }
  }
  $sshd = Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe'
  $keygen = Join-Path $env:WINDIR 'System32\OpenSSH\ssh-keygen.exe'
  if (-not (Test-Path $sshd)) { throw 'OpenSSH Server installation did not provide sshd.' }
  New-Item -ItemType Directory -Path $grantRoot -Force | Out-Null
  & icacls.exe $grantRoot /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' "$($config.runtimeUser):(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to secure the recovery grant directory.' }
  $handler = Join-Path $grantRoot 'command.cjs'
  [IO.File]::WriteAllBytes($handler, [Convert]::FromBase64String($config.handlerBase64))
  # Keep a stable Node path independent of subsequent app bundle swaps.
  $recoveryNode = Join-Path $grantRoot 'node.exe'
  if (-not (Test-Path $recoveryNode)) { Copy-Item -LiteralPath $node -Destination $recoveryNode }
  @{platform='win'; targetDeviceId=$config.targetDeviceId; managerDeviceId=$config.managerDeviceId;
    publicKeyFingerprint=$config.publicKeyFingerprint; runtimeKeyPath=$runtimeKey;
    allowRepair=($config.allowRepair -eq $true -or ($existing -and $existing.allowRepair)); revoked=$false;
    authorizationSource='explicit authenticated operator provisioning'} |
    ConvertTo-Json | Set-Content -LiteralPath $grantFile -Encoding ascii
  $sshRoot = Join-Path $env:ProgramData ssh
  New-Item -ItemType Directory -Path $sshRoot -Force | Out-Null
  & icacls.exe $sshRoot /inheritance:r /remove:g 'Users' 'Authenticated Users' /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' 'Authenticated Users:(OI)(CI)RX' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to secure SSH service directory.' }
  $logs = Join-Path $sshRoot logs
  New-Item -ItemType Directory -Path $logs -Force | Out-Null
  & icacls.exe $logs /inheritance:r /remove:g 'Users' 'Authenticated Users' /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to secure SSH service logs.' }
  & $keygen -A
  if ($LASTEXITCODE -ne 0) { throw 'Guest host-key generation failed.' }
  $hostPrivateKey = Join-Path $sshRoot 'ssh_host_ed25519_key'
  & icacls.exe $hostPrivateKey /setowner 'Administrators' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to set guest SSH host identity owner.' }
  & icacls.exe $hostPrivateKey /inheritance:r /remove:g $env:USERNAME 'Users' 'Authenticated Users' /grant:r 'SYSTEM:F' 'Administrators:F' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to secure guest SSH host identity.' }
  $authorized = Join-Path $sshRoot 'aglit_recovery_authorized_keys'
  # The service's ForceCommand applies even to admin users; no administrator-key bypass.
  ('restrict,from="' + $route.NextHop + '" ' + $config.managerPublicKey) |
    Set-Content -LiteralPath $authorized -Encoding ascii
  & icacls.exe $authorized /inheritance:r /grant:r 'SYSTEM:F' 'Administrators:F' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to secure guest authorization.' }
  $sshdConfig = Join-Path $sshRoot 'sshd_config'
  if ((Test-Path $sshdConfig) -and -not $existing) { Copy-Item $sshdConfig ($sshdConfig + '.before-aglit-recovery') }
  @"
Port 22
ListenAddress $($address.IPAddress)
HostKey __PROGRAMDATA__/ssh/ssh_host_ed25519_key
PubkeyAuthentication yes
PasswordAuthentication no
AuthenticationMethods publickey
AllowUsers $($config.runtimeUser.ToLowerInvariant())
AuthorizedKeysFile __PROGRAMDATA__/ssh/aglit_recovery_authorized_keys
DisableForwarding yes
PermitTTY no
ForceCommand `"$recoveryNode`" `"$handler`"
"@ | Set-Content -LiteralPath $sshdConfig -Encoding ascii
  & $sshd -t -f $sshdConfig
  if ($LASTEXITCODE -ne 0) { throw 'Recovery SSH configuration validation failed; service was not started.' }
  # OpenSSH installation can add a broad rule; replace that new rule with host-only ingress.
  Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue | Disable-NetFirewallRule | Out-Null
  if (-not (Get-NetFirewallRule -Name ('Aglit-Recovery-' + $config.targetDeviceId) -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name ('Aglit-Recovery-' + $config.targetDeviceId) -DisplayName 'Aglit managed recovery from owning host' `
      -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -LocalAddress $address.IPAddress -RemoteAddress $route.NextHop | Out-Null
  }
  Set-Service sshd -StartupType Automatic
  # Keep startup failures inspectable even on images with stale ETW provider registration.
  & sc.exe config sshd binPath= "$sshd -E $(Join-Path $logs 'aglit-recovery-sshd.log')" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to configure recovery SSH service logging.' }
  Start-Service sshd
  return @{success=$true; guestIp=$address.IPAddress; hostIp=$route.NextHop;
    hostKey=(Get-Content (Join-Path $sshRoot 'ssh_host_ed25519_key.pub') -Raw).Trim(); runtimeUser=$config.runtimeUser}
}
if (-not $guest.success) { throw 'Guest recovery setup did not return success.' }
if (-not $config.preflight) {
  $hostKeys = Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'
  if (-not (Test-Path $hostKeys)) { throw 'Existing managed host SSH authorization is required.' }
  if ($config.revoke) {
    $remaining = @(Get-Content $hostKeys | Where-Object {-not $_.EndsWith(' ' + $config.managerPublicKey)})
    [IO.File]::WriteAllText($hostKeys, ($remaining -join "`n") + "`n", [Text.Encoding]::ASCII)
  } else {
    $forwarding = 'restrict,port-forwarding,permitopen="' + $guest.guestIp + ':22",command="cmd.exe /c exit 126" ' + $config.managerPublicKey
    if (-not ((Get-Content $hostKeys) -contains $forwarding)) { Add-Content -LiteralPath $hostKeys -Value $forwarding -Encoding ascii }
  }
}
$guest | ConvertTo-Json -Compress
