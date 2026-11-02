param(
  [string]$HostUser = 'aglit',
  [string]$WifiProfileName = 'Aglit Labs Device Farm',
  [string]$AuthorizedPublicKey = '',
  [string]$AuthorizedPublicKeyBase64 = ''
)

$ErrorActionPreference = 'Stop'

function Invoke-Native {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
  )

  & $FilePath @Arguments | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Native command failed ($LASTEXITCODE): $FilePath $($Arguments -join ' ')"
  }
}

function Ensure-Directory {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
  }
}

function Add-AuthorizedKeyLine {
  param(
    [string]$Path,
    [string]$PublicKey
  )

  if ([string]::IsNullOrWhiteSpace($PublicKey)) {
    return $false
  }

  $normalizedKey = $PublicKey.Trim()
  $existing = if (Test-Path -LiteralPath $Path) {
    @(Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue | ForEach-Object { [string]$_ })
  } else {
    @()
  }

  if ($existing | Where-Object { $_.Trim() -eq $normalizedKey }) {
    return $false
  }

  Add-Content -LiteralPath $Path -Value $normalizedKey -Encoding ascii
  return $true
}

function Set-StrictFileAcl {
  param(
    [string]$Path,
    [string[]]$Grants
  )

  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    New-Item -ItemType File -Path $Path -Force | Out-Null
  }
  Invoke-Native icacls.exe $Path '/inheritance:r'
  foreach ($grant in $Grants) {
    Invoke-Native icacls.exe $Path '/grant:r' $grant
  }
}

function Set-StrictDirectoryAcl {
  param(
    [string]$Path,
    [string[]]$Grants
  )

  Ensure-Directory -Path $Path
  Invoke-Native icacls.exe $Path '/inheritance:r'
  foreach ($grant in $Grants) {
    Invoke-Native icacls.exe $Path '/grant:r' $grant
  }
}

$sshRoot = 'C:\ProgramData\ssh'
$sshLogs = Join-Path $sshRoot 'logs'
$userProfile = Join-Path 'C:\Users' $HostUser
$userSshDir = Join-Path $userProfile '.ssh'
$userAuthorizedKeys = Join-Path $userSshDir 'authorized_keys'
$adminAuthorizedKeys = Join-Path $sshRoot 'administrators_authorized_keys'

if ([string]::IsNullOrWhiteSpace($AuthorizedPublicKey) -and -not [string]::IsNullOrWhiteSpace($AuthorizedPublicKeyBase64)) {
  $AuthorizedPublicKey = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($AuthorizedPublicKeyBase64))
}

Ensure-Directory -Path $sshRoot
Ensure-Directory -Path $sshLogs
Ensure-Directory -Path $userSshDir

# Windows OpenSSH is strict about both key-file ACLs and ProgramData\ssh ACLs.
Set-StrictDirectoryAcl -Path $sshRoot -Grants @('SYSTEM:(OI)(CI)F', 'Administrators:(OI)(CI)F', 'Authenticated Users:(OI)(CI)RX')
Set-StrictDirectoryAcl -Path $sshLogs -Grants @('SYSTEM:(OI)(CI)F', 'Administrators:(OI)(CI)F', 'Authenticated Users:(OI)(CI)RX')

$keyAddedToUser = Add-AuthorizedKeyLine -Path $userAuthorizedKeys -PublicKey $AuthorizedPublicKey
$keyAddedToAdmin = Add-AuthorizedKeyLine -Path $adminAuthorizedKeys -PublicKey $AuthorizedPublicKey

Set-StrictFileAcl -Path $userAuthorizedKeys -Grants @("${HostUser}:F", 'SYSTEM:F', 'Administrators:F')
Set-StrictFileAcl -Path $adminAuthorizedKeys -Grants @('SYSTEM:F', 'Administrators:F')

Set-Service -Name sshd -StartupType Automatic
try {
  Invoke-Native sc.exe failure sshd 'reset=' '60' 'actions=' 'restart/1000/restart/5000/restart/15000'
  Invoke-Native sc.exe failureflag sshd 1
} catch {
  Write-Warning "Unable to set sshd recovery actions: $($_.Exception.Message)"
}

$sshd = Get-Service -Name sshd -ErrorAction Stop
if ($sshd.Status -ne 'Running') {
  Start-Service -Name sshd
}

try {
  Set-Service -Name Tailscale -StartupType Automatic -ErrorAction SilentlyContinue
  Invoke-Native sc.exe failure Tailscale 'reset=' '60' 'actions=' 'restart/1000/restart/5000/restart/15000'
  Invoke-Native sc.exe failureflag Tailscale 1
  $tailscale = Get-Service -Name Tailscale -ErrorAction SilentlyContinue
  if ($tailscale -and $tailscale.Status -ne 'Running') {
    Start-Service -Name Tailscale -ErrorAction SilentlyContinue
  }
} catch {}

# Windows OpenSSH installs a Private-profile rule that accepts TCP/22 from any
# address. Keep SSH available through Tailscale, including during deploys, then
# block the physical ingress paths before disabling that default rule.
$tailscaleAdapter = Get-NetAdapter -Name 'Tailscale' -ErrorAction Stop
if ($tailscaleAdapter.Status -ne 'Up' -or -not @(
  Get-NetIPAddress -InterfaceAlias 'Tailscale' -AddressFamily IPv4 -ErrorAction Stop |
    Where-Object { $_.IPAddress -like '100.*' -and $_.AddressState -eq 'Preferred' }
).Count) {
  throw 'Tailscale must have an active tailnet address before SSH firewall hardening.'
}

$physicalAliases = @(Get-NetAdapter -Physical -ErrorAction Stop |
  Where-Object { $_.Name -ne 'Tailscale' } |
  ForEach-Object { $_.Name })
if (-not $physicalAliases.Count) {
  throw 'No physical adapter was found for the SSH ingress block.'
}

$tailnetSources = @('TAILNET_IP/10', 'fd7a:115c:a1e0::/48')
$tailscaleRule = Get-NetFirewallRule -Name 'Aglit-SSH-Tailscale-Only' -ErrorAction SilentlyContinue
if ($tailscaleRule) {
  Set-NetFirewallRule -Name 'Aglit-SSH-Tailscale-Only' -Enabled True -Direction Inbound -Action Allow `
    -Protocol TCP -LocalPort 22 -InterfaceAlias 'Tailscale' -RemoteAddress $tailnetSources -Profile Any -ErrorAction Stop
} else {
  New-NetFirewallRule -Name 'Aglit-SSH-Tailscale-Only' -DisplayName 'Aglit SSH via Tailscale only' `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -InterfaceAlias 'Tailscale' `
    -RemoteAddress $tailnetSources -Profile Any -ErrorAction Stop | Out-Null
}

$physicalBlock = Get-NetFirewallRule -Name 'Aglit-Block-SSH-Physical' -ErrorAction SilentlyContinue
if ($physicalBlock) {
  Set-NetFirewallRule -Name 'Aglit-Block-SSH-Physical' -Enabled True -Direction Inbound -Action Block `
    -Protocol TCP -LocalPort 22 -InterfaceAlias $physicalAliases -Profile Any -ErrorAction Stop
} else {
  New-NetFirewallRule -Name 'Aglit-Block-SSH-Physical' -DisplayName 'Block SSH on physical adapters' `
    -Direction Inbound -Action Block -Protocol TCP -LocalPort 22 -InterfaceAlias $physicalAliases `
    -Profile Any -ErrorAction Stop | Out-Null
}

Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue |
  Disable-NetFirewallRule -ErrorAction Stop | Out-Null

# Idle prevention alone does not override the physical laptop's lid-close action.
# Native failures must stop bootstrap rather than report a prepared, sleeping host.
foreach ($timeout in @('standby', 'monitor', 'hibernate')) {
  Invoke-Native powercfg.exe /change "$timeout-timeout-ac" 0
  Invoke-Native powercfg.exe /change "$timeout-timeout-dc" 0
}
Invoke-Native powercfg.exe /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
Invoke-Native powercfg.exe /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
Invoke-Native powercfg.exe /hibernate off
Invoke-Native powercfg.exe /setactive SCHEME_CURRENT

foreach ($setting in @(
  @('SUB_BUTTONS', 'LIDACTION'),
  @('SUB_SLEEP', 'STANDBYIDLE'),
  @('SUB_SLEEP', 'HIBERNATEIDLE'),
  @('SUB_VIDEO', 'VIDEOIDLE')
)) {
  $powerReadback = @(powercfg.exe /qh SCHEME_CURRENT $setting[0] $setting[1])
  $powerQueryExit = $LASTEXITCODE
  # The final two hexadecimal values are AC/DC; earlier values describe ranges.
  $powerIndices = @($powerReadback | Select-String '0x[0-9a-fA-F]{8}\s*$' | Select-Object -Last 2)
  if ($powerQueryExit -ne 0 -or $powerIndices.Count -ne 2 -or
      @($powerIndices | Where-Object { $_.Line -notmatch '0x00000000\s*$' }).Count -ne 0) {
    throw "Host keep-awake setting did not verify on AC and battery: $($setting[1])"
  }
}

try {
  powercfg /setacvalueindex SCHEME_CURRENT SUB_NONE CONSOLELOCK 0 | Out-Null
  powercfg /setdcvalueindex SCHEME_CURRENT SUB_NONE CONSOLELOCK 0 | Out-Null
  powercfg /setactive SCHEME_CURRENT | Out-Null
} catch {}

try {
  $wifiProfiles = @(netsh wlan show profiles 2>$null)
  if ($wifiProfiles -join "`n" -match [regex]::Escape($WifiProfileName)) {
    netsh wlan set profileparameter name="$WifiProfileName" connectionmode=auto | Out-Null
  }
} catch {
  Write-Warning "Unable to verify or update Wi-Fi auto-reconnect profile: $($_.Exception.Message)"
}

$aglitProgramData = Join-Path $env:ProgramData 'Aglit'
$keepAwakeScript = Join-Path $aglitProgramData 'keep-awake.ps1'
$keepAwakeTask = $null
try {
  Ensure-Directory -Path $aglitProgramData
  @'
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class AglitKeepAwake {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint esFlags);
}
"@

$ES_CONTINUOUS = [uint32]2147483648
$ES_SYSTEM_REQUIRED = [uint32]1
$ES_DISPLAY_REQUIRED = [uint32]2

while ($true) {
  [AglitKeepAwake]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED -bor $ES_DISPLAY_REQUIRED) | Out-Null
  Start-Sleep -Seconds 55
}
'@ | Set-Content -LiteralPath $keepAwakeScript -Encoding UTF8

  $taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$keepAwakeScript`""
  $taskTrigger = New-ScheduledTaskTrigger -AtStartup
  $taskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName 'Aglit Keep Awake' -Action $taskAction -Trigger $taskTrigger -Settings $taskSettings -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
  Start-ScheduledTask -TaskName 'Aglit Keep Awake' -ErrorAction SilentlyContinue
  $keepAwakeTask = Get-ScheduledTask -TaskName 'Aglit Keep Awake' -ErrorAction SilentlyContinue
} catch {
  Write-Warning "Unable to install keep-awake scheduled task: $($_.Exception.Message)"
}

[ordered]@{
  host = $env:COMPUTERNAME
  hostUser = $HostUser
  sshdStatus = (Get-Service -Name sshd).Status.ToString()
  tailscaleStatus = (Get-Service -Name Tailscale -ErrorAction SilentlyContinue).Status.ToString()
  wifiProfileName = $WifiProfileName
  keepAwakeTaskState = if ($keepAwakeTask) { $keepAwakeTask.State.ToString() } else { 'missing' }
  userAuthorizedKeysExists = Test-Path -LiteralPath $userAuthorizedKeys
  adminAuthorizedKeysExists = Test-Path -LiteralPath $adminAuthorizedKeys
  keyAddedToUserAuthorizedKeys = $keyAddedToUser
  keyAddedToAdminAuthorizedKeys = $keyAddedToAdmin
} | ConvertTo-Json -Compress
