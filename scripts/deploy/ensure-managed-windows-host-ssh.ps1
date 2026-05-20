param(
  [string]$HostUser = 'aglit',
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
  $tailscale = Get-Service -Name Tailscale -ErrorAction SilentlyContinue
  if ($tailscale -and $tailscale.Status -ne 'Running') {
    Start-Service -Name Tailscale -ErrorAction SilentlyContinue
  }
} catch {}

try {
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change standby-timeout-dc 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-dc 0 | Out-Null
  powercfg /hibernate off | Out-Null
} catch {
  Write-Warning "Unable to apply host keep-awake power settings: $($_.Exception.Message)"
}

[ordered]@{
  host = $env:COMPUTERNAME
  hostUser = $HostUser
  sshdStatus = (Get-Service -Name sshd).Status.ToString()
  tailscaleStatus = (Get-Service -Name Tailscale -ErrorAction SilentlyContinue).Status.ToString()
  userAuthorizedKeysExists = Test-Path -LiteralPath $userAuthorizedKeys
  adminAuthorizedKeysExists = Test-Path -LiteralPath $adminAuthorizedKeys
  keyAddedToUserAuthorizedKeys = $keyAddedToUser
  keyAddedToAdminAuthorizedKeys = $keyAddedToAdmin
} | ConvertTo-Json -Compress
