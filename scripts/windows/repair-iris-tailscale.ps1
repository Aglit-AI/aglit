param(
  [string]$WifiProfileName = 'Aglit Labs Device Farm'
)

$ErrorActionPreference = 'Continue'

function Invoke-Native {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
  )

  & $FilePath @Arguments | Out-Null
}

function Get-TailscaleSummary {
  $status = & tailscale status 2>&1
  $ip = & tailscale ip -4 2>&1
  [ordered]@{
    status = ($status -join "`n")
    ip = ($ip -join "`n")
  }
}

Write-Host "host=$env:COMPUTERNAME"
Write-Host "user=$env:USERNAME"

$beforeProcesses = @(Get-Process -Name tailscaled -ErrorAction SilentlyContinue)
Write-Host "tailscaledProcessesBefore=$($beforeProcesses.Count)"

try {
  Stop-Service -Name Tailscale -Force -ErrorAction SilentlyContinue
} catch {}

Start-Sleep -Seconds 2

Get-Process -Name tailscaled -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

try {
  Set-Service -Name Tailscale -StartupType Automatic -ErrorAction SilentlyContinue
  Invoke-Native sc.exe failure Tailscale 'reset=' '60' 'actions=' 'restart/1000/restart/5000/restart/15000'
  Invoke-Native sc.exe failureflag Tailscale 1
} catch {
  Write-Warning "Unable to set Tailscale recovery policy: $($_.Exception.Message)"
}

try {
  Start-Service -Name Tailscale -ErrorAction Stop
} catch {
  Write-Warning "Unable to start Tailscale service: $($_.Exception.Message)"
}

Start-Sleep -Seconds 12

try {
  Set-Service -Name sshd -StartupType Automatic -ErrorAction SilentlyContinue
  Invoke-Native sc.exe failure sshd 'reset=' '60' 'actions=' 'restart/1000/restart/5000/restart/15000'
  Invoke-Native sc.exe failureflag sshd 1
  Start-Service -Name sshd -ErrorAction SilentlyContinue
} catch {}

try {
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change standby-timeout-dc 0 | Out-Null
  powercfg /change monitor-timeout-ac 0 | Out-Null
  powercfg /change monitor-timeout-dc 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-dc 0 | Out-Null
  powercfg /hibernate off | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_NONE CONSOLELOCK 0 | Out-Null
  powercfg /setdcvalueindex SCHEME_CURRENT SUB_NONE CONSOLELOCK 0 | Out-Null
  powercfg /setactive SCHEME_CURRENT | Out-Null
} catch {
  Write-Warning "Unable to apply keep-awake power policy: $($_.Exception.Message)"
}

try {
  $wifiProfiles = @(netsh wlan show profiles 2>$null)
  if ($wifiProfiles -join "`n" -match [regex]::Escape($WifiProfileName)) {
    netsh wlan set profileparameter name="$WifiProfileName" connectionmode=auto | Out-Null
  }
} catch {}

$services = Get-Service -Name Tailscale,sshd -ErrorAction SilentlyContinue |
  Select-Object Name,Status,StartType
$afterProcesses = @(Get-Process -Name tailscaled -ErrorAction SilentlyContinue)
$summary = Get-TailscaleSummary

[ordered]@{
  host = $env:COMPUTERNAME
  tailscaledProcessesBefore = $beforeProcesses.Count
  tailscaledProcessesAfter = $afterProcesses.Count
  services = $services
  tailscaleStatus = $summary.status
  tailscaleIp = $summary.ip
  programDataTailscale = @(Get-ChildItem -Path (Join-Path $env:ProgramData 'Tailscale') -Force -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 12 Name,Length,LastWriteTime)
} | ConvertTo-Json -Depth 5 -Compress
