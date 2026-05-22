$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  function Get-TextTail {
    param([string]$Path, [int]$Lines = 80)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) {
      return $null
    }
    return [string](Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue)
  }

  $roots = @(
    'C:\Users\User',
    'C:\Users\aglit',
    'C:\Users\aglit.WINDEV2407EVAL'
  )

  $ports = @(49117, 49118, 49120)
  $connections = @(
    foreach ($port in $ports) {
      Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue |
        Select-Object LocalAddress, LocalPort, State, OwningProcess
    }
  )

  $processes = @(
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -like 'Aglit*' -or $_.Name -like 'cloudflared*' -or $_.CommandLine -like '*Aglit AI*' } |
      Select-Object Name, ProcessId, ExecutablePath, CommandLine
  )

  $files = @(
    foreach ($root in $roots) {
      $appData = Join-Path $root 'AppData\Roaming\Aglit AI'
      $appRoot = Join-Path $root 'Apps\Aglit AI Prod'
      $mainLog = Join-Path $appData 'logs\main.log'
      $apiLog = Join-Path $appData 'logs\api.log'
      $installStdout = Join-Path $root 'aglit-install-launch-stdout.log'
      $installStderr = Join-Path $root 'aglit-install-launch-stderr.log'
      $startupStdout = Join-Path $root 'aglit-startup-stdout.log'
      $startupStderr = Join-Path $root 'aglit-startup-stderr.log'
      [ordered]@{
        root = $root
        appRootExists = Test-Path -LiteralPath $appRoot
        appDataExists = Test-Path -LiteralPath $appData
        systemSettings = Get-TextTail -Path (Join-Path $appData 'system-settings.json') -Lines 80
        privateKeyExists = Test-Path -LiteralPath (Join-Path $appData 'app-rsa-key.pem')
        mainLogTail = Get-TextTail -Path $mainLog -Lines 80
        apiLogTail = Get-TextTail -Path $apiLog -Lines 80
        installStdoutTail = Get-TextTail -Path $installStdout -Lines 80
        installStderrTail = Get-TextTail -Path $installStderr -Lines 80
        startupStdoutTail = Get-TextTail -Path $startupStdout -Lines 80
        startupStderrTail = Get-TextTail -Path $startupStderr -Lines 80
      }
    }
  )

  $probe = [ordered]@{}
  foreach ($port in $ports) {
    try {
      $probe["port$port"] = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/system/remote-user-access" -TimeoutSec 3 |
        Select-Object -ExpandProperty Content
    } catch {
      $probe["port$port"] = "ERROR: $($_.Exception.Message)"
    }
  }

  [ordered]@{
    connections = $connections
    processes = $processes
    probe = $probe
    files = $files
  } | ConvertTo-Json -Depth 8
}
