$ErrorActionPreference = 'Stop'
$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$cred = New-Object System.Management.Automation.PSCredential('User', $password)
Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $appRoot = 'C:\Users\User\Apps\Aglit AI Prod'
  $runner = 'C:\Users\User\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.ps1'
  if (-not (Test-Path -LiteralPath $appRoot)) {
    throw "Missing app root: $appRoot"
  }
  & icacls.exe $appRoot /inheritance:e | Out-Null
  & icacls.exe $appRoot /grant 'User:(OI)(CI)RX' /T /C | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "icacls failed with exit code $LASTEXITCODE"
  }
  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  if (-not (Test-Path -LiteralPath $runner)) {
    throw "Missing startup runner: $runner"
  }
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runner
  Start-Sleep -Seconds 5
  $health = $null
  try {
    $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 5 | Select-Object -ExpandProperty Content
  } catch {
    $health = "ERROR: $($_.Exception.Message)"
  }
  [ordered]@{
    health = $health
    processes = @(Get-Process -ErrorAction SilentlyContinue |
      Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
      Select-Object Id, ProcessName, Path)
  } | ConvertTo-Json -Depth 5
}
